import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIlink, type FakeIlink } from './fake-ilink.ts';
import { WechatChannel } from '../src/extension/channel.ts';
import { loadConfig } from '../src/state/config-store.ts';
import { acquireLock, releaseLock } from '../src/state/lock.ts';
import { saveCredentials } from '../src/state/token-store.ts';
import { pushText } from '../src/bridge/push.ts';
import { saveConfig } from '../src/state/config-store.ts';
import { saveState } from '../src/state/state-store.ts';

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

function sentMessages(fake: FakeIlink) {
  return fake.requests
    .filter((r) => r.path === '/ilink/bot/sendmessage' && (r.status === undefined || r.status < 400))
    .map((r) => r.body.msg as { to_user_id: string; context_token: string; item_list: Array<{ text_item?: { text?: string } }> });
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

function fakeHost() {
  const host = {
    busy: false,
    injected: [] as string[],
    isBusy() {
      return host.busy;
    },
    injectInbound(text: string) {
      host.injected.push(text);
      host.busy = true;
    },
  };
  return host;
}

async function startChannelForTest(fake: FakeIlink, stateDir: string, host = fakeHost(), extra: Record<string, unknown> = {}) {
  saveCredentials(stateDir, { botToken: 'tok-test', baseUrl: fake.baseUrl, savedAt: new Date().toISOString() });
  const channel = new WechatChannel({
    baseUrl: fake.baseUrl,
    botToken: 'tok-test',
    stateDir,
    host,
    pollIntervalMs: 5,
    ...extra,
  });
  await channel.start();
  return { channel, host };
}

test('channel injects Inbound text into the host session and sends the settled Outbound back with typing', async () => {
  const fake = await startFakeIlink({ updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-1')], cursor: 'cur-1' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir);

  try {
    await waitFor(() => host.injected.length === 1);
    assert.deepEqual(host.injected, ['你好']);
    await waitFor(() => sentMessages(fake).length >= 1);
    assert.equal(sentMessages(fake)[0].item_list[0].text_item?.text, '收到，处理中，请稍等一会...');

    host.busy = false;
    await channel.onAgentSettled('Pi 回复：你好');
    await waitFor(() => sentMessages(fake).length >= 2);

    const sent = sentMessages(fake);
    assert.equal(sent[1].item_list[0].text_item?.text, 'Pi 回复：你好');
    assert.ok(sent.every((m) => m.context_token === 'ctx-1' && m.to_user_id === 'owner@im.wechat'));
    assert.equal(loadConfig(stateDir).owner_user_id, 'owner@im.wechat');
    const typing = fake.requests.filter((r) => r.path === '/ilink/bot/sendtyping');
    assert.ok(typing.some((r) => r.body.status === 1 && r.body.ilink_user_id === 'owner@im.wechat'));
    assert.ok(typing.some((r) => r.body.status === 2));
  } finally {
    await channel.stop();
    await fake.close();
  }
});

test('channel queues Inbound while the host is busy and injects the next after settle', async () => {
  const fake = await startFakeIlink({
    updates: [
      {
        msgs: [textMessage('owner@im.wechat', '第一条', 'ctx-1'), textMessage('owner@im.wechat', '第二条', 'ctx-2')],
        cursor: 'cur-1',
      },
    ],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir);

  try {
    await waitFor(() => host.injected.length === 1);
    assert.deepEqual(host.injected, ['第一条']);
    host.busy = false;
    await channel.onAgentSettled('回复一');
    await waitFor(() => host.injected.length === 2);
    assert.deepEqual(host.injected, ['第一条', '第二条']);
    host.busy = false;
    await channel.onAgentSettled('回复二');
    await waitFor(() => sentMessages(fake).some((m) => m.item_list[0].text_item?.text === '回复二'));
    assert.equal(sentMessages(fake).find((m) => m.item_list[0].text_item?.text === '回复二')?.context_token, 'ctx-2');
  } finally {
    await channel.stop();
    await fake.close();
  }
});

test('channel ignores duplicates and non-Owner Inbound, and answers non-text with a notice', async () => {
  const image = {
    from_user_id: 'owner@im.wechat',
    to_user_id: 'bot@im.bot',
    message_type: 1,
    message_state: 2,
    context_token: 'ctx-img',
    item_list: [{ type: 2, image_item: {} }],
  };
  const fake = await startFakeIlink({
    updates: [
      { msgs: [textMessage('owner@im.wechat', 'first', 'ctx-1', { message_id: 'dup-1' })], cursor: 'cur-1' },
      {
        msgs: [
          textMessage('owner@im.wechat', 'first', 'ctx-1', { message_id: 'dup-1' }),
          textMessage('intruder@im.wechat', 'hack', 'ctx-2'),
          image,
        ],
        cursor: 'cur-2',
      },
    ],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir);

  try {
    await waitFor(() => host.injected.length === 1);
    host.busy = false;
    await channel.onAgentSettled('ok');
    await waitFor(() => sentMessages(fake).some((m) => m.item_list[0].text_item?.text === '暂不支持该消息类型'));
    assert.deepEqual(host.injected, ['first']);
    assert.equal(sentMessages(fake).filter((m) => m.context_token === 'ctx-2').length, 0);
    const notice = sentMessages(fake).find((m) => m.item_list[0].text_item?.text === '暂不支持该消息类型');
    assert.equal(notice?.context_token, 'ctx-img');
  } finally {
    await channel.stop();
    await fake.close();
  }
});

test('channel sends a failure notice when the host produces no text, and releases the lock on stop', async () => {
  const fake = await startFakeIlink({ updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-empty')], cursor: 'cur-1' }] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir);

  try {
    await waitFor(() => host.injected.length === 1);
    host.busy = false;
    await channel.onAgentSettled('   ');
    await waitFor(() => sentMessages(fake).some((m) => m.item_list[0].text_item?.text === '处理失败：没有生成文本回复'));
    await channel.stop();
    acquireLock(stateDir);
    releaseLock(stateDir);
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});

test('a second channel cannot poll the same Bot while the lock is held', async () => {
  const fake = await startFakeIlink({ updates: [] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const first = await startChannelForTest(fake, stateDir);
  const second = new WechatChannel({
    baseUrl: fake.baseUrl,
    botToken: 'tok-test',
    stateDir,
    host: fakeHost(),
    pollIntervalMs: 5,
  });

  try {
    await assert.rejects(second.start(), /另一个实例/);
  } finally {
    await first.channel.stop();
    await fake.close();
  }
});

test('fatal iLink rejection marks the channel inactive, reports error, and releases the lock', async () => {
  const fake = await startFakeIlink({
    updates: [],
    failures: { '/ilink/bot/getupdates': { status: 200, body: { ret: -1 } } },
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const statuses: Array<{ active: boolean; detail: string }> = [];
  const channel = new WechatChannel({
    baseUrl: fake.baseUrl,
    botToken: 'tok-test',
    stateDir,
    host: fakeHost(),
    pollIntervalMs: 5,
    onStatus: (status) => statuses.push({ active: status.active, detail: status.detail }),
  });
  try {
    await channel.start();
    await waitFor(() => statuses.some((s) => !s.active && s.detail.includes('错误')));
    assert.equal(channel.status().active, false);
    acquireLock(stateDir);
    releaseLock(stateDir);
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});

test('failed final Outbound retries only the failed send without re-injecting the Inbound', async () => {
  const fake = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-1')], cursor: 'cur-1' }],
    failSendMessageAt: [2],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const fastHost = fakeHost();
  const { channel: fast } = await startChannelForTest(fake, stateDir, fastHost, { retryDelayMs: 5 });
  try {
    await waitFor(() => fastHost.injected.length === 1);
    fastHost.busy = false;
    await fast.onAgentSettled('最终回复');
    await waitFor(() => sentMessages(fake).filter((m) => m.item_list[0].text_item?.text === '最终回复').length >= 1);
    assert.equal(fastHost.injected.length, 1);
    assert.equal(sentMessages(fake).filter((m) => m.item_list[0].text_item?.text === '最终回复').length, 1);
  } finally {
    await fast.stop().catch(() => {});
    await fake.close();
  }
});

test('Push immediately after an Inbound sees the fresh Context Token', async () => {
  const fake = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-push')], cursor: 'cur-1' }],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir, fakeHost());
  try {
    await waitFor(() => host.injected.length === 1);
    const result = await pushText({ stateDir, text: 'push now' });
    assert.equal(result.ownerUserId, 'owner@im.wechat');
    assert.ok(sentMessages(fake).some((m) => m.item_list[0].text_item?.text === 'push now'));
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});


test('expiry reminder is sent once, refresh Inbound is consumed, confirmed, and not forwarded to Pi', async () => {
  const localNow = new Date(2026, 5, 15, 10, 0, 0).getTime();
  const updatedAt = new Date(localNow - 20 * 60 * 60 * 1000).toISOString();
  const fake = await startFakeIlink({ updates: [] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  saveCredentials(stateDir, { botToken: 'tok-test', baseUrl: fake.baseUrl, savedAt: new Date().toISOString() });
  saveConfig(stateDir, { owner_user_id: 'owner@im.wechat' });
  saveState(stateDir, {
    cursor: '',
    processed_fingerprints: [],
    context_tokens: { 'owner@im.wechat': { context_token: 'ctx-old', updated_at: updatedAt } },
  });
  const host = fakeHost();
  const channel = new WechatChannel({
    baseUrl: fake.baseUrl,
    botToken: 'tok-test',
    stateDir,
    host,
    pollIntervalMs: 5,
    reminderTickMs: 5,
    now: () => localNow,
  });
  try {
    await channel.start();
    await waitFor(() =>
      sentMessages(fake).some((m) =>
        (m.item_list[0].text_item?.text ?? '').includes('4 小时后会话过期，无法再继续接收消息推送，如果需要接收消息推送，请回复任意内容延长会话时间。'),
      ),
    );
    const reminder = sentMessages(fake).find((m) => (m.item_list[0].text_item?.text ?? '').includes('后会话过期'));
    assert.equal(reminder?.context_token, 'ctx-old');

    fake.pushUpdate({ msgs: [textMessage('owner@im.wechat', '1', 'ctx-new')] });
    await waitFor(() => sentMessages(fake).some((m) => m.item_list[0].text_item?.text === '已成功延长会话时间'));
    const confirm = sentMessages(fake).find((m) => m.item_list[0].text_item?.text === '已成功延长会话时间');
    assert.equal(confirm?.context_token, 'ctx-new');
    assert.equal(host.injected.length, 0, 'refresh Inbound must not be forwarded to Pi');

    fake.pushUpdate({ msgs: [textMessage('owner@im.wechat', 'hello', 'ctx-3')] });
    await waitFor(() => host.injected.length === 1);
    assert.deepEqual(host.injected, ['hello']);
    assert.equal(sentMessages(fake).filter((m) => (m.item_list[0].text_item?.text ?? '').includes('后会话过期')).length, 1);
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});

test('Ack is sent immediately without waiting for the typing ticket request', async () => {
  const fake = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-fast')], cursor: 'cur-1' }],
    getConfigDelayMs: 150,
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir, fakeHost());
  try {
    await waitFor(
      () => sentMessages(fake).some((m) => m.item_list[0].text_item?.text === '收到，处理中，请稍等一会...'),
      80,
    );
    assert.equal(host.injected.length, 1);
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});

test('refresh confirmation retries a transient failure without forwarding the reply', async () => {
  const localNow = new Date(2026, 5, 15, 10, 0, 0).getTime();
  const updatedAt = new Date(localNow - 20 * 60 * 60 * 1000).toISOString();
  const fake = await startFakeIlink({ updates: [], failSendMessageAt: [2] });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  saveCredentials(stateDir, { botToken: 'tok-test', baseUrl: fake.baseUrl, savedAt: new Date().toISOString() });
  saveConfig(stateDir, { owner_user_id: 'owner@im.wechat' });
  saveState(stateDir, {
    cursor: '',
    processed_fingerprints: [],
    context_tokens: { 'owner@im.wechat': { context_token: 'ctx-old', updated_at: updatedAt } },
  });
  const host = fakeHost();
  const channel = new WechatChannel({
    baseUrl: fake.baseUrl,
    botToken: 'tok-test',
    stateDir,
    host,
    pollIntervalMs: 5,
    reminderTickMs: 5,
    retryDelayMs: 5,
    now: () => localNow,
  });
  try {
    await channel.start();
    await waitFor(() => sentMessages(fake).some((m) => (m.item_list[0].text_item?.text ?? '').includes('后会话过期')));
    fake.pushUpdate({ msgs: [textMessage('owner@im.wechat', '续期', 'ctx-new')] });
    await waitFor(() => sentMessages(fake).some((m) => m.item_list[0].text_item?.text === '已成功延长会话时间'));
    const confirms = sentMessages(fake).filter((m) => m.item_list[0].text_item?.text === '已成功延长会话时间');
    assert.equal(confirms.length, 1);
    assert.equal(confirms[0].context_token, 'ctx-new');
    assert.equal(host.injected.length, 0);
    fake.pushUpdate({ msgs: [textMessage('owner@im.wechat', '联系 Pi', 'ctx-3')] });
    await waitFor(() => host.injected.length === 1);
    assert.deepEqual(host.injected, ['联系 Pi']);
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});

test('channel sendPush uses the live in-memory Context Token', async () => {
  const fake = await startFakeIlink({
    updates: [{ msgs: [textMessage('owner@im.wechat', '你好', 'ctx-live')], cursor: 'cur-1' }],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const { channel, host } = await startChannelForTest(fake, stateDir, fakeHost());
  try {
    await waitFor(() => host.injected.length === 1);
    const result = await channel.sendPush('外部程序推送');
    assert.equal(result.chunks, 1);
    assert.ok(
      sentMessages(fake).some(
        (m) => m.item_list[0].text_item?.text === '外部程序推送' && m.context_token === 'ctx-live',
      ),
    );
  } finally {
    await channel.stop().catch(() => {});
    await fake.close();
  }
});
