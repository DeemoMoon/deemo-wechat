import { createServer } from 'node:http';

export interface FakeIlinkFailure {
  status: number;
  body: unknown;
}

export interface FakeIlinkUpdate {
  msgs?: unknown[];
  cursor?: string;
}

export interface FakeIlinkOptions {
  qrcode?: string;
  qrContent?: string;
  statuses?: Array<Record<string, unknown>>;
  updates?: FakeIlinkUpdate[];
  failures?: Record<string, FakeIlinkFailure | FakeIlinkFailure[]>;
  longPollDelayMs?: number;
  failSendMessageAt?: number[];
  getConfigDelayMs?: number;
}

export interface FakeIlinkRequest {
  method: string;
  status?: number;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

export interface FakeIlink {
  baseUrl: string;
  requests: FakeIlinkRequest[];
  pushUpdate(update: FakeIlinkUpdate): void;
  close(): Promise<void>;
}

export async function startFakeIlink(options: FakeIlinkOptions): Promise<FakeIlink> {
  const requests: FakeIlinkRequest[] = [];
  let statusIndex = 0;
  let sendMessageCount = 0;
  const qrcode = options.qrcode ?? 'qr-1';
  const batches: Array<{ msgs: unknown[]; cursor: string }> = [];
  const pendingTimers = new Set<NodeJS.Timeout>();

  const appendUpdate = (update: FakeIlinkUpdate) => {
    const cursor = update.cursor ?? `cur-${batches.length + 1}`;
    batches.push({ msgs: update.msgs ?? [], cursor });
  };
  for (const update of options.updates ?? []) appendUpdate(update);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: any = undefined;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const requestRecord: FakeIlinkRequest = { method: req.method ?? 'GET', path: url.pathname + url.search, headers: req.headers, body };
      requests.push(requestRecord);
      res.on('finish', () => { requestRecord.status = res.statusCode; });
      res.setHeader('content-type', 'application/json');

      const failureConfig = options.failures?.[url.pathname];
      const failure = Array.isArray(failureConfig) ? failureConfig.shift() : failureConfig;
      if (failure) {
        res.statusCode = failure.status;
        res.end(JSON.stringify(failure.body));
        return;
      }
      if (url.pathname === '/ilink/bot/get_bot_qrcode') {
        res.end(JSON.stringify({ qrcode, qrcode_img_content: options.qrContent ?? 'https://example.test/qr.png' }));
        return;
      }
      if (url.pathname === '/ilink/bot/get_qrcode_status') {
        const status = options.statuses?.[Math.min(statusIndex, options.statuses.length - 1)] ?? { status: 'waiting' };
        statusIndex += 1;
        res.end(JSON.stringify(status));
        return;
      }
      if (url.pathname === '/ilink/bot/getupdates') {
        const reqCursor = typeof body?.get_updates_buf === 'string' ? body.get_updates_buf : '';
        let nextIndex: number;
        if (reqCursor === '') {
          nextIndex = 0;
        } else {
          const matched = batches.findIndex((batch) => batch.cursor === reqCursor);
          nextIndex = matched >= 0 ? matched + 1 : batches.length;
        }
        const batch = batches[nextIndex];
        const responseCursor = batch ? batch.cursor : reqCursor;
        const respond = () => {
          if (res.writableEnded || res.destroyed) return;
          res.end(
            JSON.stringify({
              ret: 0,
              msgs: batch?.msgs ?? [],
              get_updates_buf: responseCursor,
              longpolling_timeout_ms: 35000,
            }),
          );
        };
        const delay = options.longPollDelayMs ?? 0;
        if (delay > 0) {
          const timer = setTimeout(() => {
            pendingTimers.delete(timer);
            respond();
          }, delay);
          pendingTimers.add(timer);
        } else {
          respond();
        }
        return;
      }
      if (url.pathname === '/ilink/bot/sendmessage') {
        sendMessageCount += 1;
        if (options.failSendMessageAt?.includes(sendMessageCount)) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'send failed' }));
          return;
        }
        res.end(JSON.stringify({ ret: 0 }));
        return;
      }
      if (url.pathname === '/ilink/bot/sendtyping') {
        res.end(JSON.stringify({ ret: 0 }));
        return;
      }
      if (url.pathname === '/ilink/bot/getconfig') {
        const respond = () => {
          if (!res.writableEnded && !res.destroyed) res.end(JSON.stringify({ ret: 0, typing_ticket: 'ticket-1' }));
        };
        if (options.getConfigDelayMs) {
          const timer = setTimeout(() => {
            pendingTimers.delete(timer);
            respond();
          }, options.getConfigDelayMs);
          pendingTimers.add(timer);
        } else respond();
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ret: -1, error: 'not found' }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake server has no port');

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    pushUpdate: appendUpdate,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const timer of pendingTimers) clearTimeout(timer);
        pendingTimers.clear();
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  };
}
