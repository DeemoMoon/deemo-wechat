import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REFRESH_CONFIRM_TEXT,
  formatRemaining,
  nextReminderAt,
  reminderText,
  shouldSendReminder,
} from '../src/extension/expiry.ts';

const local = (day: number, hour: number, minute = 0) => new Date(2026, 5, day, hour, minute, 0, 0).getTime();

test('reminder is normally 4 hours before expiry when inside 09:00-18:00', () => {
  const updated = local(15, 20);
  assert.equal(nextReminderAt(updated), local(16, 16));
});

test('evening reminder after 18:00 is pulled back to 18:00 the same day', () => {
  // last message 00:00 -> expiry 24:00 -> base 20:00 -> reminds at 18:00
  assert.equal(nextReminderAt(local(15, 0)), local(15, 18));
  // last message 01:00 -> expiry next day 01:00 -> base 21:00 -> reminds at 18:00
  assert.equal(nextReminderAt(local(15, 1)), local(15, 18));
});

test('early-morning reminder moves to 09:00 when still before expiry', () => {
  // last message 10:00 -> expiry next day 10:00 -> base next day 06:00 -> 09:00
  assert.equal(nextReminderAt(local(15, 10)), local(16, 9));
});

test('early-morning base whose 09:00 would be past expiry moves to previous day 18:00', () => {
  // last message 06:00 -> expiry next day 06:00 -> base next day 02:00 -> 09:00 > expiry
  assert.equal(nextReminderAt(local(15, 6)), local(15, 18));
});

test('shouldSendReminder enforces window, silence, expiry and one-shot per token', () => {
  const updated = local(15, 6);
  const updatedIso = new Date(updated).toISOString();
  assert.equal(shouldSendReminder(updatedIso, local(15, 17, 59), undefined), false);
  assert.equal(shouldSendReminder(updatedIso, local(15, 18, 0), undefined), true);
  assert.equal(shouldSendReminder(updatedIso, local(15, 18, 0) + 999, undefined), true);
  assert.equal(shouldSendReminder(updatedIso, local(15, 18, 0) + 30_000, undefined), false);
  assert.equal(shouldSendReminder(updatedIso, local(15, 19, 0), undefined), false);
  assert.equal(shouldSendReminder(updatedIso, local(15, 18, 0), updatedIso), false);
  // expiry: updated 06:00 day 15 -> expires 06:00 day 16, and 06:00 is outside window anyway
  const afternoon = new Date(local(15, 14)).toISOString();
  assert.equal(shouldSendReminder(afternoon, local(16, 14, 0), undefined), false);
  // less than 4h silence even if at reminder time cannot happen normally; guard
  const recent = new Date(local(15, 17, 30)).toISOString();
  assert.equal(shouldSendReminder(recent, local(15, 18, 0), undefined), false);
});

test('remaining time and reminder copy', () => {
  assert.equal(formatRemaining(4 * 60 * 60 * 1000), '4 小时');
  assert.equal(formatRemaining(2 * 60 * 60 * 1000 + 30 * 60 * 1000), '2 小时 30 分钟');
  assert.equal(formatRemaining(30 * 60 * 1000), '30 分钟');
  assert.equal(
    reminderText(2 * 60 * 60 * 1000 + 30 * 60 * 1000),
    '2 小时 30 分钟后会话过期，无法再继续接收消息推送，如果需要接收消息推送，请回复任意内容延长会话时间。',
  );
  assert.equal(REFRESH_CONFIRM_TEXT, '已成功延长会话时间');
});
