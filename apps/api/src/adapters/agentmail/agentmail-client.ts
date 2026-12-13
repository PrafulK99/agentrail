import { convert } from 'html-to-text';
import { z } from 'zod';

import {
  AgentMailError,
  type InboxMessage,
  type MailMessage,
  type SimulationInbox,
} from '../../ports/simulation-inbox.js';

/**
 * AgentMail's API (`https://docs.agentmail.to/api-reference`), by `fetch`. No custom domain: the inbox is on AgentMail's own,
 * read from its create answer on 2026-11-05 (`inbox_id` = `email` =
 * `<username>@agentmail.to`).
 *
 * One inbox per environment holds every attempt's mail, each attempt on its
 * own `+` address. Measured on prod's account, 2026-11-19:
 * - mail to `<inbox>+<tag>@agentmail.to` lands in the inbox within seconds,
 *   with the whole `+` address in the message's `to`;
 * - the list's documented `to` filter matched nothing, whatever it was
 *   given, so the messages are listed by time (`after`) and matched here;
 * - `after` works, and a message is stamped in whole seconds;
 * - a message delete answers 204 and the message is gone from the list;
 * - a second create of the same username answers 403 `already_exists`.
 * A name another account holds was not measured; if its create answers the
 * same, the list that follows still answers 404, and that is reported.
 */
const BASE_URL = 'https://api.agentmail.to';
export const AGENTMAIL_DOMAIN = 'agentmail.to';
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * Messages a page. Only brand discovery's attempts running at once share the
 * inbox, so one page usually holds them all.
 */
const PAGE_SIZE = 100;
/**
 * Read from a minute before the attempt began. Nothing is sent to an
 * attempt's address before the attempt exists: the address is made from its
 * id. The minute covers AgentMail's whole-second stamps and any difference
 * between its clock and the database's.
 */
const SINCE_SLACK_MS = 60_000;

/**
 * The address in one of a message's `to`, `cc` or `bcc` entries, which
 * AgentMail gives "In format `username@example.com` or `Display Name
 * <username@example.com>`" (its List Messages reference): the text inside the
 * last `<…>` when there is one, else the whole entry. A product that names
 * its recipient sends the second.
 */
function addressIn(entry: string): string {
  const named = /<([^<>]*)>\s*$/.exec(entry);
  return (named?.[1] ?? entry).trim().toLowerCase();
}

const listSchema = z.object({
  messages: z.array(
    z.object({
      message_id: z.string(),
      to: z.array(z.string()),
      cc: z.array(z.string()).nullish(),
      bcc: z.array(z.string()).nullish(),
    }),
  ),
  next_page_token: z.string().nullish(),
});
const messageSchema = z.object({
  from: z.string(),
  subject: z.string().nullish(),
  timestamp: z.string(),
  text: z.string().nullish(),
  html: z.string().nullish(),
});
/** AgentMail's error body: `{ name, message, code? }`. */
const errorSchema = z.object({
  name: z.string(),
  message: z.string(),
  code: z.string().optional(),
});

export interface AgentMailClientConfig {
  readonly apiKey: string;
  /**
   * The shared inbox's username, one per environment (`agentrail-<env>`): a
   * second environment on the same account needs a name of its own.
   */
  readonly inbox: string;
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly baseUrl?: string;
}

type Listed = z.infer<typeof listSchema>['messages'][number];

