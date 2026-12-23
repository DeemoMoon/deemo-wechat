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
}

export interface WechatPanelActions {
  login(): void;
  refresh(): void;
  askLogout(): void;
  confirmLogout(): void;
  cancelConfirm(): void;
  close(): void;
}

export const PANEL_INNER_WIDTH = 46;
export const PANEL_WIDTH = PANEL_INNER_WIDTH + 4;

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

function wrap(text: string, width: number, maxLines = 3): string[] {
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
    if (rest && lines.length === maxLines) lines[maxLines - 1] = `${truncateToWidth(lines[maxLines - 1]!, width - 1, '')}…`;
  }
  return lines.slice(0, maxLines);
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

  private statusLine(label: string, token: 'accent' | 'warning' | 'error' | 'muted'): string {
    return `状态：${this.theme.fg(token, `● ${label}`)}`;
  }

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

  private bodyFor(): { body: string[]; hint: string } {
    const { state, theme } = this;
    const muted = (text: string) => theme.fg('muted', text);
        const inner = PANEL_INNER_WIDTH;

    switch (state.phase) {
      case 'login-loading':
        return {
          body: ['', centered(muted('正在获取登录二维码…'), inner), '', this.statusLine('获取二维码中', 'warning')],
          hint: 'Esc 取消',
        };
      case 'login': {
        const body: string[] = [''];
        if (state.qrLines && state.qrLines.length > 0) {
          for (const line of state.qrLines) body.push(centered(line, inner));
        } else {
          body.push(centered(muted('（二维码内容为空）'), inner));
        }
        body.push('');
        if (state.loginError) {
          body.push(this.statusLine('登录失败', 'error'));
          for (const line of wrap(state.loginError, inner - 2, 2)) body.push(` ${theme.fg('error', line)}`);
          return { body, hint: 'L 重试 · Esc 关闭' };
        }
        const elapsed = state.loginStartedAt ? Math.max(0, Math.floor((Date.now() - state.loginStartedAt) / 1000)) : 0;
        body.push(this.statusLine(`等待扫码（${elapsed}s / 120s）`, 'warning'));
        body.push(` ${muted('请用微信扫描二维码，确认后自动连接')}`);
        return { body, hint: 'L 刷新二维码 · Esc 取消' };
      }
      case 'connected': {
        const owner = state.ownerUserId ?? state.status.ownerUserId ?? '待认领';
        const detail = state.status.detail.replace(/^已连接，?/, '') || '等待 Inbound';
        const rows = [
          '',
          `Owner：${truncateToWidth(owner, inner - 7, '…')}`,
          `会话：${truncateToWidth(state.sessionLabel ?? '当前会话', inner - 3, '…')}`,
          `工作目录：${truncateToWidth(state.cwd ?? '—', inner - 5, '…')}`,
          '',
          this.statusLine(`已连接 · ${detail}`, 'accent'),
        ];
        return { body: rows, hint: 'L 重新登录 · O 退出登录 · R 刷新 · Esc 关闭' };
      }
      case 'confirm-logout':
        return {
          body: [
            '',
            centered(theme.fg('warning', '确认退出登录？'), inner),
            centered(muted('将删除本机 Bot 凭证与状态'), inner),
            '',
            centered(`[Y] 确认退出    [N] 取消`, inner),
          ],
          hint: 'Y 确认 · N/Esc 取消',
        };
      case 'logged-out':
        return {
          body: ['', centered(muted('尚未登录微信 Bot'), inner), '', this.statusLine('未登录', 'muted'), ` ${muted('按 L 扫码登录')}`],
          hint: 'L 登录 · Esc 关闭',
        };
      case 'error':
      default: {
        const rows = [this.statusLine('连接错误', 'error'), ''];
        const errorText = state.errorText ?? state.loginError ?? '未知错误';
        for (const line of wrap(errorText, inner - 1, 3)) rows.push(theme.fg('error', line));
        rows.push('', ` ${muted('L 重新扫码，或 O 退出登录后重试')}`);
        return { body: rows, hint: 'L 重新登录 · O 退出登录 · R 刷新 · Esc 关闭' };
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
      else if (key === 'n' || matchesKey(data, 'escape')) actions.cancelConfirm();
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
