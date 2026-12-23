import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIlink, type FakeIlink } from './fake-ilink.ts';
import { createWechatSendTool } from '../src/bridge/push-tool.ts';
import { saveState } from '../src/state/state-store.ts';
import { saveCredentials } from '../src/state/token-store.ts';

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

interface TestTool {
  execute(toolCallId: string, params: { text: string }): Promise<ToolResult>;
}

function asTestTool(tool: ReturnType<typeof createWechatSendTool>): TestTool {
  return tool as unknown as TestTool;
}

function sentMessages(fake: FakeIlink) {
  return fake.requests
    .filter((request) => request.path === '/ilink/bot/sendmessage')
    .map(
      (request) =>
        request.body.msg as {
          to_user_id: string;
          context_token: string;
          item_list: Array<{ text_item?: { text?: string } }>;
        },
    );
}

function resultText(result: ToolResult): string {
  return result.content.map((block) => block.text ?? '').join('');
}

function seedState(
  stateDir: string,
  baseUrl: string,
  updatedAt: string | undefined,
  ownerUserId = 'owner@im.wechat',
  contextToken = 'ctx-1',
) {
  saveCredentials(stateDir, {
    botToken: 'tok-test',
    baseUrl,
    savedAt: '2026-01-01T00:00:00.000Z',
  });
  if (updatedAt !== undefined) {
    saveState(stateDir, {
      cursor: 'cur-1',
      processed_fingerprints: [],
      context_tokens: {
        [ownerUserId]: { context_token: contextToken, updated_at: updatedAt },
      },
    });
  }
}

test('wechat_send tool sends a Push to the Owner with the latest Context Token within the window', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const now = Date.parse('2026-01-02T12:00:00.000Z');
  seedState(stateDir, fake.baseUrl, new Date(now - 60_000).toISOString());

  try {
    const tool = asTestTool(createWechatSendTool({ stateDir: () => stateDir, now: () => now }));
    const result = await tool.execute('call-1', { text: '你好，Owner' });

    assert.notEqual(result.isError, true);
    assert.match(resultText(result), /Sent via WeChat/);
    const sent = sentMessages(fake);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to_user_id, 'owner@im.wechat');
    assert.equal(sent[0].context_token, 'ctx-1');
    assert.equal(sent[0].item_list[0].text_item?.text, '你好，Owner');
  } finally {
    await fake.close();
  }
});

test('wechat_send tool chunks long Push text in order', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const now = Date.parse('2026-01-02T12:00:00.000Z');
  seedState(stateDir, fake.baseUrl, new Date(now - 60_000).toISOString());
  const longText = Array.from({ length: 4500 }, (_, index) => String(index % 10)).join('');

  try {
    const tool = asTestTool(createWechatSendTool({ stateDir: () => stateDir, now: () => now }));
    const result = await tool.execute('call-long', { text: longText });

    assert.notEqual(result.isError, true);
    const sent = sentMessages(fake);
    assert.deepEqual(
      sent.map((message) => message.item_list[0].text_item?.text?.length),
      [2000, 2000, 500],
    );
    assert.equal(sent.map((message) => message.item_list[0].text_item?.text ?? '').join(''), longText);
    assert.ok(sent.every((message) => message.context_token === 'ctx-1' && message.to_user_id === 'owner@im.wechat'));
  } finally {
    await fake.close();
  }
});

test('wechat_send tool returns an explicit error and sends nothing when the Context Token is expired', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  const now = Date.parse('2026-01-02T12:00:00.000Z');
  seedState(stateDir, fake.baseUrl, new Date(now - 25 * 60 * 60 * 1000).toISOString());

  try {
    const tool = asTestTool(createWechatSendTool({ stateDir: () => stateDir, now: () => now }));
    const result = await tool.execute('call-expired', { text: 'hello' });

    assert.equal(result.isError, true);
    assert.match(resultText(result), /expired/i);
    assert.match(resultText(result), /24 hours/);
    assert.equal(sentMessages(fake).length, 0);
  } finally {
    await fake.close();
  }
});

test('wechat_send tool returns an explicit error and sends nothing when no Context Token exists', async () => {
  const fake = await startFakeIlink({});
  const stateDir = mkdtempSync(join(tmpdir(), 'ilink-state-'));
  seedState(stateDir, fake.baseUrl, undefined);

  try {
    const tool = asTestTool(createWechatSendTool({ stateDir: () => stateDir }));
    const result = await tool.execute('call-missing', { text: 'hello' });

    assert.equal(result.isError, true);
    assert.match(resultText(result), /Context Token/);
    assert.equal(sentMessages(fake).length, 0);
  } finally {
    await fake.close();
  }
});
