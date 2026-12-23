import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIlink, type FakeIlink } from './fake-ilink.ts';
import { startFakeModel, type FakeModel } from './fake-model.ts';
import { runDaemon } from '../src/bridge/daemon.ts';
import { createPiAgent } from '../src/bridge/pi-agent.ts';
import { loadConfig } from '../src/state/config-store.ts';

function textMessage(from: string, text: string, contextToken: string) {
  return {
    from_user_id: from,
    to_user_id: 'bot@im.bot',
    message_type: 1,
    message_state: 2,
    context_token: contextToken,
    item_list: [{ type: 1, text_item: { text } }],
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

async function startDaemonForTest(
  fakeIlink: FakeIlink,
  fakeModel: FakeModel,
  stateDir: string,
  extra: Partial<Parameters<typeof runDaemon>[0]> = {},
) {
  const modelsPath = writeModels(stateDir, fakeModel.baseUrl);
  const controller = new AbortController();
  const daemon = runDaemon({
    baseUrl: fakeIlink.baseUrl,
    botToken: 'tok-test',
    stateDir,
    signal: controller.signal,
    createAgent: (cwd) =>
      createPiAgent({
        cwd,
        modelsPath,
        authPath: join(stateDir, 'auth.json'),
        model: { provider: 'stub', id: 'stub-model' },
        minimalResources: true,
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
    assert.ok(fakeIlink.requests.some((r) => r.path === '/ilink/bot/sendtyping'));
    assert.ok(fakeIlink.requests.every((r) => r.headers.authorization === 'Bearer tok-test'));
    assert.deepEqual(loadConfig(stateDir), { ownerUserId: 'owner@im.wechat' });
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
  const { controller, daemon } = await startDaemonForTest(fakeIlink, fakeModel, stateDir);

  try {
    await waitFor(() => sentMessages(fakeIlink).length >= 2);
    await waitFor(() => fakeIlink.requests.filter((r) => r.path === '/ilink/bot/getupdates').length >= 2);
    await new Promise((r) => setTimeout(r, 50));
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