export function createAgentMailClient(
  config: AgentMailClientConfig,
): SimulationInbox {
  const inboxId = `${config.inbox}@${AGENTMAIL_DOMAIN}`;
  const inboxPath = `/v0/inboxes/${encodeURIComponent(inboxId)}`;

  async function call(
    operation: string,
    path: string,
    init: { method?: 'POST' | 'DELETE'; body?: unknown } = {},
  ): Promise<{ status: number; body: unknown }> {
    try {
      const response = await fetch(new URL(path, config.baseUrl ?? BASE_URL), {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          ...(init.body === undefined
            ? {}
            : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      return {
        status: response.status,
        body: text === '' ? undefined : parse(text),
      };
    } catch (error: unknown) {
      // A refused or reset connection, a name that did not resolve, a body
      // that broke off, or the timeout, which also covers the body: `fetch`
      // and `text()` reject with a TypeError, the timeout with a DOMException.
      if (error instanceof TypeError || error instanceof DOMException) {
        throw new AgentMailError(
          operation,
          null,
          null,
          `could not be reached: ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  function refused(
    operation: string,
    answer: { status: number; body: unknown },
  ): AgentMailError {
    const parsed = errorSchema.safeParse(answer.body);
    return parsed.success
      ? new AgentMailError(
          operation,
          answer.status,
          parsed.data.code ?? null,
          `answered ${String(answer.status)} ${parsed.data.name}: ${parsed.data.message}`,
        )
      : new AgentMailError(
          operation,
          answer.status,
          null,
          `answered ${String(answer.status)}`,
        );
  }

  function read<T>(operation: string, schema: z.ZodType<T>, body: unknown): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new AgentMailError(
        operation,
        200,
        null,
        'answered in a shape this client does not read',
        { cause: parsed.error },
      );
    }
    return parsed.data;
  }

  /**
   * Makes the shared inbox. Another create that won the race answers 403
   * `already_exists`, which is done; so does a name another AgentMail
   * account holds, which the list that follows tells apart by still
   * answering 404.
   */
  async function createInbox(): Promise<void> {
    const operation = 'Creating the shared inbox';
    const answer = await call(operation, '/v0/inboxes', {
      method: 'POST',
      body: { username: config.inbox },
    });
    if (answer.status === 200) return;
    const error = refused(operation, answer);
    if (answer.status === 403 && error.code === 'already_exists') return;
    throw error;
  }

  /**
   * One page of the messages since `after`, newest first; undefined when
   * the inbox does not exist.
   */
  async function page(
    operation: string,
    after: string,
    token: string | undefined,
  ): Promise<z.infer<typeof listSchema> | undefined> {
    // Spam and unauthenticated mail too (List Messages reference): a small
    // product's confirmation with no SPF or DKIM is delivered labelled
    // `unauthenticated`, and a code in spam is still the code.
    const query = new URLSearchParams({
      after,
      limit: String(PAGE_SIZE),
      include_spam: 'true',
      include_unauthenticated: 'true',
      ...(token === undefined ? {} : { page_token: token }),
    });
    const listed = await call(
      operation,
      `${inboxPath}/messages?${query.toString()}`,
    );
    if (listed.status === 404) return undefined;
    if (listed.status !== 200) throw refused(operation, listed);
    return read(operation, listSchema, listed.body);
  }

  /**
   * Every message sent to `address` since `since` (less `slackMs`), newest
   * first. An inbox that does not exist yet is made: nothing has been sent
   * to it.
   */
  async function sentTo(
    operation: string,
    address: string,
    since: Date,
    make: boolean,
    slackMs: number = SINCE_SLACK_MS,
  ): Promise<Listed[]> {
    const after = new Date(since.getTime() - slackMs).toISOString();
    const wanted = address.toLowerCase();
    const found: Listed[] = [];
    let token: string | undefined;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- each page names the next
      const listed = await page(operation, after, token);
      if (listed === undefined) {
        if (!make || token !== undefined) return found;
        // eslint-disable-next-line no-await-in-loop -- made once, then read
        await createInbox();
        // eslint-disable-next-line no-await-in-loop
        if ((await page(operation, after, undefined)) === undefined) {
          throw new AgentMailError(
            operation,
            404,
            'not_found',
            "answered 404 for the shared inbox after creating it: another AgentMail account holds the environment's inbox name",
          );
        }
        return found;
      }
      for (const message of listed.messages) {
        const recipients = [
          ...message.to,
          ...(message.cc ?? []),
          ...(message.bcc ?? []),
        ];
        if (recipients.some((to) => addressIn(to) === wanted))
          found.push(message);
      }
      if (!listed.next_page_token) return found;
      token = listed.next_page_token;
    }
  }

  async function messageOf(operation: string, messageId: string) {
    const got = await call(
      operation,
      `${inboxPath}/messages/${encodeURIComponent(messageId)}`,
    );
    if (got.status !== 200) throw refused(operation, got);
    return read(operation, messageSchema, got.body);
  }

  return {
    addressOf: (id) =>
      `${config.inbox}+${id.replaceAll('-', '')}@${AGENTMAIL_DOMAIN}`,

    async messagesSince(address, since): Promise<MailMessage[]> {
      const operation = "Reading the workspace's mail";
      // No slack: `since` is exact. Mail stamped at `since` is kept: a second
      // message can share the whole second of one already handed over, and
      // the caller leaves out by id the ones it has.
      const listed = await sentTo(operation, address, since, true, 0);
      const messages: MailMessage[] = [];
      // Oldest first: the list is newest first.
      for (const entry of listed.toReversed()) {
        // eslint-disable-next-line no-await-in-loop -- one at a time, gently
        const message = await messageOf(operation, entry.message_id);
        if (new Date(message.timestamp) < since) continue;
        messages.push({
          id: entry.message_id,
          received: new Date(message.timestamp).toISOString(),
          from: message.from,
          subject: message.subject ?? '',
          text:
            message.text ??
            // A magic link lives in an `href`: kept beside its words.
            (message.html ? convert(message.html, { wordwrap: false }) : ''),
        });
      }
      return messages;
    },

    async newestMessage(address, since): Promise<InboxMessage | undefined> {
      const operation = "Reading the attempt's newest message";
      const [newest] = await sentTo(operation, address, since, true);
      if (newest === undefined) return undefined;
      const message = await messageOf(operation, newest.message_id);
      return {
        from: message.from,
        subject: message.subject ?? null,
        received: message.timestamp,
        text: message.text ?? null,
        html: message.html ?? null,
      };
    },

    async deleteMessages(address, since) {
      const operation = "Deleting the attempt's messages";
      const messages = await sentTo(operation, address, since, false);
      for (const message of messages) {
        // eslint-disable-next-line no-await-in-loop -- one at a time, gently
        const answer = await call(
          operation,
          `${inboxPath}/messages/${encodeURIComponent(message.message_id)}`,
          { method: 'DELETE' },
        );
        // 204 measured 2026-11-19; 404: already gone.
        if (answer.status === 404 || answer.status < 300) continue;
        throw refused(operation, answer);
      }
    },
  };
}

/** A body as JSON, or the text itself when it is not JSON. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return text;
    throw error;
  }
}
