import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * HTTP through Node's own `http`, not `fetch`. `fetch` gives up on a response
 * whose headers take more than five minutes, and both the persona and an
 * OpenCode turn answer only when they are done, which can be longer. Nothing
 * here sets a limit of its own: the run's budget is the limit.
 */

export interface HttpAnswer {
  readonly status: number;
  readonly body: string;
}

function open(
  url: string,
  method: string,
  body: unknown,
): Promise<IncomingMessage> {
  const target = new URL(url);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const sent = send(
      target,
      {
        method,
        headers:
          payload === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              },
      },
      resolve,
    );
    sent.on('error', reject);
    sent.end(payload);
  });
}

/** One request, its whole answer read as text. */
export async function requestText(
  url: string,
  method: string,
  body?: unknown,
): Promise<HttpAnswer> {
  const response = await open(url, method, body);
  let text = '';
  response.setEncoding('utf8');
  for await (const chunk of response) text += String(chunk);
  return { status: response.statusCode ?? 0, body: text };
}

/**
 * A server-sent event stream: each event's `data`, as it arrives. Resolves
 * once the server has answered, so a caller knows it is subscribed before it
 * does anything whose events it must not miss.
 */
export async function openEventStream(url: string): Promise<{
  readonly status: number;
  readonly data: AsyncIterable<string>;
  close(): void;
}> {
  const response = await open(url, 'GET', undefined);
  response.setEncoding('utf8');
  async function* data(): AsyncIterable<string> {
    let buffer = '';
    for await (const chunk of response) {
      buffer += String(chunk);
      let end = buffer.indexOf('\n');
      while (end !== -1) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line.startsWith('data:')) yield line.slice(5).trim();
        end = buffer.indexOf('\n');
      }
    }
  }
  return {
    status: response.statusCode ?? 0,
    data: data(),
    close() {
      response.destroy();
    },
  };
}
