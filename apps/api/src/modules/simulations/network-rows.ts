import type { SimulationNetworkRow } from '@agentrail/contracts';
import { simulationNetworkPhaseSchema } from '@agentrail/contracts';
import { withoutQuery } from '@agentrail/contracts/site';
import { z } from 'zod';

import { bodySize } from '../../domain/body-size.js';

/**
 * An attempt's network record, read back: the lines its network proxy wrote
 * (`agentrail/apps/simulation-runner/images/base/network-proxy/addon.py`), one per
 * exchange, TCP connection, DNS question, passed-through connection and
 * failed TLS handshake, each wrapped by the runner as `{ seq, t, phase,
 * event }`. A row keeps the line's kind, phase and what identifies it; the
 * headers and bodies stay in the record. Name lookups, Argus's own services
 * (`*.internal`, such as the credential gateway) and a URL's query and
 * fragment stay in the record too: they name our infrastructure or carry
 * tokens minted during the run, and say nothing a reader acts on.
 *
 * This reads the proxy's format, which is ours and the same for every agent,
 * so it holds no agent knowledge and sits beside the agent grammars rather
 * than among them.
 */

/** What the record holds, and what it leaves out, said once for every reader. */
export const NETWORK_RECORDED =
  'Every request the run made, with its status and time; other connections ' +
  'and connections that could not be read. Model calls are recorded ' +
  'separately. Addresses, name lookups and query strings are not shown, nor ' +
  'are connections to Agentrail’s own services.';

/** Argus's private service names (`argus-<env>.internal`); never shown. */
const INTERNAL_HOST = /\.internal\.?$/i;

/** Why a passthrough row was not decrypted: the proxy's rule, the same for every one. */
export const PASSTHROUGH_WHY =
  'An earlier connection to the same server refused the run’s certificate, ' +
  'so this one was passed through unread.';

const envelopeSchema = z.object({
  seq: z.number().int(),
  t: z.string(),
  phase: simulationNetworkPhaseSchema,
  event: z.unknown(),
});

// A message's body as the addon stores it: text, or base64 when it was not
// UTF-8; absent when there was none. Off the product's hosts the addon keeps
// only its size, as `bodyBytes` (exchange_record.py).
const bodyFields = {
  body: z.string().optional(),
  bodyEncoding: z.literal('base64').optional(),
  bodyBytes: z.number().int().optional(),
};

// The proxy's own lines. Each holds more than a row keeps (an exchange's
// headers and bodies), so these read only the fields a row needs.
const lineSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('listening') }),
  z.object({
    type: z.literal('exchange'),
    request: z.object({ method: z.string(), url: z.url(), ...bodyFields }),
    response: z.object({ status: z.number().int(), ...bodyFields }).optional(),
    error: z.string().optional(),
    decrypted: z.boolean(),
    keyPlaced: z.boolean(),
    ms: z.number().int(),
    startedAt: z.string(),
  }),
  z.object({
    type: z.literal('tcp'),
    // `address:port`, as the proxy writes every connection; a line without a
    // port is not its format and counts as damaged.
    server: z.string().regex(/:[1-9]\d*$/),
    sent: z.number().int(),
    received: z.number().int(),
    error: z.string().optional(),
    startedAt: z.string(),
  }),
  z.object({
    type: z.literal('dns'),
    question: z.object({ name: z.string(), type: z.string() }).nullable(),
    rcode: z.string().optional(),
    answers: z.array(z.string()).optional(),
    error: z.string().optional(),
    startedAt: z.string(),
  }),
  z.object({
    type: z.literal('passthrough'),
    server: z.string(),
    serverName: z.string().nullable(),
    startedAt: z.string(),
  }),
  z.object({
    type: z.enum(['tls_refused', 'tls_abandoned']),
    serverName: z.string().nullable(),
    error: z.string(),
    startedAt: z.string(),
  }),
]);

