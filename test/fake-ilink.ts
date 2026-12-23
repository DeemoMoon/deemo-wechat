import { createServer } from 'node:http';

export interface FakeIlinkOptions {
  qrcode?: string;
  qrContent?: string;
  statuses?: Array<Record<string, unknown>>;
  updates?: Array<{ msgs?: unknown[]; cursor?: string }>;
  failures?: Record<string, { status: number; body: unknown }>;
}

export interface FakeIlinkRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

export interface FakeIlink {
  baseUrl: string;
  requests: FakeIlinkRequest[];
  close(): Promise<void>;
}

export async function startFakeIlink(options: FakeIlinkOptions): Promise<FakeIlink> {
  const requests: FakeIlinkRequest[] = [];
  let statusIndex = 0;
  let updateIndex = 0;
  let cursor = '';
  const qrcode = options.qrcode ?? 'qr-1';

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
      requests.push({ method: req.method ?? 'GET', path: url.pathname + url.search, headers: req.headers, body });
      res.setHeader('content-type', 'application/json');

      const failure = options.failures?.[url.pathname];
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
        const update = options.updates?.[updateIndex];
        updateIndex += 1;
        if (update) {
          cursor = update.cursor ?? cursor;
          res.end(JSON.stringify({ ret: 0, msgs: update.msgs ?? [], get_updates_buf: cursor, longpolling_timeout_ms: 35000 }));
        } else {
          res.end(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: cursor, longpolling_timeout_ms: 35000 }));
        }
        return;
      }
      if (url.pathname === '/ilink/bot/sendmessage' || url.pathname === '/ilink/bot/sendtyping') {
        res.end(JSON.stringify({ ret: 0 }));
        return;
      }
      if (url.pathname === '/ilink/bot/getconfig') {
        res.end(JSON.stringify({ ret: 0, typing_ticket: 'ticket-1' }));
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
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
