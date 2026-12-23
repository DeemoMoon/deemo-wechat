import {
  ITEM_TYPE_TEXT,
  MESSAGE_TYPE_USER,
  TYPING_STATUS_START,
  TYPING_STATUS_STOP,
  IlinkApiError,
  getConfig,
  getUpdates,
  sendMessage,
  sendTyping,
  type InboundMessage,
} from '../ilink/client.ts';
import { chunkText } from '../bridge/chunk.ts';
import { pushText, PushError } from '../bridge/push.ts';
import { loadConfig, saveConfig, type BotConfig } from '../state/config-store.ts';
import { acquireLock, releaseLock } from '../state/lock.ts';
import { BotStateStore } from '../state/state-store.ts';
import { errorMessage, sleep } from '../util.ts';
import {
  REFRESH_CONFIRM_TEXT,
  SESSION_WINDOW_MS,
  formatRemaining,
  nextReminderAt,
  reminderText,
  shouldSendReminder,
} from './expiry.ts';
import { InboundLedger, type LedgerItem } from './ledger.ts';

export interface ChannelHost {
  isBusy(): boolean;
  injectInbound(text: string): void;
}

export interface ChannelStatus {
  active: boolean;
  ownerUserId?: string;
  detail: string;
}

export interface ChannelOptions {
  baseUrl: string;
  botToken: string;
  stateDir: string;
  host: ChannelHost;
  log?: (message: string) => void;
  onStatus?: (status: ChannelStatus) => void;
  pollIntervalMs?: number;
  retryDelayMs?: number;
  maxQueue?: number;
  reminderTickMs?: number;
  now?: () => number;
}

const ACK_TEXT = '收到，处理中，请稍等一会...';
const UNSUPPORTED_TEXT = '暂不支持该消息类型';
const EMPTY_POLL_BASE_MS = 50;
const MAX_EMPTY_POLL_BACKOFF_MS = 2000;
const DEFAULT_RETRY_BASE_MS = 1000;
const DEFAULT_RETRY_MAX_MS = 30_000;
const TYPING_REFRESH_MS = 5000;
const TYPING_TICKET_TTL_MS = 30 * 60 * 1000;
const SESSION_PAUSE_MS = 60 * 60 * 1000;

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) && (error instanceof Error || error === undefined);
}

interface PendingOutbound {
  item: LedgerItem;
  chunks: string[];
  index: number;
  attempt: number;
  retryAt: number;
}

export class WechatChannel {
  private readonly options: ChannelOptions;
  private readonly stopController = new AbortController();
  private loopPromise?: Promise<void>;
  private pumpPromise?: Promise<void>;
  private pumpTimer?: ReturnType<typeof setTimeout>;
  private reminderTimer?: ReturnType<typeof setTimeout>;
  private reminderBusy = false;
  private reminderTask?: Promise<void>;
  private typingActive = false;
  private typingTask?: Promise<void>;
  private typingTimer?: ReturnType<typeof setTimeout>;
  private typingTickets = new Map<string, { ticket: string; fetchedAt: number }>();
  private config: BotConfig = {};
  private store?: BotStateStore;
  private ledger?: InboundLedger;
  private current?: LedgerItem;
  private pendingOutbound?: PendingOutbound;
  private currentTypingTicket?: string;
  private pumping = false;
  private active = false;
  private detail = '未启动';
  private lockReleased = false;
  private fatalHandling = false;

  constructor(options: ChannelOptions) {
    this.options = options;
  }

  private log(message: string): void {
    this.options.log?.(message);
  }

  private emitStatus(): void {
    this.options.onStatus?.(this.status());
  }

  status(): ChannelStatus {
    return {
      active: this.active,
      ownerUserId: this.config.owner_user_id,
      detail: this.detail,
    };
  }

  async start(): Promise<void> {
    const { stateDir } = this.options;
    acquireLock(stateDir);
    try {
      this.config = loadConfig(stateDir);
      this.store = new BotStateStore(stateDir, {
        onError: (error) => this.log(`持久化 state 失败：${errorMessage(error)}`),
      });
      this.ledger = new InboundLedger(this.store, {
        ...(this.options.retryDelayMs !== undefined ? { retryDelayMs: this.options.retryDelayMs } : {}),
        ...(this.options.maxQueue !== undefined ? { maxQueue: this.options.maxQueue } : {}),
      });
    } catch (error) {
      this.releaseLockOnce();
      throw error;
    }
    this.active = true;
    this.detail = '已连接，等待新消息';
    this.emitStatus();
    this.log(`微信通道已启动（${this.options.baseUrl}）`);
    this.startReminderTimer();
    this.loopPromise = this.pollLoop().catch((error) => this.handleFatal(error));
  }

