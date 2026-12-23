import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIlink, type FakeIlink } from './fake-ilink.ts';
import { startFakeModel, type FakeModel } from './fake-model.ts';
import { runDaemon, type DaemonOptions } from '../src/bridge/daemon.ts';
import { createPiAgent } from '../src/bridge/pi-agent.ts';
import { loadConfig, saveConfig } from '../src/state/config-store.ts';
import { acquireLock, releaseLock } from '../src/state/lock.ts';
import { loadState } from '../src/state/state-store.ts';

function textMessage(from: string, text: string, contextToken: string, extra: Record<string, unknown> = {}) {
  return {
    from_user_id: from,
    to_user_id: 'bot@im.bot',
    message_type: 1,
    message_state: 2,
    context_token: contextToken,
    item_list: [{ type: 1, text_item: { text } }],
    ...extra,
  };
}

function writeModels(dir: string, baseUrl: string): string {
  const modelsPath = join(dir, 'models.json');
  writeFileSync(
    modelsPath,
    JSON.stringify({
      providers: {
        stub: {
          baseUrl,
          apiKey: 'test',
          api: 'openai-completions',
          models: [
            {
              id: 'stub-model',
              name: 'stub-model',
              reasoning: false,
              input: ['text'],
              contextWindow: 32000,
              maxTokens: 1024,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );
  return modelsPath;
}

function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() > deadline) return reject(new Error('timed out waiting for condition'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

function sentMessages(fake: FakeIlink) {
  return fake.requests
    .filter((r) => r.path === '/ilink/bot/sendmessage')
    .map((r) => r.body.msg as { to_user_id: string; context_token: string; item_list: Array<{ text_item?: { text?: string } }> });
}

function replyTexts(fake: FakeIlink): string[] {
  return sentMessages(fake)
    .map((message) => message.item_list[0].text_item?.text ?? '')
    .filter((text) => text.startsWith('reply-'));
}

function promptText(message: any): string {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) {
    return message.content
      .map((block: any) => (typeof block?.text === 'string' ? block.text : ''))
      .join('');
  }
  return '';
}

function lastUserPrompt(body: any): string {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    return promptText(message);
  }
  return '';
}

function userPrompts(body: any): string[] {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return messages.filter((message: any) => message?.role === 'user').map(promptText);
}

function sessionFiles(stateDir: string, ownerUserId: string): string[] {
  const dir = join(stateDir, 'sessions', ownerUserId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => join(dir, name));
}

async function startDaemonForTest(
  fakeIlink: FakeIlink,
  fakeModel: FakeModel,
  stateDir: string,
  extra: Partial<DaemonOptions> = {},
) {
  const modelsPath = writeModels(stateDir, fakeModel.baseUrl);
  const controller = new AbortController();
  const daemon = runDaemon({
    baseUrl: fakeIlink.baseUrl,
    botToken: 'tok-test',
    stateDir,
    signal: controller.signal,
    createAgent: (cwd, sessionDir, options) =>
      createPiAgent({
        cwd,
        sessionDir,
        modelsPath,
        authPath: join(stateDir, 'auth.json'),
        model: { provider: 'stub', id: 'stub-model' },
        minimalResources: true,
        ...(options ?? {}),
      }),
    ...extra,
  });
  return { controller, daemon };
}

test('daemon replies to an Owner text message through Pi with typing and ack', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-1')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('Pi 回复：你好');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => sentMessages(fakeIlink).length >= 2);
    controller.abort();
    await daemon;

    const sent = sentMessages(fakeIlink);
    assert.equal(sent[0].item_list[0].text_item?.text, '收到，处理中…');
    assert.equal(sent[1].item_list[0].text_item?.text, 'Pi 回复：你好');
    assert.ok(sent.every((m) => m.context_token === 'ctx-1' && m.to_user_id === 'owner@im.wechat'));
    const rawSent = fakeIlink.requests
      .filter((r) => r.path === '/ilink/bot/sendmessage')
      .map((r) => r.body.msg as any);
    assert.ok(
      rawSent.every(
        (m) => m.from_user_id === '' && m.message_type === 2 && m.message_state === 2 && typeof m.client_id === 'string' && m.client_id.length > 0,
      ),
    );
    assert.notEqual(rawSent[0].client_id, rawSent[1].client_id);
    assert.equal(fakeIlink.requests.find((r) => r.path === '/ilink/bot/sendmessage')?.body.base_info?.channel_version, '2.4.8');
    const configRequest = fakeIlink.requests.find((r) => r.path === '/ilink/bot/getconfig');
    assert.ok(configRequest);
    assert.equal(configRequest.body.ilink_user_id, 'owner@im.wechat');
    assert.equal(configRequest.body.context_token, 'ctx-1');
    const typingRequests = fakeIlink.requests.filter((r) => r.path === '/ilink/bot/sendtyping');
    assert.ok(typingRequests.some((r) => r.body.status === 1));
    assert.ok(typingRequests.some((r) => r.body.status === 2));
    assert.ok(
      typingRequests.every((r) => r.body.ilink_user_id === 'owner@im.wechat' && r.body.typing_ticket === 'ticket-1'),
    );
    const authed = fakeIlink.requests.filter((r) => r.path !== '/ilink/bot/get_bot_qrcode' && r.path !== '/ilink/bot/get_qrcode_status');
    assert.ok(authed.every((r) => r.headers.authorization === 'Bearer tok-test'));
    assert.ok(authed.every((r) => r.headers.authorizationtype === 'ilink_bot_token' && r.headers['x-wechat-uin']));
    assert.deepEqual(loadConfig(stateDir), { owner_user_id: 'owner@im.wechat' });
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon ignores messages from users other than the Owner', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      { msgs: [textMessage('owner@im.wechat', 'first', 'ctx-1')], cursor: 'cur-1' },
      { msgs: [textMessage('intruder@im.wechat', 'hack', 'ctx-2')], cursor: 'cur-2' },
    ],
  });
  const fakeModel = await startFakeModel('ok');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const logs: string[] = [];
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    log: (message) => logs.push(message),
  });

  try {
    await waitFor(() => sentMessages(fakeIlink).length >= 2);
    await waitFor(() => fakeIlink.requests.filter((r) => r.path === '/ilink/bot/getupdates').length >= 2);
    await waitFor(() => logs.some((m) => m.includes('忽略非 Owner 的 Inbound：intruder@im.wechat')));
    controller.abort();
    await daemon;

    const sent = sentMessages(fakeIlink);
    assert.ok(sent.every((m) => m.to_user_id === 'owner@im.wechat' && m.context_token === 'ctx-1'));
    assert.equal(fakeModel.requests.length, 1);
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon answers non-text messages with a not-supported notice', async () => {
  const imageMessage = {
    from_user_id: 'owner@im.wechat',
    to_user_id: 'bot@im.bot',
    message_type: 1,
    message_state: 2,
    context_token: 'ctx-img',
    item_list: [{ type: 2, image_item: { url: 'x' } }],
  };
  const fakeIlink = await startFakeIlink({ updates: [{ msgs: [imageMessage], cursor: 'cur-1' }] });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => sentMessages(fakeIlink).length >= 1);
    controller.abort();
    await daemon;

    const sent = sentMessages(fakeIlink);
    assert.equal(sent[0].item_list[0].text_item?.text, '暂不支持该消息类型');
    assert.equal(sent[0].context_token, 'ctx-img');
    assert.equal(fakeModel.requests.length, 0);
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon sends a short failure notice when Pi fails', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-fail')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('unused');
  fakeModel.setFail(500);
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text?.startsWith('处理失败：')));
    controller.abort();
    await daemon;

    const failure = sentMessages(fakeIlink).find((m) => m.item_list[0].text_item?.text?.startsWith('处理失败：'));
    assert.ok(failure);
    assert.equal(failure.context_token, 'ctx-fail');
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon sends a short failure notice when Pi returns empty text', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-empty')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('   ');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === '处理失败：没有生成文本回复'));
    controller.abort();
    await daemon;

    const failure = sentMessages(fakeIlink).find((m) => m.item_list[0].text_item?.text === '处理失败：没有生成文本回复');
    assert.ok(failure);
    assert.equal(failure.context_token, 'ctx-empty');
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('a second daemon cannot poll while the first holds the lock', async () => {
  const fakeIlink = await startFakeIlink({ updates: [] });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const first = await startDaemonForTest(fakeIlink, fakeModel, stateDir);
  const second = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await assert.rejects(second.daemon, /另一个实例/);
    first.controller.abort();
    await first.daemon;
  } finally {
    first.controller.abort();
    second.controller.abort();
    await first.daemon.catch(() => {});
    await second.daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon resumes from the persisted Cursor after restart without losing Inbound', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner@im.wechat', 'first', 'ctx-1', { message_id: 'm-1', timestamp: 1 })],
        cursor: 'cur-1',
      },
    ],
  });
  const fakeModel = await startFakeModel('reply-1');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const first = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => replyTexts(fakeIlink).includes('reply-1'));
    await waitFor(() => loadState(stateDir).cursor === 'cur-1');
    first.controller.abort();
    await first.daemon;
    assert.equal(loadState(stateDir).cursor, 'cur-1');
    assert.equal(statSync(join(stateDir, 'state.json')).mode & 0o777, 0o600);

    fakeIlink.pushUpdate({
      msgs: [textMessage('owner@im.wechat', 'second', 'ctx-2', { message_id: 'm-2', timestamp: 2 })],
      cursor: 'cur-2',
    });
    fakeModel.setReply('reply-2');
    const requestCountBeforeRestart = fakeIlink.requests.length;
    const second = await startDaemonForTest(fakeIlink, fakeModel, stateDir);
    try {
      await waitFor(() => replyTexts(fakeIlink).includes('reply-2'));
      second.controller.abort();
      await second.daemon;

      const resumedRequests = fakeIlink.requests
        .slice(requestCountBeforeRestart)
        .filter((request) => request.path === '/ilink/bot/getupdates');
      assert.equal(resumedRequests[0].body.get_updates_buf, 'cur-1');
      assert.equal(loadState(stateDir).cursor, 'cur-2');
      assert.deepEqual(replyTexts(fakeIlink), ['reply-1', 'reply-2']);
    } finally {
      second.controller.abort();
      await second.daemon.catch(() => {});
    }
  } finally {
    first.controller.abort();
    await first.daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon ignores duplicate deliveries of the same Inbound', async () => {
  const duplicate = textMessage('owner@im.wechat', 'same', 'ctx-dup', { message_id: 'dup-1', timestamp: 100 });
  const fakeIlink = await startFakeIlink({
    updates: [
      { msgs: [duplicate], cursor: 'cur-1' },
      { msgs: [duplicate], cursor: 'cur-2' },
    ],
  });
  const fakeModel = await startFakeModel('only once');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const logs: string[] = [];
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    log: (message) => logs.push(message),
  });

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === 'only once'));
    await waitFor(() => logs.some((message) => message.includes('忽略重复的 Inbound')));
    await waitFor(() => loadState(stateDir).cursor === 'cur-2');
    controller.abort();
    await daemon;

    assert.equal(fakeModel.requests.length, 1);
    const replies = sentMessages(fakeIlink).filter((m) => m.item_list[0].text_item?.text === 'only once');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].context_token, 'ctx-dup');
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon queues Inbound messages while Pi is busy and answers them in arrival order', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      { msgs: [textMessage('owner@im.wechat', 'one', 'ctx-1', { message_id: 'm-1' })], cursor: 'cur-1' },
      { msgs: [textMessage('owner@im.wechat', 'two', 'ctx-2', { message_id: 'm-2' })], cursor: 'cur-2' },
      { msgs: [textMessage('owner@im.wechat', 'three', 'ctx-3', { message_id: 'm-3' })], cursor: 'cur-3' },
    ],
  });
  const fakeModel = await startFakeModel();
  fakeModel.setReplies(['reply-1', 'reply-2', 'reply-3']);
  fakeModel.setDelay(200);
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => fakeModel.requests.length >= 1);
    await waitFor(() => fakeIlink.requests.filter((r) => r.path === '/ilink/bot/getupdates').length >= 3);
    assert.equal(replyTexts(fakeIlink).length, 0, 'Pi should still be busy with the first turn');

    await waitFor(() => replyTexts(fakeIlink).length >= 3);
    controller.abort();
    await daemon;

    assert.deepEqual(replyTexts(fakeIlink), ['reply-1', 'reply-2', 'reply-3']);
    const replies = sentMessages(fakeIlink).filter((m) => m.item_list[0].text_item?.text?.startsWith('reply-'));
    assert.deepEqual(replies.map((m) => m.context_token), ['ctx-1', 'ctx-2', 'ctx-3']);
    assert.equal(fakeModel.requests.length, 3);
    assert.deepEqual(fakeModel.requests.map(lastUserPrompt), ['one', 'two', 'three']);
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon splits a long Pi reply into ordered ~2000-character Outbound chunks', async () => {
  const longReply = Array.from({ length: 4500 }, (_, index) => String(index % 10)).join('');
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner@im.wechat', 'long', 'ctx-long', { message_id: 'm-long' })],
        cursor: 'cur-1',
      },
    ],
  });
  const fakeModel = await startFakeModel(longReply);
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(
      () =>
        sentMessages(fakeIlink).filter((m) => m.item_list[0].text_item?.text !== '收到，处理中…').length >= 3,
    );
    controller.abort();
    await daemon;

    const chunks = sentMessages(fakeIlink)
      .filter((m) => m.item_list[0].text_item?.text !== '收到，处理中…')
      .map((m) => m.item_list[0].text_item?.text ?? '');
    assert.deepEqual(chunks.map((chunk) => chunk.length), [2000, 2000, 500]);
    assert.equal(chunks.join(''), longReply);
    assert.ok(sentMessages(fakeIlink).every((m) => m.context_token === 'ctx-long'));
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon retries transient getupdates failures with backoff and keeps running', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner@im.wechat', 'after retry', 'ctx-retry', { message_id: 'm-retry' })],
        cursor: 'cur-1',
      },
    ],
    failures: {
      '/ilink/bot/getupdates': [
        { status: 500, body: { error: 'transient 1' } },
        { status: 502, body: { error: 'transient 2' } },
      ],
    },
  });
  const fakeModel = await startFakeModel('after retry');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const logs: string[] = [];
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    retryBaseMs: 5,
    retryMaxMs: 20,
    log: (message) => logs.push(message),
  });

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === 'after retry'));
    controller.abort();
    await daemon;

    const getUpdatesRequests = fakeIlink.requests.filter((r) => r.path === '/ilink/bot/getupdates');
    assert.ok(getUpdatesRequests.length >= 3);
    assert.equal(logs.filter((message) => message.includes('接收消息失败')).length, 2);
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('aborting the daemon disposes the agent and releases the single-instance lock', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', 'hi', 'ctx-1')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  let disposed = 0;
  let created = false;
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    createAgent: async () => {
      created = true;
      return {
        prompt: async () => 'unused',
        dispose: () => {
          disposed += 1;
        },
      };
    },
  });

  try {
    await waitFor(() => created);
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === 'unused'));
    controller.abort();
    await daemon;

    assert.equal(disposed, 1);
    acquireLock(stateDir);
    releaseLock(stateDir);
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon reuses the Owner persistent Pi Session across restarts and preserves history', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner@im.wechat', 'first turn', 'ctx-1', { message_id: 'm-1', timestamp: 1 })],
        cursor: 'cur-1',
      },
    ],
  });
  const fakeModel = await startFakeModel('reply-1');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const first = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => replyTexts(fakeIlink).includes('reply-1'));
    await waitFor(() => loadState(stateDir).cursor === 'cur-1');
    first.controller.abort();
    await first.daemon;

    const filesAfterFirst = sessionFiles(stateDir, 'owner@im.wechat');
    assert.equal(filesAfterFirst.length, 1);

    fakeIlink.pushUpdate({
      msgs: [textMessage('owner@im.wechat', 'second turn', 'ctx-2', { message_id: 'm-2', timestamp: 2 })],
      cursor: 'cur-2',
    });
    fakeModel.setReply('reply-2');
    const second = await startDaemonForTest(fakeIlink, fakeModel, stateDir);
    try {
      await waitFor(() => replyTexts(fakeIlink).includes('reply-2'));
      second.controller.abort();
      await second.daemon;

      assert.equal(fakeModel.requests.length, 2);
      assert.equal(lastUserPrompt(fakeModel.requests[1]), 'second turn');
      assert.ok(userPrompts(fakeModel.requests[1]).includes('first turn'));
      assert.deepEqual(sessionFiles(stateDir, 'owner@im.wechat'), filesAfterFirst);
    } finally {
      second.controller.abort();
      await second.daemon.catch(() => {});
    }
  } finally {
    first.controller.abort();
    await first.daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('different Owners use isolated persistent Pi Sessions', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner-a@im.wechat', 'message from a', 'ctx-a', { message_id: 'm-a', timestamp: 1 })],
        cursor: 'cur-a',
      },
    ],
  });
  const fakeModel = await startFakeModel('reply-a');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  saveConfig(stateDir, { owner_user_id: 'owner-a@im.wechat' });
  const first = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => replyTexts(fakeIlink).includes('reply-a'));
    await waitFor(() => loadState(stateDir).cursor === 'cur-a');
    first.controller.abort();
    await first.daemon;

    saveConfig(stateDir, { owner_user_id: 'owner-b@im.wechat' });
    fakeIlink.pushUpdate({
      msgs: [textMessage('owner-b@im.wechat', 'message from b', 'ctx-b', { message_id: 'm-b', timestamp: 2 })],
      cursor: 'cur-b',
    });
    fakeModel.setReply('reply-b');
    const second = await startDaemonForTest(fakeIlink, fakeModel, stateDir);
    try {
      await waitFor(() => replyTexts(fakeIlink).includes('reply-b'));
      second.controller.abort();
      await second.daemon;

      assert.equal(fakeModel.requests.length, 2);
      assert.equal(lastUserPrompt(fakeModel.requests[1]), 'message from b');
      assert.ok(!userPrompts(fakeModel.requests[1]).includes('message from a'));
      const filesA = sessionFiles(stateDir, 'owner-a@im.wechat');
      const filesB = sessionFiles(stateDir, 'owner-b@im.wechat');
      assert.equal(filesA.length, 1);
      assert.equal(filesB.length, 1);
      assert.notEqual(filesA[0], filesB[0]);
    } finally {
      second.controller.abort();
      await second.daemon.catch(() => {});
    }
  } finally {
    first.controller.abort();
    await first.daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('manually configured owner_user_id overrides first-Inbound auto-claim', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('intruder@im.wechat', 'ignore me', 'ctx-intruder', { message_id: 'm-i', timestamp: 1 })],
        cursor: 'cur-1',
      },
      {
        msgs: [textMessage('configured@im.wechat', 'hello owner', 'ctx-owner', { message_id: 'm-o', timestamp: 2 })],
        cursor: 'cur-2',
      },
    ],
  });
  const fakeModel = await startFakeModel('ok');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  saveConfig(stateDir, { owner_user_id: 'configured@im.wechat' });
  const logs: string[] = [];
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    log: (message) => logs.push(message),
  });

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === 'ok'));
    await waitFor(() => loadState(stateDir).cursor === 'cur-2');
    controller.abort();
    await daemon;

    assert.equal(fakeModel.requests.length, 1);
    assert.equal(lastUserPrompt(fakeModel.requests[0]), 'hello owner');
    const sent = sentMessages(fakeIlink);
    assert.ok(sent.every((m) => m.to_user_id === 'configured@im.wechat' && m.context_token === 'ctx-owner'));
    assert.deepEqual(loadConfig(stateDir), { owner_user_id: 'configured@im.wechat' });
    assert.ok(logs.some((message) => message.includes('忽略非 Owner 的 Inbound：intruder@im.wechat')));
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon uses /home/sunqiulei as the default Pi cwd when config cwd is unset', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', 'hi', 'ctx-1')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  let receivedCwd: string | undefined;
  let receivedSessionDir: string | undefined;
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    createAgent: async (cwd, sessionDir) => {
      receivedCwd = cwd;
      receivedSessionDir = sessionDir;
      return { prompt: async () => 'ok', dispose: () => {} };
    },
  });

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === 'ok'));
    controller.abort();
    await daemon;

    assert.equal(receivedCwd, '/home/sunqiulei');
    assert.equal(receivedSessionDir, join(stateDir, 'sessions', 'owner@im.wechat'));
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon uses configured cwd from config.json', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', 'hi', 'ctx-1')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  saveConfig(stateDir, { owner_user_id: 'owner@im.wechat', cwd: '/tmp/configured-cwd' });
  let receivedCwd: string | undefined;
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    createAgent: async (cwd) => {
      receivedCwd = cwd;
      return { prompt: async () => 'ok', dispose: () => {} };
    },
  });

  try {
    await waitFor(() => sentMessages(fakeIlink).some((m) => m.item_list[0].text_item?.text === 'ok'));
    controller.abort();
    await daemon;

    assert.equal(receivedCwd, '/tmp/configured-cwd');
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon persists the Owner latest Context Token and timestamp with Cursor and fingerprints', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner@im.wechat', 'hello', 'ctx-persist', { message_id: 'm-persist', timestamp: 1 })],
        cursor: 'cur-persist',
      },
    ],
  });
  const fakeModel = await startFakeModel('reply-persist');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const before = Date.now();
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => replyTexts(fakeIlink).includes('reply-persist'));
    await waitFor(() => loadState(stateDir).cursor === 'cur-persist');
    controller.abort();
    await daemon;

    const state = loadState(stateDir);
    assert.equal(state.cursor, 'cur-persist');
    assert.ok(state.processed_fingerprints.length > 0);
    const record = state.context_tokens?.['owner@im.wechat'];
    assert.equal(record?.context_token, 'ctx-persist');
    const timestamp = Date.parse(record?.updated_at ?? '');
    assert.ok(Number.isFinite(timestamp));
    assert.ok(timestamp >= before && timestamp <= Date.now());
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon registers the wechat_send custom tool in each Owner Pi Session', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', 'hi', 'ctx-tool')], cursor: 'cur-1' }],
  });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  let capturedTools: Array<{ name: string }> | undefined;
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir, {
    createAgent: async (_cwd, _sessionDir, options) => {
      capturedTools = options?.customTools;
      return { prompt: async () => 'ok', dispose: () => {} };
    },
  });

  try {
    await waitFor(() => capturedTools !== undefined);
    assert.ok(capturedTools?.some((tool) => tool.name === 'wechat_send'));
    controller.abort();
    await daemon;
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});

test('daemon fails loudly with a re-login hint when iLink rejects the credential', async () => {
  const fakeIlink = await startFakeIlink({
    updates: [],
    failures: { '/ilink/bot/getupdates': { status: 200, body: { ret: -1 } } },
  });
  const fakeModel = await startFakeModel('unused');
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await assert.rejects(daemon, /pnpm ilink:login/);
    // lock is released after the fatal error
    acquireLock(stateDir);
    releaseLock(stateDir);
  } finally {
    controller.abort();
    await daemon.catch(() => {});
    await fakeIlink.close();
    await fakeModel.close();
  }
});
