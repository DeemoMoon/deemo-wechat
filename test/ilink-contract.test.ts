import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIlink } from './fake-ilink.ts';
import { fetchLoginQr, getConfig, getUpdates, sendMessage, sendTyping } from '../src/ilink/client.ts';
import { createFileLogger } from '../src/log.ts';

test('sendMessage carries protocol-required fields with a unique client_id per message', async () => {
  const fake = await startFakeIlink({ statuses: [] });
  try {
    await sendMessage(fake.baseUrl, 'tok', { toUserId: 'owner@im.wechat', text: 'a', contextToken: 'ctx-1' });
    await sendMessage(fake.baseUrl, 'tok', { toUserId: 'owner@im.wechat', text: 'b', contextToken: 'ctx-1' });
    const msgs = fake.requests.filter((r) => r.path === '/ilink/bot/sendmessage').map((r) => r.body.msg as any);

    assert.equal(msgs.length, 2);
    for (const msg of msgs) {
      assert.equal(msg.from_user_id, '');
      assert.equal(msg.message_type, 2);
      assert.equal(msg.message_state, 2);
      assert.equal(msg.context_token, 'ctx-1');
      assert.equal(typeof msg.client_id, 'string');
      assert.ok(msg.client_id.length > 0);
    }
    assert.notEqual(msgs[0].client_id, msgs[1].client_id);
    const req = fake.requests.find((r) => r.path === '/ilink/bot/sendmessage')!;
    assert.equal(req.body.base_info.channel_version, '2.4.8');
    assert.ok(req.body.base_info.bot_agent);
  } finally {
    await fake.close();
  }
});

test('getConfig and sendTyping use the official request shapes', async () => {
  const fake = await startFakeIlink({ statuses: [] });
  try {
    const config = await getConfig(fake.baseUrl, 'tok', { ilinkUserId: 'owner@im.wechat', contextToken: 'ctx-1' });
    assert.equal(config.typingTicket, 'ticket-1');
    await sendTyping(fake.baseUrl, 'tok', { ilinkUserId: 'owner@im.wechat', typingTicket: 'ticket-1', status: 1 });
    await sendTyping(fake.baseUrl, 'tok', { ilinkUserId: 'owner@im.wechat', typingTicket: 'ticket-1', status: 2 });

    const configReq = fake.requests.find((r) => r.path === '/ilink/bot/getconfig')!;
    assert.equal(configReq.body.ilink_user_id, 'owner@im.wechat');
    assert.equal(configReq.body.context_token, 'ctx-1');
    const typingReqs = fake.requests.filter((r) => r.path === '/ilink/bot/sendtyping');
    assert.deepEqual(
      typingReqs.map((r) => r.body),
      [
        { ilink_user_id: 'owner@im.wechat', typing_ticket: 'ticket-1', status: 1, base_info: typingReqs[0].body.base_info },
        { ilink_user_id: 'owner@im.wechat', typing_ticket: 'ticket-1', status: 2, base_info: typingReqs[1].body.base_info },
      ],
    );
  } finally {
    await fake.close();
  }
});

test('getUpdates and login QR use official methods, headers and base_info', async () => {
  const fake = await startFakeIlink({ statuses: [] });
  try {
    await getUpdates(fake.baseUrl, 'tok', 'cur-0');
    await fetchLoginQr(fake.baseUrl);

    const updates = fake.requests.find((r) => r.path === '/ilink/bot/getupdates')!;
    assert.equal(updates.method, 'POST');
    assert.equal(updates.body.get_updates_buf, 'cur-0');
    assert.equal(updates.headers.authorization, 'Bearer tok');
    assert.equal(updates.headers.authorizationtype, 'ilink_bot_token');
    assert.ok(updates.headers['x-wechat-uin']);

    const qr = fake.requests.find((r) => r.path.startsWith('/ilink/bot/get_bot_qrcode'))!;
    assert.equal(qr.method, 'POST');
    assert.deepEqual(qr.body, { local_token_list: [] });
  } finally {
    await fake.close();
  }
});

test('file logger appends timestamped private lines, rotates, and reads tails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ilink-logs-'));
  const file = join(dir, 'logs', 'wechat-ilink.log');
  const log = createFileLogger(file, 120);

  log('发出 Outbound：to=owner，长度=7');
  log('收到 Inbound：from=owner，类型=text');
  await log.flush();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\d{4}-\d{2}-\d{2}T.* 发出 Outbound：to=owner，长度=7$/);

  log('第三次日志会把旧文件轮转掉');
  await log.flush();
  assert.ok(statSync(`${file}.1`).isFile());
});
