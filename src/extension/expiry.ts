export const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const REMIND_LEAD_MS = 4 * 60 * 60 * 1000;
export const REMIND_AFTER_SILENCE_MS = 4 * 60 * 60 * 1000;
export const REMIND_WINDOW_START_MS = 9 * 60 * 60 * 1000;
export const REMIND_WINDOW_END_MS = 18 * 60 * 60 * 1000;
export const REFRESH_CONFIRM_TEXT = '已成功延长会话时间';

function localDayStart(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function minuteOffset(ms: number): number {
  const dayStart = localDayStart(ms);
  return ms - dayStart;
}

/**
 * When the one-shot expiry reminder for a Context Token last refreshed at
 * `updatedAtMs` should be sent, clamped into the local 09:00–18:00 window.
 */
export function nextReminderAt(updatedAtMs: number): number {
  const expireAt = updatedAtMs + SESSION_WINDOW_MS;
  const base = expireAt - REMIND_LEAD_MS;
  const dayStart = localDayStart(base);
  const offset = base - dayStart;

  if (offset >= REMIND_WINDOW_START_MS && offset <= REMIND_WINDOW_END_MS) return base;
  if (offset > REMIND_WINDOW_END_MS) return dayStart + REMIND_WINDOW_END_MS;

  const morning = dayStart + REMIND_WINDOW_START_MS;
  if (morning < expireAt) return morning;
  return dayStart - SESSION_WINDOW_MS + REMIND_WINDOW_END_MS;
}

export function shouldSendReminder(updatedAtIso: string, nowMs: number, remindedFor?: string): boolean {
  if (remindedFor === updatedAtIso) return false;
  const updatedAtMs = Date.parse(updatedAtIso);
  if (!Number.isFinite(updatedAtMs)) return false;
  const expireAt = updatedAtMs + SESSION_WINDOW_MS;
  if (nowMs >= expireAt) return false;
  if (nowMs - updatedAtMs < REMIND_AFTER_SILENCE_MS) return false;
  const offset = minuteOffset(nowMs);
  // allow 1s jitter past 18:00 so a timer scheduled exactly at 18:00 is not missed
  if (offset < REMIND_WINDOW_START_MS || offset > REMIND_WINDOW_END_MS + 1_000) return false;
  return nowMs >= nextReminderAt(updatedAtMs);
}

export function formatRemaining(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours > 0 && rest > 0) return `${hours} 小时 ${rest} 分钟`;
  if (hours > 0) return `${hours} 小时`;
  return `${rest} 分钟`;
}

export function reminderText(remainingMs: number): string {
  return `${formatRemaining(remainingMs)}后会话过期，无法再继续接收消息推送，如果需要接收消息推送，请回复任意内容延长会话时间。`;
}
