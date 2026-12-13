import { Inngest } from 'inngest';
import pino from 'pino';

/** Capture the actual event API payload, including Inngest's timestamp. */
export function alertsClient() {
  const sent: unknown[] = [];
  const client = new Inngest({
    id: 'alerts-scheduling',
    eventKey: 'test',
    logger: pino({ enabled: false }),
    fetch: (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string') throw new Error('Expected JSON');
      sent.push(...(JSON.parse(init.body) as unknown[]));
      return Promise.resolve(Response.json({ ids: ['pass'], status: 200 }));
    },
  });
  return { client, sent };
}
