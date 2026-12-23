import type { Theme } from '@earendil-works/pi-coding-agent';
import { matchesKey, truncateToWidth, visibleWidth, type Component, type TUI } from '@earendil-works/pi-tui';
import type { ChannelStatus } from './channel.ts';

export type PanelPhase = 'connected' | 'login' | 'login-loading' | 'error' | 'logged-out' | 'confirm-logout';

export interface WechatPanelState {
  phase: PanelPhase;
  status: ChannelStatus;
  hasCredentials: boolean;
  qrLines?: string[];
  loginStartedAt?: number;
  loginError?: string;
  errorText?: string;
  previousPhase?: PanelPhase;
  sessionLabel?: string;
  cwd?: string;
  ownerUserId?: string;
  pushWindow?: string;
}

export interface WechatPanelActions {
  login(): void;
  refresh(): void;
  askLogout(): void;
  confirmLogout(): void;
  cancelConfirm(): void;
  close(): void;
}

export const PANEL_INNER_WIDTH = 64;
export const PANEL_WIDTH = PANEL_INNER_WIDTH + 4;
const FIELD_LABEL_WIDTH = 8;
const FIELD_INDENT = '  ';

function fit(text: string, width: number): string {
  const cut = truncateToWidth(text, width, '…');
  const w = visibleWidth(cut);
  return w >= width ? cut : `${cut}${' '.repeat(width - w)}`;
}

function centered(text: string, width: number): string {
  const w = visibleWidth(text);
  if (w >= width) return truncateToWidth(text, width, '…');
  const left = Math.floor((width - w) / 2);
  return `${' '.repeat(left)}${text}${' '.repeat(width - w - left)}`;
}

function wrap(text: string, width: number, maxLines = 4): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let rest = paragraph;
    if (!rest) {
      lines.push('');
      continue;
    }
    while (rest && lines.length < maxLines) {
      let taken = '';
      let takenWidth = 0;
      let index = 0;
      while (index < rest.length) {
        const char = rest[index]!;
        const w = visibleWidth(char);
        if (takenWidth + w > width) break;
        taken += char;
        takenWidth += w;
        index += 1;
      }
      if (!taken) break;
      lines.push(taken);
      rest = rest.slice(index);
    }
    if (rest && lines.length === maxLines) {
      lines[maxLines - 1] = `${truncateToWidth(lines[maxLines - 1]!, Math.max(0, width - 1), '')}…`;
    }
  }
  return lines.slice(0, maxLines);
}

function padRight(text: string, width: number): string {
  const w = visibleWidth(text);
  return w >= width ? truncateToWidth(text, width, '…') : `${text}${' '.repeat(width - w)}`;
}

export class WechatPanel implements Component {
  focused = false;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly state: WechatPanelState;
  private readonly actions: WechatPanelActions;

  constructor(tui: TUI, theme: Theme, state: WechatPanelState, actions: WechatPanelActions) {
    this.tui = tui;
    this.theme = theme;
    this.state = state;
    this.actions = actions;
  }

  requestRender(): void {
    this.tui.requestRender();
  }

  invalidate(): void {}

  private frame(title: string, body: string[], hint: string): string[] {
    const inner = PANEL_INNER_WIDTH;
    const total = inner + 4;
    const border = this.theme.fg('borderMuted', '│');
    const titleText = truncateToWidth(title, Math.max(0, total - 5), '…');
    const topFill = Math.max(0, total - 5 - visibleWidth(titleText));
    const top = `${this.theme.fg('borderMuted', '╭─')} ${this.theme.fg('accent', titleText)} ${this.theme.fg(
      'borderMuted',
      `${'─'.repeat(topFill)}╮`,
    )}`;
    const hintText = truncateToWidth(hint, Math.max(0, total - 4), '…');
    const fill = Math.max(0, total - 4 - visibleWidth(hintText));
    const left = Math.floor(fill / 2);
    const right = fill - left;
    const bottom = `${this.theme.fg('borderMuted', '╰')}${this.theme.fg('borderMuted', '─'.repeat(left))} ${this.theme.fg(
      'muted',
      hintText,
    )} ${this.theme.fg('borderMuted', '─'.repeat(right))}${this.theme.fg('borderMuted', '╯')}`;
    const rows = body.map((row) => `${border} ${fit(row, inner)} ${border}`);
    return [top, ...rows, bottom];
  }

  private statusText(label: string, tone: 'accent' | 'warning' | 'error' | 'muted'): string {
    return `状态：${this.theme.fg(tone, label)}`;
  }

