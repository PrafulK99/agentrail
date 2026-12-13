import { createServer } from 'node:http';

type Answer = { status: number; body: string };

/**
 * A provider replayed: every request answered with `answer`, or with the
 * answer for its path.
 */
export async function replayReadinessProvider(
  answer: Answer | ((path: string) => Answer),
) {
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    const { status, body } =
      typeof answer === 'function'
        ? answer(
            new URL(request.url ?? '/', 'http://replay.example.com').pathname,
          )
        : answer;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new TypeError('the replay server has no port');
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}/`,
    requests: () => requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
