import { onSite } from '@agentrail/contracts/site';
import { z } from 'zod';

import type {
  LookupAnswer,
  LookupSubject,
} from '../../ports/readiness-lookups.js';
import { LookupProviderError } from '../../ports/readiness-lookups.js';
import { lookupText } from './request.js';

/**
 * AgentID's directory of the apps that accept Sign in with AgentID, one
 * request, no key. It offers no JSON interface (`/api/directory`,
 * `/directory.json` and `/api/apps` answered 404 on 2026-10-16), so the page
 * is read: a Next.js page carries its data as React Server Components rows,
 * each pushed to `self.__next_f` as one JSON string in a script tag. Every
 * object in those rows with a `name` and a `website` is a listed app. Only
 * the company's own listings are kept: the directory is the same for every
 * scan, and storing all of it in each would grow with the directory.
 */

export interface AgentidDirectoryConfig {
  readonly requestTimeoutMs: number;
  /** Overridden only to replay a captured page; unset in every real use. */
  readonly baseUrl?: string;
}

const PROVIDER = "AgentID's directory";

/** One `self.__next_f.push([1,"…"])`: the row text, as a JSON string body. */
const FLIGHT_CHUNK = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
/** A row's start: its id in hex (none for a hint row, `:HL`), `:`, then its type tag (none for a model row). */
const ROW_HEAD = /^([0-9a-f]*):([A-Z]*)/;
const NEWLINE = 0x0a;
const COMMA = 0x2c;

const appSchema = z.object({
  name: z.string().min(1),
  website: z.string().min(1),
  comingSoon: z.boolean().optional(),
});

type ListedApp = LookupAnswer<'agentid-directory'>['apps'][number];

/** Every object under `value` that is a listed app, in page order. */
function collectApps(value: unknown, into: ListedApp[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectApps(item, into);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const app = appSchema.safeParse(value);
  if (app.success)
    into.push({
      name: app.data.name,
      website: app.data.website,
      comingSoon: app.data.comingSoon ?? false,
    });
  for (const item of Object.values(value)) collectApps(item, into);
}

/**
 * The values of the stream's rows, in order, as text; null when the stream
 * breaks its own framing. A text row (`T`) gives its length in UTF-8 bytes,
 * in hex, then a comma, and the next row starts straight after its last byte,
 * with no newline; it holds no data the scan reads and is skipped. Every
 * other row is one line.
 */
function rowValues(stream: Buffer): string[] | null {
  const values: string[] = [];
  let at = 0;
  while (at < stream.length) {
    // An id and a tag are ASCII and short.
    const head = ROW_HEAD.exec(stream.toString('latin1', at, at + 32));
    if (!head) return null;
    at += head[0].length;
    if (head[2] === 'T') {
      const comma = stream.indexOf(COMMA, at);
      const size = stream.toString('latin1', at, comma);
      if (comma < 0 || !/^[0-9a-f]+$/.test(size)) return null;
      at = comma + 1 + Number.parseInt(size, 16);
      if (at > stream.length) return null;
      continue;
    }
    const newline = stream.indexOf(NEWLINE, at);
    const end = newline < 0 ? stream.length : newline;
    values.push(stream.toString('utf8', at, end));
    at = end + 1;
  }
  return values;
}

// The parse errors are dropped: their messages quote the provider's text,
// which never reaches a log (as `lookupJson` drops its own).
function unreadable(providerRef: string | null) {
  return new LookupProviderError(
    PROVIDER,
    false,
    `${PROVIDER} page is not in the shape the scan reads`,
    providerRef,
  );
}

export function createAgentidDirectoryLookup(config: AgentidDirectoryConfig) {
  return async (
    subject: LookupSubject,
  ): Promise<LookupAnswer<'agentid-directory'>> => {
    const { text, providerRef } = await lookupText({
      provider: PROVIDER,
      url: new URL('directory', config.baseUrl ?? 'https://www.agentid.com/'),
      requestTimeoutMs: config.requestTimeoutMs,
    });
    let rows: string;
    try {
      rows = [...text.matchAll(FLIGHT_CHUNK)]
        .map(([, chunk]) => JSON.parse(`"${chunk ?? ''}"`) as string)
        .join('');
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw unreadable(providerRef);
    }
    const values = rowValues(Buffer.from(rows, 'utf8'));
    if (!values) throw unreadable(providerRef);
    const found: ListedApp[] = [];
    for (const value of values) {
      try {
        collectApps(JSON.parse(value), found);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw unreadable(providerRef);
      }
    }
    // The page repeats an app in each section it appears in.
    const seen = new Set<string>();
    const apps = found.filter((app) => {
      const key = `${app.name}\u0000${app.website}\u0000${String(app.comingSoon)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // The directory lists apps; a page with none is one the scan cannot read.
    if (!apps.length) throw unreadable(providerRef);
    return {
      apps: apps.filter(
        (app) =>
          URL.canParse(app.website) && onSite(app.website, subject.domain),
      ),
    };
  };
}
