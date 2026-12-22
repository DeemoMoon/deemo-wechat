import { createServer } from 'node:http';

export interface FakeIlinkOptions {
  qrcode?: string;
  qrContent?: string;
  statuses: Array<Record<string, unknown>>;
  failures?: Record<string, { status: number; body: unknown }>;
}

export interface FakeIlink {
  baseUrl: string;
  requests: Array<{ path: string; headers: Record<string, string | string[] | undefined> }>;
  close(): Promise<void>;
}

export async function startFakeIlink(options: FakeIlinkOptions): Promise<FakeIlink> {
  const requests: FakeIlink['requests'] = [];
  let statusIndex = 0;
  const qrcode = options.qrcode ?? 'qr-1';

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push({ path: url.pathname + url.search, headers: req.headers });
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
      const status = options.statuses[Math.min(statusIndex, options.statuses.length - 1)];
      statusIndex += 1;
      res.end(JSON.stringify(status));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ret: -1, error: 'not found' }));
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