  private field(label: string, value: string, maxLines = 1): string[] {
    const valueWidth = PANEL_INNER_WIDTH - FIELD_INDENT.length - FIELD_LABEL_WIDTH - 2;
    const lines = wrap(value, valueWidth, maxLines);
    const prefix = `${FIELD_INDENT}${this.theme.fg('muted', padRight(label, FIELD_LABEL_WIDTH))}  `;
    const continuation = `${FIELD_INDENT}${' '.repeat(FIELD_LABEL_WIDTH)}  `;
    return lines.map((line, index) => `${index === 0 ? prefix : continuation}${line}`);
  }

  private centeredBody(...lines: string[]): string[] {
    return lines.map((line) => centered(line, PANEL_INNER_WIDTH));
  }

  private bodyFor(): { body: string[]; hint: string } {
    const { state, theme } = this;
    const muted = (text: string) => theme.fg('muted', text);

    switch (state.phase) {
      case 'login-loading':
        return {
          body: ['', centered(muted('正在获取登录二维码…'), PANEL_INNER_WIDTH), '', centered(this.statusText('获取二维码中', 'warning'), PANEL_INNER_WIDTH)],
          hint: '按 Esc 取消',
        };
      case 'login': {
        const body: string[] = [''];
        if (state.qrLines && state.qrLines.length > 0) {
          for (const line of state.qrLines) body.push(centered(line, PANEL_INNER_WIDTH));
        } else {
          body.push(centered(muted('（二维码内容为空）'), PANEL_INNER_WIDTH));
        }
        body.push('');
        if (state.loginError) {
          body.push(centered(this.statusText('登录失败', 'error'), PANEL_INNER_WIDTH));
          for (const line of wrap(state.loginError, PANEL_INNER_WIDTH - 4, 2)) {
            body.push(centered(theme.fg('error', line), PANEL_INNER_WIDTH));
          }
          return { body, hint: '按 L 重试 · 按 Esc 关闭' };
        }
        const elapsed = state.loginStartedAt ? Math.max(0, Math.floor((Date.now() - state.loginStartedAt) / 1000)) : 0;
        body.push(centered(this.statusText(`等待扫码（已等 ${elapsed} 秒 / 120 秒）`, 'warning'), PANEL_INNER_WIDTH));
        body.push(centered(muted('请用微信扫描二维码，确认后自动连接'), PANEL_INNER_WIDTH));
        return { body, hint: '按 L 刷新二维码 · 按 Esc 取消' };
      }
      case 'connected': {
        const detail = state.status.detail.replace(/^已连接，?/, '') || '等待新消息';
        const rows: string[] = [
          '',
          ...this.field('状态', theme.fg('accent', '已连接')),
          ...this.field('所有者', state.ownerUserId ?? state.status.ownerUserId ?? '待认领'),
          ...this.field('当前会话', state.sessionLabel ?? '当前会话'),
          ...this.field('工作目录', state.cwd ?? '—'),
          ...this.field('通道', detail),
          ...this.field('推送窗口', state.pushWindow ?? '暂无（先给 Bot 发条消息）'),
        ];
        return { body: rows, hint: '按 L 重新登录 · 按 O 退出 · 按 R 刷新 · Esc 关闭' };
      }
      case 'confirm-logout':
        return {
          body: this.centeredBody(
            '',
            theme.fg('warning', '确认退出登录？'),
            muted('将删除本机凭证与状态文件'),
            '',
            '按 Y 确认 · 按 N 取消',
          ),
          hint: '按 Y 确认 · 按 N 或 Esc 取消',
        };
      case 'logged-out':
        return {
          body: this.centeredBody('', this.statusText('未登录', 'muted'), muted('按 L 扫码登录微信机器人')),
          hint: '按 L 登录 · 按 Esc 关闭',
        };
      case 'error':
      default: {
        const rows: string[] = [
          '',
          ...this.field('状态', theme.fg('error', '连接错误')),
          '',
          ...this.field('原因', state.errorText ?? state.loginError ?? '未知错误', 3),
          ...this.field('提示', '按 L 重新扫码登录，或按 O 退出登录后重试', 2),
        ];
        return { body: rows, hint: '按 L 重新登录 · 按 O 退出 · 按 R 刷新 · Esc 关闭' };
      }
    }
  }

  render(_width: number): string[] {
    const { body, hint } = this.bodyFor();
    return this.frame('微信连接', body, hint);
  }

  handleInput(data: string): void {
    const { state, actions } = this;
    const key = data.length === 1 ? data.toLowerCase() : data;
    if (state.phase === 'confirm-logout') {
      if (key === 'y') actions.confirmLogout();
      else if (key === 'n' || key === 'q' || matchesKey(data, 'escape')) actions.cancelConfirm();
      return;
    }
    if (matchesKey(data, 'escape') || key === 'q') {
      actions.close();
      return;
    }
    if (key === 'l') actions.login();
    else if (key === 'o') actions.askLogout();
    else if (key === 'r') actions.refresh();
  }
}