  async stop(): Promise<void> {
    this.stopController.abort();
    this.clearTimers();
    this.current = undefined;
    this.pendingOutbound = undefined;
    this.ledger?.clear();
    await Promise.allSettled([this.loopPromise, this.pumpPromise, this.reminderTask, this.typingTask]);
    try {
      await this.store?.close();
    } catch (error) {
      this.log(`停止时持久化 state 失败：${errorMessage(error)}`);
    }
    if (this.active) {
      this.active = false;
      this.detail = '已停止';
      this.emitStatus();
      this.log('微信通道已停止');
    }
    this.releaseLockOnce();
  }

  private releaseLockOnce(): void {
    if (this.lockReleased) return;
    this.lockReleased = true;
    releaseLock(this.options.stateDir);
  }

  private clearTypingTimer(): void {
    this.typingActive = false;
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = undefined;
    }
  }

  private clearTimers(): void {
    this.clearTypingTimer();
    if (this.pumpTimer) {
      clearTimeout(this.pumpTimer);
      this.pumpTimer = undefined;
    }
    if (this.reminderTimer) {
      clearTimeout(this.reminderTimer);
      this.reminderTimer = undefined;
    }
  }

  private nowMs(): number {
    return this.options.now?.() ?? Date.now();
  }

  private startReminderTimer(): void {
    this.runReminderCheck();
  }

  private runReminderCheck(): void {
    if (this.reminderBusy || this.stopController.signal.aborted) return;
    this.reminderBusy = true;
    const task = this.maybeSendReminder()
      .catch((error) => this.log(`到期提醒检查失败：${errorMessage(error)}`))
      .finally(() => {
        if (this.reminderTask === task) {
          this.reminderBusy = false;
          this.reminderTask = undefined;
        }
        this.scheduleReminderTick();
      });
    this.reminderTask = task;
  }

  private scheduleReminderTick(): void {
    if (this.stopController.signal.aborted || this.reminderTimer) return;
    let delay = this.options.reminderTickMs ?? 60_000;
    const owner = this.config.owner_user_id;
    const record = owner ? this.store?.getContextToken(owner) : undefined;
    if (record) {
      const due = nextReminderAt(Date.parse(record.updated_at));
      const untilDue = due - this.nowMs();
      if (untilDue > 0 && untilDue < delay) delay = Math.max(1, untilDue);
    }
    this.reminderTimer = setTimeout(() => {
      this.reminderTimer = undefined;
      this.runReminderCheck();
    }, delay);
    this.reminderTimer.unref?.();
  }

  private async maybeSendReminder(): Promise<void> {
    if (this.stopController.signal.aborted || !this.store) return;
    if (this.current || this.pendingOutbound || this.pumping || this.options.host.isBusy()) return;
    if (this.ledger && this.ledger.queueLength > 0) return;
    const owner = this.config.owner_user_id;
    if (!owner) return;
    const record = this.store.getContextToken(owner);
    if (!record) return;
    const reminder = this.store.reminder;
    if (reminder?.awaiting_refresh) return;
    const now = this.nowMs();
    if (!shouldSendReminder(record.updated_at, now, reminder?.reminded_for)) return;
    const updatedAt = record.updated_at;
    try {
      const remaining = Date.parse(updatedAt) + SESSION_WINDOW_MS - now;
      const text = reminderText(remaining);
      await sendMessage(
        this.options.baseUrl,
        this.options.botToken,
        { toUserId: owner, text, contextToken: record.context_token },
        { signal: this.stopController.signal },
      );
      if (this.stopController.signal.aborted) return;
      if (this.current || this.pendingOutbound || this.pumping || (this.ledger?.queueLength ?? 0) > 0 || this.options.host.isBusy()) {
        this.log(`到期提醒已发送但期间有新 Inbound/任务，忽略标记：to=${owner}`);
        return;
      }
      const latest = this.store.getContextToken(owner);
      if (!latest || latest.updated_at !== updatedAt || this.store.reminder?.awaiting_refresh) {
        this.log(`到期提醒已发送但 Context Token 已变化，忽略标记：to=${owner}`);
        return;
      }
      this.log(`发出到期提醒：to=${owner}，剩余=${formatRemaining(remaining)}，长度=${text.length}`);
      this.store.markReminderSent(updatedAt);
      await this.flushStore();
    } catch (error) {
      if (this.stopController.signal.aborted) return;
      this.log(`发送到期提醒失败：to=${owner}，${errorMessage(error)}`);
    }
  }

  private async handleFatal(error: unknown): Promise<void> {
    if (this.fatalHandling) return;
    this.fatalHandling = true;
    const detail = `错误：${errorMessage(error)}`;
    this.active = false;
    this.detail = detail;
    this.clearTimers();
    this.ledger?.clear();
    this.current = undefined;
    this.pendingOutbound = undefined;
    this.currentTypingTicket = undefined;
    this.log(`微信通道异常：${errorMessage(error)}`);
    this.stopController.abort();
    await Promise.allSettled([this.reminderTask, this.typingTask]);
    try {
      await this.store?.close();
    } catch (flushError) {
      this.log(`关闭通道时持久化 state 失败：${errorMessage(flushError)}`);
    }
    this.releaseLockOnce();
    this.emitStatus();
  }

  private async flushStore(): Promise<void> {
    try {
      await this.store?.flush();
    } catch (error) {
      this.log(`持久化 state 失败：${errorMessage(error)}`);
    }
  }

  private async outbound(item: LedgerItem, text: string): Promise<void> {
    const message = item.message;
    if (!message.contextToken) return;
    await sendMessage(
      this.options.baseUrl,
      this.options.botToken,
      { toUserId: message.fromUserId, text, contextToken: message.contextToken },
      { signal: this.stopController.signal },
    );
    this.log(`发出 Outbound：to=${message.fromUserId}，长度=${text.length}`);
  }

  private async pollLoop(): Promise<void> {
    const { baseUrl, botToken } = this.options;
    const pollIntervalMs = this.options.pollIntervalMs ?? EMPTY_POLL_BASE_MS;
    const ledger = this.ledger!;
    let retryAttempt = 0;
    let emptyStreak = 0;

    while (!this.stopController.signal.aborted) {
      if (ledger.queueLength > 0 && !ledger.hasCapacity) {
        await sleep(pollIntervalMs, this.stopController.signal);
        continue;
      }
      let updates;
      try {
        updates = await getUpdates(baseUrl, botToken, ledger.lastPolledCursor, this.stopController.signal);
        retryAttempt = 0;
      } catch (error) {
        if (this.stopController.signal.aborted) break;
        if (error instanceof IlinkApiError) {
          if (error.errcode === -14) {
            this.log('iLink 账号会话暂停（errcode -14），1 小时后重试');
            this.detail = '已暂停：等待会话恢复';
            this.emitStatus();
            await sleep(SESSION_PAUSE_MS, this.stopController.signal);
            continue;
          }
          throw new Error(`${errorMessage(error)}；请打开 /wechat 按 L 重新登录`);
        }
        const delay = Math.min(DEFAULT_RETRY_MAX_MS, DEFAULT_RETRY_BASE_MS * 2 ** retryAttempt);
        retryAttempt = Math.min(retryAttempt + 1, 30);
        this.log(`接收消息失败：${errorMessage(error)}，${delay}ms 后重试`);
        await sleep(delay, this.stopController.signal);
        continue;
      }
      if (this.stopController.signal.aborted) break;

      if (updates.msgs.length > 0) {
        if (!ledger.accept(updates.msgs, updates.cursor, new Date())) {
          await sleep(pollIntervalMs, this.stopController.signal);
          continue;
        }
        emptyStreak = 0;
        this.detail = '已连接，处理新消息';
        this.emitStatus();
        this.schedulePump();
      } else {
        ledger.accept([], updates.cursor);
        if (!this.current && !this.pendingOutbound && !this.pumping) ledger.advanceIdleCursor();
        void this.flushAfterIdle();
        emptyStreak = Math.min(emptyStreak + 1, 10);
        const backoff = Math.min(MAX_EMPTY_POLL_BACKOFF_MS, pollIntervalMs * 2 ** emptyStreak);
        await sleep(backoff, this.stopController.signal);
      }
    }
  }

  private flushAfterIdle(): void {
    if (!this.store) return;
    void this.store.flush().catch((error) => this.log(`持久化 state 失败：${errorMessage(error)}`));
  }

  private schedulePump(delayMs = 0): void {
    if (this.stopController.signal.aborted) return;
    if (this.pumpTimer) return;
    if (delayMs > 0) {
      this.pumpTimer = setTimeout(() => {
        this.pumpTimer = undefined;
        void this.pump();
      }, delayMs);
      this.pumpTimer.unref?.();
      return;
    }
    void this.pump();
  }

  private pump(): Promise<void> {
    if (this.pumping) return this.pumpPromise ?? Promise.resolve();
    if (this.stopController.signal.aborted || !this.ledger || !this.store) return Promise.resolve();
    if (this.current || this.options.host.isBusy()) return Promise.resolve();
    this.pumping = true;
    const run = (async () => {
      try {
        const ledger = this.ledger!;
        const store = this.store!;

        if (this.pendingOutbound) {
          const pending = this.pendingOutbound;
          const wait = pending.retryAt - Date.now();
          if (wait > 0) {
            this.schedulePump(wait);
            return;
          }
          try {
            while (pending.index < pending.chunks.length) {
              const chunk = pending.chunks[pending.index];
              await this.outbound(pending.item, chunk);
              pending.index += 1;
            }
          } catch (error) {
            if (this.stopController.signal.aborted) return;
            this.log(
              `发送 Outbound 失败：to=${pending.item.message.fromUserId}，chunk=${pending.index + 1}/${pending.chunks.length}，${errorMessage(error)}`,
            );
            if (error instanceof IlinkApiError) {
              await this.handleFatal(new Error(`发送 Outbound 被拒绝：${errorMessage(error)}；请打开 /wechat 按 L 重新登录`));
              return;
            }
            pending.attempt += 1;
            const baseDelay = this.options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS;
            const delay = Math.min(DEFAULT_RETRY_MAX_MS, baseDelay * 2 ** Math.min(pending.attempt - 1, 5));
            pending.retryAt = Date.now() + delay;
            this.detail = '已连接，等待重试发送';
            this.emitStatus();
            this.schedulePump(delay);
            return;
          }
          const item = pending.item;
          this.pendingOutbound = undefined;
          ledger.complete(item);
          await this.flushStore();
          this.detail = '已连接，等待新消息';
          this.emitStatus();
        }

        while (!this.stopController.signal.aborted && !this.options.host.isBusy()) {
          const retryIn = ledger.hasPendingRetry();
          if (retryIn !== undefined) {
            this.schedulePump(Math.max(1, retryIn));
            break;
          }
          const item = ledger.nextItem();
          if (!item) break;
          const message = item.message;
          if (ledger.isDuplicate(item)) {
            this.log(`忽略重复的 Inbound：from=${message.fromUserId}`);
            ledger.complete(item, { remember: false });
            continue;
          }
          if (message.messageType !== MESSAGE_TYPE_USER) {
            this.log(`忽略非 Inbound 消息：type=${message.messageType}，from=${message.fromUserId}`);
            ledger.complete(item, { remember: false });
            continue;
          }
          if (!message.contextToken) {
            this.log(`忽略缺少 Context Token 的 Inbound：from=${message.fromUserId}`);
            ledger.complete(item, { remember: false });
            continue;
          }
          if (!this.config.owner_user_id) {
            try {
              const nextConfig = { ...this.config, owner_user_id: message.fromUserId };
              saveConfig(this.options.stateDir, nextConfig);
              this.config = nextConfig;
              this.log(`认领 Owner：${message.fromUserId}`);
              this.emitStatus();
            } catch (error) {
              this.log(`保存 Owner 失败：from=${message.fromUserId}，${errorMessage(error)}`);
              ledger.fail(item);
              break;
            }
          } else if (message.fromUserId !== this.config.owner_user_id) {
            this.log(`忽略非 Owner 的 Inbound：from=${message.fromUserId}`);
            ledger.complete(item, { remember: false });
            continue;
          }
          if (store.reminder?.awaiting_refresh) {
            store.recordContextToken(message.fromUserId, message.contextToken, item.receivedAt);
            store.clearReminder();
            ledger.complete(item);
            await this.flushStore();
            this.log(`收到续期 Inbound：from=${message.fromUserId}，已消费且不转发 Pi`);
            this.detail = '已连接，等待新消息';
            this.emitStatus();
            try {
              await this.outbound(item, REFRESH_CONFIRM_TEXT);
              this.log(`发出续期确认：to=${message.fromUserId}，长度=${REFRESH_CONFIRM_TEXT.length}`);
            } catch (error) {
              if (this.stopController.signal.aborted) return;
              this.log(`发送续期确认失败：to=${message.fromUserId}，${errorMessage(error)}`);
              if (error instanceof IlinkApiError) {
                await this.handleFatal(
                  new Error(`发送续期确认被拒绝：${errorMessage(error)}；请打开 /wechat 按 L 重新登录`),
                );
                return;
              }
              const retryDelay = this.options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS;
              this.pendingOutbound = {
                item,
                chunks: [REFRESH_CONFIRM_TEXT],
                index: 0,
                attempt: 1,
                retryAt: Date.now() + retryDelay,
              };
              this.schedulePump(retryDelay);
              break;
            }
            continue;
          }
          store.recordContextToken(message.fromUserId, message.contextToken, item.receivedAt);
          await this.flushStore();
          const textItem = message.items.find((i) => i.type === ITEM_TYPE_TEXT && typeof i.text === 'string');
          this.log(`收到 Inbound：from=${message.fromUserId}，类型=${textItem ? 'text' : 'other'}`);
          this.current = item;
          if (!textItem) {
            try {
              await this.outbound(item, UNSUPPORTED_TEXT);
              this.current = undefined;
              ledger.complete(item);
            } catch (error) {
              this.current = undefined;
              this.handleRetryableFailure(item, error);
              break;
            }
            continue;
          }
          await this.startTurn(item, textItem.text ?? '');
          break;
        }
      } catch (error) {
        this.log(`处理 Inbound 失败：${errorMessage(error)}`);
      } finally {
        this.pumping = false;
      }
      if (!this.current && !this.stopController.signal.aborted) {
        if (this.pendingOutbound) {
          this.schedulePump(Math.max(1, this.pendingOutbound.retryAt - Date.now()));
        } else if (this.ledger?.queueLength) {
          this.schedulePump();
        }
      }
    })();
    this.pumpPromise = run;
    void run.finally(() => {
      if (this.pumpPromise === run) this.pumpPromise = undefined;
    });
    return run;
  }

  private handleRetryableFailure(item: LedgerItem, error: unknown): void {
    if (this.stopController.signal.aborted) return;
    this.log(`发送 Outbound 失败：to=${item.message.fromUserId}，${errorMessage(error)}`);
    const delay = this.ledger!.fail(item);
    this.detail = '已连接，等待重试发送';
    this.emitStatus();
    this.schedulePump(delay);
  }

  private async getTypingTicket(userId: string, contextToken: string): Promise<string | undefined> {
    const cached = this.typingTickets.get(userId);
    if (cached && Date.now() - cached.fetchedAt < TYPING_TICKET_TTL_MS) return cached.ticket;
    try {
      const result = await getConfig(
        this.options.baseUrl,
        this.options.botToken,
        { ilinkUserId: userId, contextToken },
        { signal: this.stopController.signal },
      );
      if (result.typingTicket) {
        this.typingTickets.set(userId, { ticket: result.typingTicket, fetchedAt: Date.now() });
        return result.typingTicket;
      }
    } catch (error) {
      if (!this.stopController.signal.aborted) {
        this.log(`获取 typing ticket 失败：user=${userId}，${errorMessage(error)}`);
      }
    }
    return undefined;
  }

  private async sendTypingStatus(status: typeof TYPING_STATUS_START | typeof TYPING_STATUS_STOP): Promise<void> {
    const item = this.current;
    const message = item?.message;
    const ticket = this.currentTypingTicket;
    if (!message?.contextToken || !ticket) return;
    try {
      await sendTyping(
        this.options.baseUrl,
        this.options.botToken,
        { ilinkUserId: message.fromUserId, typingTicket: ticket, status },
        { signal: this.stopController.signal },
      );
    } catch (error) {
      if (!this.stopController.signal.aborted) {
        this.log(`发送 typing 失败：user=${message.fromUserId}，status=${status}，${errorMessage(error)}`);
      }
      this.typingTickets.delete(message.fromUserId);
      this.currentTypingTicket = undefined;
    }
  }

  private startTypingRefresh(): void {
    this.clearTypingTimer();
    this.typingActive = true;
    const run = async () => {
      if (this.stopController.signal.aborted || !this.current) return;
      const message = this.current.message;
      if (!this.currentTypingTicket && message.contextToken) {
        this.currentTypingTicket = await this.getTypingTicket(message.fromUserId, message.contextToken);
      }
      if (this.stopController.signal.aborted || !this.current) return;
      await this.sendTypingStatus(TYPING_STATUS_START);
      if (!this.typingActive || this.stopController.signal.aborted || !this.current) return;
      this.typingTimer = setTimeout(() => {
        const task = run();
        this.typingTask = task;
      }, TYPING_REFRESH_MS);
      this.typingTimer.unref?.();
    };
    const task = run();
    this.typingTask = task;
  }

  private async startTurn(item: LedgerItem, text: string): Promise<void> {
    const message = item.message;
    this.startTypingRefresh();
    try {
      await this.outbound(item, ACK_TEXT);
    } catch (error) {
      if (this.stopController.signal.aborted) return;
      this.log(`发送 Ack 失败：to=${message.fromUserId}，${errorMessage(error)}`);
    }
    while (this.options.host.isBusy() && !this.stopController.signal.aborted) {
      await sleep(25, this.stopController.signal);
    }
    if (this.stopController.signal.aborted) return;
    this.detail = '等待 Pi 处理消息';
    this.emitStatus();
    try {
      this.options.host.injectInbound(text);
    } catch (error) {
      this.log(`注入 Pi 会话失败：from=${message.fromUserId}，${errorMessage(error)}`);
      this.clearTypingTimer();
      await this.typingTask?.catch(() => {});
      await this.sendTypingStatus(TYPING_STATUS_STOP);
      this.currentTypingTicket = undefined;
      try {
        await this.outbound(item, `处理失败：${errorMessage(error)}`);
        this.current = undefined;
        this.ledger!.complete(item);
        await this.flushStore();
      } catch (sendError) {
        this.current = undefined;
        this.handleRetryableFailure(item, sendError);
      }
    }
  }

  /** Send a Push using the channel's live in-memory state (control interface / external programs). */
  async sendPush(text: string): Promise<{ ownerUserId: string; chunks: number }> {
    if (!this.active || this.stopController.signal.aborted || !this.store) {
      throw new PushError('微信通道未连接');
    }
    const result = await pushText({
      stateDir: this.options.stateDir,
      text,
      credentials: { baseUrl: this.options.baseUrl, botToken: this.options.botToken, savedAt: '' },
      config: this.config,
      state: this.store.snapshot(),
      log: (message) => this.log(message),
      signal: this.stopController.signal,
    });
    return { ownerUserId: result.ownerUserId, chunks: result.chunks };
  }

  /** Called by the host when the agent run triggered by a WeChat Inbound settles. */
  async onAgentSettled(finalText: string | undefined): Promise<void> {
    const item = this.current;
    if (!item) {
      this.schedulePump();
      return;
    }
    this.clearTypingTimer();
    await this.typingTask?.catch(() => {});
    await this.sendTypingStatus(TYPING_STATUS_STOP);
    this.currentTypingTicket = undefined;
    const hasText = Boolean(finalText?.trim());
    if (!hasText) this.log(`Pi 没有生成文本输出：from=${item.message.fromUserId}`);
    const chunks = hasText ? chunkText(finalText!) : ['处理失败：没有生成文本回复'];
    let index = 0;
    try {
      while (index < chunks.length) {
        await this.outbound(item, chunks[index]);
        index += 1;
      }
    } catch (error) {
      this.current = undefined;
      if (this.stopController.signal.aborted) return;
      if (error instanceof IlinkApiError) {
        await this.handleFatal(new Error(`发送 Outbound 被拒绝：${errorMessage(error)}；请打开 /wechat 按 L 重新登录`));
        return;
      }
      this.log(
        `发送 Outbound 失败：to=${item.message.fromUserId}，chunk=${index + 1}/${chunks.length}，${errorMessage(error)}`,
      );
      const retryDelay = this.options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS;
      this.pendingOutbound = { item, chunks, index, attempt: 1, retryAt: Date.now() + retryDelay };
      this.detail = '已连接，等待重试发送';
      this.emitStatus();
      this.schedulePump(retryDelay);
      return;
    }
    this.current = undefined;
    this.ledger!.complete(item);
    await this.flushStore();
    this.detail = '已连接，等待新消息';
    this.emitStatus();
    this.schedulePump();
  }

  /** Called when the host becomes idle after a non-WeChat (local terminal) turn. */
  onHostIdle(): void {
    this.schedulePump();
  }

  onAgentStart(): void {
    if (!this.active) return;
    this.detail = 'Pi 处理中';
    this.emitStatus();
  }
}
