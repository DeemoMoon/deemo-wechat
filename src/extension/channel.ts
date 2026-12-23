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
  type UpdatesResult,
} from '../ilink/client.ts';
import { chunkText } from '../bridge/chunk.ts';
import { messageFingerprint, rememberFingerprint } from '../bridge/dedup.ts';
import { loadConfig, saveConfig, type BotConfig } from '../state/config-store.ts';
import { acquireLock, releaseLock } from '../state/lock.ts';
import { loadState, saveState, withContextToken, type BotState } from '../state/state-store.ts';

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
  retryBaseMs?: number;
  retryMaxMs?: number;
}

interface QueuedInbound {
  message: InboundMessage;
  fingerprint: string;
  cursorCheckpoint?: string;
}

const ACK_TEXT = '收到，处理中…';
const UNSUPPORTED_TEXT = '暂不支持该消息类型';
const DEFAULT_POLL_INTERVAL_MS = 20;
const DEFAULT_RETRY_BASE_MS = 1000;
const DEFAULT_RETRY_MAX_MS = 30_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class WechatChannel {
  private readonly options: ChannelOptions;
  private readonly stopController = new AbortController();
  private loopPromise?: Promise<void>;
  private config: BotConfig = {};
  private processedFingerprints: string[] = [];
  private contextTokens: BotState['context_tokens'];
  private safeCursor = '';
  private polledCursor = '';
  private queue: QueuedInbound[] = [];
  private current?: QueuedInbound;
  private typingTicket?: string;
  private pumping = false;
  private active = false;
  private detail = '未启动';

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
    const { baseUrl, botToken, stateDir, host } = this.options;
    const stateDirPath = stateDir;
    acquireLock(stateDirPath);
    try {
      this.config = loadConfig(stateDirPath);
      const stored = loadState(stateDirPath);
      this.processedFingerprints = stored.processed_fingerprints;
      this.contextTokens = stored.context_tokens;
      this.safeCursor = stored.cursor;
      this.polledCursor = stored.cursor;
      this.active = true;
      this.detail = '已连接，等待 Inbound';
      this.emitStatus();
      this.log(`微信通道已启动（${baseUrl}）`);
      this.loopPromise = this.pollLoop().catch((error) => {
        this.detail = `错误：${errorMessage(error)}`;
        this.log(`微信通道异常：${errorMessage(error)}`);
        this.emitStatus();
        void host;
      });
    } catch (error) {
      releaseLock(stateDirPath);
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.stopController.abort();
    await this.loopPromise;
    this.active = false;
    this.detail = '已停止';
    this.emitStatus();
    releaseLock(this.options.stateDir);
  }

  private persistState(): void {
    saveState(this.options.stateDir, {
      cursor: this.safeCursor,
      processed_fingerprints: this.processedFingerprints,
      ...(this.contextTokens ? { context_tokens: this.contextTokens } : {}),
    });
  }

  private recordContextToken(ownerUserId: string, contextToken: string, at: Date): void {
    const updated = withContextToken(
      {
        cursor: this.safeCursor,
        processed_fingerprints: this.processedFingerprints,
        ...(this.contextTokens ? { context_tokens: this.contextTokens } : {}),
      },
      ownerUserId,
      contextToken,
      at,
    );
    this.contextTokens = updated.context_tokens;
    this.persistState();
  }

  private async outbound(message: InboundMessage, text: string): Promise<void> {
    if (!message.contextToken) return;
    await sendMessage(this.options.baseUrl, this.options.botToken, {
      toUserId: message.fromUserId,
      text,
      contextToken: message.contextToken,
    });
    this.log(`发出 Outbound：to=${message.fromUserId}，长度=${text.length}`);
  }

  private finishItem(item: QueuedInbound, processed: boolean): void {
    if (!processed) return;
    this.processedFingerprints = rememberFingerprint(this.processedFingerprints, item.fingerprint);
    if (item.cursorCheckpoint !== undefined) this.safeCursor = item.cursorCheckpoint;
    if (this.queue.length === 0 && !this.current) this.safeCursor = this.polledCursor;
    this.persistState();
  }

  private async pollLoop(): Promise<void> {
    const { baseUrl, botToken, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS } = this.options;
    let retryBaseMs = this.options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    const retryMaxMs = this.options.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
    let retryAttempt = 0;

    while (!this.stopController.signal.aborted) {
      let updates: UpdatesResult;
      try {
        updates = await getUpdates(baseUrl, botToken, this.polledCursor, this.stopController.signal);
        retryAttempt = 0;
      } catch (error) {
        if (this.stopController.signal.aborted) break;
        if (error instanceof IlinkApiError) {
          const message = `iLink 拒绝请求：${errorMessage(error)}；请重新运行 /wechat-login`;
          this.detail = message;
          this.log(message);
          this.emitStatus();
          throw new Error(message);
        }
        const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** retryAttempt);
        retryAttempt = Math.min(retryAttempt + 1, 30);
        this.log(`接收消息失败：${errorMessage(error)}，${delay}ms 后重试`);
        await sleep(delay, this.stopController.signal);
        continue;
      }
      if (this.stopController.signal.aborted) break;

      const newCursor = updates.cursor;
      this.polledCursor = newCursor;
      if (updates.msgs.length > 0) {
        const receivedAt = new Date();
        const lastIndex = updates.msgs.length - 1;
        updates.msgs.forEach((message, index) => {
          if (message.messageType === MESSAGE_TYPE_USER && message.contextToken) {
            this.recordContextToken(message.fromUserId, message.contextToken, receivedAt);
          }
          this.queue.push({
            message,
            fingerprint: messageFingerprint(message),
            cursorCheckpoint: index === lastIndex ? newCursor : undefined,
          });
        });
        void this.pump();
      } else {
        if (!this.current && this.queue.length === 0 && !this.options.host.isBusy() && newCursor !== this.safeCursor) {
          this.safeCursor = newCursor;
          this.persistState();
        }
        await sleep(pollIntervalMs, this.stopController.signal);
      }
    }
  }

  private async sendTypingStatus(status: typeof TYPING_STATUS_START | typeof TYPING_STATUS_STOP): Promise<void> {
    const message = this.current?.message;
    if (!message?.contextToken || !this.typingTicket) return;
    try {
      await sendTyping(this.options.baseUrl, this.options.botToken, {
        ilinkUserId: message.fromUserId,
        typingTicket: this.typingTicket,
        status,
      });
    } catch (error) {
      this.log(`发送 typing 失败：${errorMessage(error)}`);
    }
  }

  private async startTurn(item: QueuedInbound, text: string): Promise<void> {
    const message = item.message;
    this.current = item;
    this.typingTicket = undefined;
    try {
      const ticket = await getConfig(this.options.baseUrl, this.options.botToken, {
        ilinkUserId: message.fromUserId,
        contextToken: message.contextToken,
      });
      this.typingTicket = ticket.typingTicket;
    } catch (error) {
      this.log(`获取 typing ticket 失败：${errorMessage(error)}`);
    }
    await this.sendTypingStatus(TYPING_STATUS_START);
    try {
      await this.outbound(message, ACK_TEXT);
    } catch (error) {
      this.log(`发送 Ack 失败：${errorMessage(error)}`);
    }
    this.detail = '等待 Pi 处理 Inbound';
    this.emitStatus();
    try {
      this.options.host.injectInbound(text);
    } catch (error) {
      this.log(`注入 Pi 会话失败：${errorMessage(error)}`);
      await this.outbound(message, `处理失败：${errorMessage(error)}`).catch(() => {});
      this.current = undefined;
      this.finishItem(item, true);
    }
  }

  /** Called by the host after its agent finished a turn; `finalText` is the final assistant text. */
  async onAgentSettled(finalText: string | undefined): Promise<void> {
    const item = this.current;
    if (!item) {
      this.pump();
      return;
    }
    const message = item.message;
    await this.sendTypingStatus(TYPING_STATUS_STOP);
    let processed = true;
    try {
      if (!finalText?.trim()) {
        this.log('Pi 没有生成文本输出');
        await this.outbound(message, '处理失败：没有生成文本回复');
      } else {
        for (const chunk of chunkText(finalText)) {
          await this.outbound(message, chunk);
        }
      }
    } catch (error) {
      processed = false;
      this.log(`发送 Outbound 失败：${errorMessage(error)}`);
    }
    this.current = undefined;
    this.typingTicket = undefined;
    this.finishItem(item, processed);
    this.detail = '已连接，等待 Inbound';
    this.emitStatus();
    this.pump();
  }

  /** Called when the host sees a new agent run start (e.g. a local terminal prompt). */
  onAgentStart(): void {
    this.detail = 'Pi 处理中';
    this.emitStatus();
  }

  private pump(): void {
    if (this.pumping || this.current || this.queue.length === 0 || this.options.host.isBusy()) return;
    this.pumping = true;
    void (async () => {
      try {
        while (!this.current && this.queue.length > 0 && !this.options.host.isBusy() && !this.stopController.signal.aborted) {
          const item = this.queue.shift()!;
          const message = item.message;
          if (this.processedFingerprints.includes(item.fingerprint)) {
            this.log(`忽略重复的 Inbound：${message.fromUserId}`);
            this.finishItem(item, true);
            continue;
          }
          if (message.messageType !== MESSAGE_TYPE_USER) {
            this.log(`忽略非 Inbound 消息（type=${message.messageType}）`);
            this.finishItem(item, true);
            continue;
          }
          if (!message.contextToken) {
            this.log('忽略缺少 Context Token 的 Inbound');
            this.finishItem(item, true);
            continue;
          }
          if (!this.config.owner_user_id) {
            this.config.owner_user_id = message.fromUserId;
            saveConfig(this.options.stateDir, this.config);
            this.log(`认领 Owner：${message.fromUserId}`);
            this.emitStatus();
          } else if (message.fromUserId !== this.config.owner_user_id) {
            this.log(`忽略非 Owner 的 Inbound：${message.fromUserId}`);
            this.finishItem(item, true);
            continue;
          }
          const textItem = message.items.find((i) => i.type === ITEM_TYPE_TEXT && typeof i.text === 'string');
          this.log(`收到 Inbound：from=${message.fromUserId}，类型=${textItem ? 'text' : 'other'}`);
          if (!textItem) {
            try {
              await this.outbound(message, UNSUPPORTED_TEXT);
              this.finishItem(item, true);
            } catch (error) {
              this.log(`发送 Outbound 失败：${errorMessage(error)}`);
              this.finishItem(item, false);
            }
            continue;
          }
          await this.startTurn(item, textItem.text ?? '');
        }
      } finally {
        this.pumping = false;
      }
    })();
  }
}
