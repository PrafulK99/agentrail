import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

/**
 * The approval's answer as it travels back to the sign-in server: signed by the API, naming the
 * pending sign-in, and good for two minutes. With the library's cookies it
 * finishes only the sign-in this browser started; neither alone does.
 */

const LIFETIME_MS = 2 * 60_000;

const ticketSchema = z
  .object({
    uid: z.string().min(1),
    exp: z.number().int(),
    outcome: z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('approved'),
          externalAuthUserId: z.string().min(1),
          externalAuthOrgId: z.string().min(1),
          grantId: z.string().min(1),
        })
        .strict(),
      z.object({ kind: z.literal('denied') }).strict(),
    ]),
  })
  .strict();

export type TicketOutcome = z.infer<typeof ticketSchema>['outcome'];

export class TicketRefusedError extends Error {
  override readonly name = 'TicketRefusedError';
}

/** A key for this one use, never the one that signs the library's cookies. */
export function ticketKeyOf(cookieKey: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      cookieKey,
      Buffer.alloc(0),
      'agentrail connect ticket',
      32,
    ),
  );
}

function signatureOf(key: Buffer, body: string): Buffer {
  return createHmac('sha256', key).update(body).digest();
}

export function signTicket(
  key: Buffer,
  input: { uid: string; outcome: TicketOutcome; now: Date },
): string {
  const body = Buffer.from(
    JSON.stringify({
      uid: input.uid,
      exp: input.now.getTime() + LIFETIME_MS,
      outcome: input.outcome,
    }),
  ).toString('base64url');
  return `${body}.${signatureOf(key, body).toString('base64url')}`;
}

/** The outcome a ticket carries for this pending sign-in; refuses anything else. */
export function readTicket(
  key: Buffer,
  input: { ticket: string; uid: string; now: Date },
): TicketOutcome {
  const [body, signature, extra] = input.ticket.split('.');
  if (body === undefined || signature === undefined || extra !== undefined) {
    throw new TicketRefusedError('The approval is not one this server issued.');
  }
  const expected = signatureOf(key, body);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new TicketRefusedError('The approval is not one this server issued.');
  }
  const parsed = ticketSchema.safeParse(
    JSON.parse(Buffer.from(body, 'base64url').toString()),
  );
  if (!parsed.success) {
    throw new TicketRefusedError('The approval is not one this server issued.');
  }
  if (parsed.data.uid !== input.uid) {
    throw new TicketRefusedError('The approval is for another sign-in.');
  }
  if (parsed.data.exp <= input.now.getTime()) {
    throw new TicketRefusedError(
      'The approval expired. Start again from your app.',
    );
  }
  return parsed.data.outcome;
}
