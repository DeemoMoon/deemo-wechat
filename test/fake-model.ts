import { createServer } from 'node:http';

export interface FakeModel {
  baseUrl: string;
  requests: any[];
  setReply(text: string): void;
  setFail(status: number): void;
  close(): Promise<void>;
}

export async function startFakeModel(initialReply = 'stub reply'): Promise<FakeModel> {
  const requests: any[] = [];
  let reply = initialReply;
  let failStatus: number | null = null;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: any = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      requests.push(body);

      if (failStatus !== null) {
        res.statusCode = failStatus;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'stub model failure', type: 'server_error' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1, model: 'stub' };
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake model server has no port');

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    setReply: (text: string) => {
      reply = text;
    },
    setFail: (status: number) => {
      failStatus = status;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