type Line = z.infer<typeof lineSchema>;

export interface NetworkRecord {
  readonly rows: readonly SimulationNetworkRow[];
  /**
   * The 1-based line numbers that are not a line the proxy writes. A trailing
   * partial line is tolerated, as the log tolerates one: a proxy killed
   * mid-write can leave one.
   */
  readonly damaged: readonly number[];
}

export function readNetworkRecord(text: string): NetworkRecord {
  const rows: SimulationNetworkRow[] = [];
  const damaged: number[] = [];
  const stored = text.split('\n');
  for (const [index, line] of stored.entries()) {
    if (line.length === 0) continue;
    const row = rowOf(line);
    if (row === 'not_shown') continue;
    if (row !== undefined) {
      rows.push(row);
      continue;
    }
    if (index < stored.length - 1) damaged.push(index + 1);
  }
  return { rows, damaged };
}

function rowOf(line: string): SimulationNetworkRow | 'not_shown' | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    // The envelope is ours and always written whole, so a line that will not
    // parse is a write cut short rather than content.
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const envelope = envelopeSchema.safeParse(parsed);
  if (!envelope.success) return undefined;
  const event = lineSchema.safeParse(envelope.data.event);
  if (!event.success) return undefined;
  if (!shown(event.data)) return 'not_shown';
  const { seq, t, phase } = envelope.data;
  return rowFrom(event.data, { seq, at: t, phase });
}

type ShownLine = Exclude<Line, { type: 'listening' | 'dns' }>;

/** A line a row is made from: not the proxy's own start, a name lookup or one of our services. */
function shown(line: Line): line is ShownLine {
  switch (line.type) {
    case 'listening':
    case 'dns':
      return false;
    case 'exchange':
      return !INTERNAL_HOST.test(new URL(line.request.url).hostname);
    case 'passthrough':
    case 'tls_refused':
    case 'tls_abandoned':
      return line.serverName === null || !INTERNAL_HOST.test(line.serverName);
    case 'tcp':
      return true;
  }
}

function rowFrom(
  line: ShownLine,
  head: Pick<SimulationNetworkRow, 'seq' | 'at' | 'phase'>,
): SimulationNetworkRow {
  const fields = { ...head, startedAt: line.startedAt };
  switch (line.type) {
    case 'exchange':
      return exchangeRow(line, fields);
    case 'tcp':
      return {
        ...fields,
        type: 'tcp',
        port: portOf(line.server),
        sent: line.sent,
        received: line.received,
        ...(line.error === undefined ? {} : { error: line.error }),
      };
    case 'passthrough':
      return {
        ...fields,
        type: 'passthrough',
        ...(line.serverName === null ? {} : { serverName: line.serverName }),
        why: PASSTHROUGH_WHY,
      };
    case 'tls_refused':
    case 'tls_abandoned':
      return {
        ...fields,
        type: line.type,
        ...(line.serverName === null ? {} : { serverName: line.serverName }),
        why: line.error,
      };
  }
}

/** The port of the `address:port` the line schema accepted; the address stays in the record. */
function portOf(server: string): number {
  return Number(server.slice(server.lastIndexOf(':') + 1));
}

type ExchangeLine = Extract<Line, { type: 'exchange' }>;

function exchangeRow(
  line: ExchangeLine,
  fields: Pick<SimulationNetworkRow, 'seq' | 'at' | 'phase' | 'startedAt'>,
): SimulationNetworkRow {
  return {
    ...fields,
    type: 'exchange',
    method: line.request.method,
    url: withoutQuery(line.request.url),
    ...(line.response === undefined ? {} : { status: line.response.status }),
    ...(line.error === undefined ? {} : { error: line.error }),
    ms: line.ms,
    sent: bodySize(line.request),
    received: line.response === undefined ? 0 : bodySize(line.response),
    decrypted: line.decrypted,
    keyPlaced: line.keyPlaced,
  };
}
