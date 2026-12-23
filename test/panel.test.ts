import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_WIDTH, WechatPanel, type WechatPanelActions, type WechatPanelState } from '../src/extension/panel.ts';
import { visibleWidth as visibleWidthStub } from '@earendil-works/pi-tui';

const theme = { fg: (_token: string, text: string) => text } as any;

function makePanel(state: WechatPanelState) {
  const calls: string[] = [];
  const actions: WechatPanelActions = {
    login: () => calls.push('login'),
    refresh: () => calls.push('refresh'),
    askLogout: () => calls.push('askLogout'),
    confirmLogout: () => calls.push('confirmLogout'),
    cancelConfirm: () => calls.push('cancelConfirm'),
    close: () => calls.push('close'),
  };
  const tui = { requestRender: () => calls.push('render') } as any;
  return { panel: new WechatPanel(tui, theme, state, actions), calls };
}

const baseStatus = { active: false, detail: '未激活' };

test('login panel shows centered QR, border, status line and key hints', () => {
  const { panel, calls } = makePanel({
    phase: 'login',
    status: baseStatus,
    hasCredentials: false,
    qrLines: ['█▀▀█', '█▄▄█'],
    loginStartedAt: Date.now() - 2000,
  });
  const lines = panel.render(50);
  assert.match(lines[0]!, /^╭─ 微信连接/);
  assert.match(lines.join('\n'), /█▀▀█/);
  assert.match(lines.join('\n'), /状态：等待扫码/);
  assert.match(lines.at(-1)!, /按 L 刷新二维码 · 按 Esc 取消/);
  assert.ok(lines.every((line) => visibleWidthStub(line) === PANEL_WIDTH));

  panel.handleInput('l');
  panel.handleInput('\u001b');
  assert.deepEqual(calls, ['login', 'close']);
});

test('connected panel shows Owner, session and logout/refresh hint', () => {
  const { panel, calls } = makePanel({
    phase: 'connected',
    status: { active: true, ownerUserId: 'owner@im.wechat', detail: '已连接，等待 Inbound' },
    hasCredentials: true,
    ownerUserId: 'owner@im.wechat',
    sessionLabel: '01a2a091（工作）',
    cwd: '/home/sunqiulei',
  });
  const text = panel.render(68).join('\n');
  assert.match(text, /状态\s+已连接/);
  assert.match(text, /所有者\s+owner@im\.wechat/);
  assert.match(text, /当前会话\s+01a2a091（工作）/);
  assert.match(text, /按 O 退出/);
  panel.handleInput('o');
  panel.handleInput('r');
  assert.deepEqual(calls, ['askLogout', 'refresh']);
  assert.equal(calls.includes('close'), false);
});

test('logout asks for confirmation: y confirms, n or Esc cancels', () => {
  const confirm = makePanel({ phase: 'confirm-logout', status: baseStatus, hasCredentials: true });
  assert.match(confirm.panel.render(68).join('\n'), /确认退出登录/);
  confirm.panel.handleInput('y');
  assert.deepEqual(confirm.calls, ['confirmLogout']);

  const cancel = makePanel({ phase: 'confirm-logout', status: baseStatus, hasCredentials: true, previousPhase: 'connected' });
  cancel.panel.handleInput('n');
  cancel.panel.handleInput('\u001b');
  cancel.panel.handleInput('q');
  assert.deepEqual(cancel.calls, ['cancelConfirm', 'cancelConfirm', 'cancelConfirm']);
});

test('error panel shows the failure reason and retry/clear hints', () => {
  const { panel } = makePanel({
    phase: 'error',
    status: { active: false, detail: '错误：HTTP 401' },
    hasCredentials: true,
    errorText: 'HTTP 401',
  });
  const text = panel.render(68).join('\n');
  assert.match(text, /状态\s+连接错误/);
  assert.match(text, /HTTP 401/);
  assert.match(text, /按 L 重新登录 · 按 O 退出/);
});

test('all rendered lines fit the panel width and bottom hint is centered', () => {
  const { panel } = makePanel({
    phase: 'connected',
    status: { active: true, ownerUserId: 'owner@im.wechat', detail: '已连接，等待新消息' },
    hasCredentials: true,
    ownerUserId: 'owner@im.wechat',
    sessionLabel: '01a2a091（微信开发）',
    cwd: '/home/sunqiulei/Pi开发/wechat',
    pushWindow: '剩余 23 小时 58 分',
  });
  const lines = panel.render(PANEL_WIDTH);
  assert.ok(lines.every((line) => visibleWidthStub(line) === PANEL_WIDTH));
  const bottom = lines.at(-1)!.replace(/\x1b\[[0-9;]*m/g, '');
  const leftDashes = bottom.indexOf(' ');
  const rightDashes = bottom.length - 1 - bottom.lastIndexOf(' ');
  assert.ok(Math.abs(leftDashes - rightDashes) <= 2);
});
