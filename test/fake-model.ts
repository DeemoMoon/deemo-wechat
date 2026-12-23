import { createServer } from 'node:http';

export interface FakeModel {
  baseUrl: string;
  requests: any[];
  setReply(text: string): void;
  setReplies(replies: string[]): void;
  setDelay(ms: number): void;
  setFail(status: number): void;
  close(): Promise<void>;
}

export async function startFakeModel(initialReply = 'stub reply'): Promise<FakeModel> {
  const requests: any[] = [];
  let reply = initialReply;
  let replySequence: string[] | null = null;
  let sequenceIndex = 0;
  let delayMs = 0;
  let failStatus: number | null = null;
  const pendingTimers = new Set<NodeJS.Timeout>();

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

      const selectedReply = replySequence
        ? (replySequence[Math.min(sequenceIndex++, replySequence.length - 1)] ?? reply)
        : reply;
      const selectedFailStatus = failStatus;
      const respond = () => {
        if (res.writableEnded || res.destroyed) return;
        if (selectedFailStatus !== null) {
          res.statusCode = selectedFailStatus;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: { message: 'stub model failure', type: 'server_error' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        const base = { id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1, model: 'stub' };
        res.write(
          `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: selectedReply }, finish_reason: null }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      };

      if (delayMs > 0) {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer);
          respond();
        }, delayMs);
        pendingTimers.add(timer);
      } else {
        respond();
      }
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
      replySequence = null;
    },
    setReplies: (replies: string[]) => {
      replySequence = [...replies];
      sequenceIndex = 0;
    },
    setDelay: (ms: number) => {
      delayMs = ms;
    },
    setFail: (status: number) => {
      failStatus = status;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const timer of pendingTimers) clearTimeout(timer);
        pendingTimers.clear();
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  };
}
