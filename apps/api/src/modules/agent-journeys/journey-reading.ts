import type { AgentJourney, AgentJourneyStep } from '@agentrail/contracts';
import {
  onSite,
  pathOf,
  sameSiteHost,
  siteHost,
} from '@agentrail/contracts/site';

import { comparable, linksOf } from '../../domain/web-address.js';
import type { JourneyRecord, RecordedRequest } from './journey-record.js';

/**
 * What a journey shows, worked out from its record by code, never from the agent's own words. Pure: no storage, no clock.
 *
 * Claude Code's lines (`--output-format stream-json`) carry what the agent
 * did: each tool call (`assistant` lines, one block each, a turn sharing its
 * `message.id`), each result (`user` lines, with the tool's own facts in
 * `tool_use_result`), and how it ended (`result`). The recording proxy's
 * lines carry what crossed the network. A page step is joined to its
 * requests by address, then each redirect is followed to the request it
 * led to. Searches run inside Anthropic, so a search is the agent's line
 * alone.
 */

/** The user agent of Claude Code's web fetch; its other requests are its own housekeeping. */
const FETCH_AGENT = 'Claude-User';

/** The readiness engine's pricing page (`agent-read-checks.ts` PRICING_PATH). */
const PRICING_PATH = /^\/pricing\/?$/u;
/** Docs, by the address alone (decided 2026-10-12). */
const DOCS_HOST = /^(docs|developer)\./u;
const DOCS_PATH = /^\/(docs|api-reference|reference)(\/|$)/u;

interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
  /** The turn: the `message.id` of the assistant message it was in. */
  readonly turn: number;
  /** When the turn's first line arrived. */
  readonly turnStart: number;
  result?: {
    readonly isError: boolean;
    readonly content: string;
    readonly facts: Record<string, unknown> | undefined;
  };
}

export interface JourneyReading {
  readonly steps: AgentJourneyStep[];
  readonly facts: AgentJourney['facts'];
  /** From Claude Code's first line; null until it printed it. */
  readonly agentVersion: string | null;
  readonly model: string | null;
  /** From its last line; null until it printed it. */
  readonly ended: {
    readonly answered: boolean;
    readonly costUsd: number | null;
  } | null;
}

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** A line Claude Code printed that is not JSON is kept in the record, and read past here. */
function parsed(line: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(line));
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((part) => asString(asObject(part)?.['text']) ?? '')
      .join('');
  return '';
}

/** An address resolved against the page it was found on; undefined if it is none. */
function absolute(address: string, base: string): string | undefined {
  try {
    return new URL(address, base).href;
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

interface Transcript {
  readonly calls: ToolCall[];
  readonly byId: Map<string, ToolCall>;
  readonly turns: Map<string, { index: number; start: number }>;
  version: string | null;
  model: string | null;
  result: Record<string, unknown> | undefined;
}

const blocksOf = (message: Record<string, unknown> | undefined) =>
  (Array.isArray(message?.['content'])
    ? (message['content'] as unknown[])
    : []
  ).map(asObject);

/** An `assistant` line: the tool calls it holds, in their turn. */
function readAssistant(
  transcript: Transcript,
  event: Record<string, unknown>,
  t: number,
): void {
  const message = asObject(event['message']);
  const messageId = asString(message?.['id']) ?? `line-${String(t)}`;
  let turn = transcript.turns.get(messageId);
  if (turn === undefined) {
    turn = { index: transcript.turns.size, start: t };
    transcript.turns.set(messageId, turn);
  }
  for (const block of blocksOf(message)) {
    if (block?.['type'] !== 'tool_use') continue;
    const id = asString(block['id']);
    const name = asString(block['name']);
    if (id === undefined || name === undefined) continue;
    const call: ToolCall = {
      id,
      name,
      input: asObject(block['input']) ?? {},
      turn: turn.index,
      turnStart: turn.start,
    };
    transcript.calls.push(call);
    transcript.byId.set(id, call);
  }
}

/** A `user` line: the results it holds, joined to their calls. */
function readUser(
  transcript: Transcript,
  event: Record<string, unknown>,
): void {
  for (const block of blocksOf(asObject(event['message']))) {
    if (block?.['type'] !== 'tool_result') continue;
    const call = transcript.byId.get(asString(block['tool_use_id']) ?? '');
    if (call === undefined) continue;
    call.result = {
      isError: block['is_error'] === true,
      content: contentText(block['content']),
      facts: asObject(event['tool_use_result']),
    };
  }
}

/** The tool calls in order, with their results joined on. */
function toolCalls(record: JourneyRecord): Transcript {
  const transcript: Transcript = {
    calls: [],
    byId: new Map(),
    turns: new Map(),
    version: null,
    model: null,
    result: undefined,
  };
  for (const { line, t, stream } of record.agent) {
    if (stream !== 'stdout') continue;
    const event = parsed(line);
    const type = event?.['type'];
    if (event === undefined) continue;
    if (type === 'system' && event['subtype'] === 'init') {
      transcript.version =
        asString(event['claude_code_version']) ?? transcript.version;
      transcript.model = asString(event['model']) ?? transcript.model;
    } else if (type === 'assistant') readAssistant(transcript, event, t);
    else if (type === 'user') readUser(transcript, event);
    else if (type === 'result') transcript.result = event;
  }
  return transcript;
}

/** The addresses a search returned, in its order. */
function searchResults(facts: Record<string, unknown> | undefined): string[] {
  const results = facts?.['results'];
  if (!Array.isArray(results)) return [];
  const urls: string[] = [];
  for (const item of results.map(asObject)) {
    const content = item?.['content'];
    if (!Array.isArray(content)) continue;
    for (const hit of content.map(asObject)) {
      const url = asString(hit?.['url']);
      if (url !== undefined) urls.push(url);
    }
  }
  return urls;
}

type PageStep = Extract<AgentJourneyStep, { kind: 'page' }>;
type Hop = PageStep['hops'][number];

const hopOf = (request: RecordedRequest): Hop => ({
  url: request.url,
  status: request.status,
  location: request.location,
  contentType: request.contentType,
  bytes: request.endedAt === null ? null : request.bytes,
  error: request.error,
});

function formatOf(contentType: string | null): PageStep['format'] {
  if (contentType === null) return 'other';
  if (/markdown/iu.test(contentType)) return 'markdown';
  if (/html/iu.test(contentType)) return 'html';
  return 'other';
}

/**
 * The requests a page step made: the first not yet taken for its address
 * since its turn began, then each redirect's next request on the same host
 * (`www.` aside). Claude Code's web fetch follows only those; a redirect to
 * another host is handed back to the agent, whose next fetch is a step of
 * its own (measured: developer.cal.com answers 308 to cal.com/docs).
 */
function hopsOf(
  call: ToolCall,
  fetches: readonly RecordedRequest[],
  taken: Set<number>,
): RecordedRequest[] {
  const asked = asString(call.input['url']);
  const first =
    asked === undefined
      ? undefined
      : fetches.find(
          (request) =>
            !taken.has(request.seq) &&
            request.t >= call.turnStart &&
            comparable(request.url) === comparable(asked),
        );
  if (first === undefined) return [];
  const hops = [first];
  taken.add(first.seq);
  for (;;) {
    const last = hops[hops.length - 1];
    if (last === undefined || last.location === null) break;
    // A `Location` the site wrote that is no address ends the hops here.
    const redirectedTo = absolute(last.location, last.url);
    if (redirectedTo === undefined || !sameSiteHost(redirectedTo, last.url))
      break;
    const target = comparable(redirectedTo);
    const next = fetches.find(
      (request) =>
        !taken.has(request.seq) &&
        request.t >= last.t &&
        comparable(request.url) === target,
    );
    if (next === undefined) break;
    hops.push(next);
    taken.add(next.seq);
  }
  return hops;
}

function outcomeOf(
  call: ToolCall,
  hops: readonly RecordedRequest[],
): { outcome: PageStep['outcome']; error: string | null } {
  const toolError =
    call.result?.isError === true ? call.result.content.trim() || null : null;
  const last = hops[hops.length - 1];
  if (last === undefined) {
    if (call.result === undefined) return { outcome: 'pending', error: null };
    // No request went out: the tool refused it, or read its own earlier fetch.
    return toolError !== null
      ? { outcome: 'failed', error: toolError }
      : { outcome: 'reused', error: null };
  }
  if (last.error !== null) return { outcome: 'failed', error: last.error };
  if (last.status === null) return { outcome: 'pending', error: null };
  if (last.status >= 400) return { outcome: 'failed', error: toolError };
  if (last.status >= 300) {
    // A redirect with no request after it: to another site, which the tool
    // hands back to the agent; or one still to be followed.
    return call.result === undefined
      ? { outcome: 'pending', error: null }
      : { outcome: 'sent_elsewhere', error: null };
  }
  return toolError !== null
    ? { outcome: 'failed', error: toolError }
    : { outcome: 'loaded', error: null };
}

function kindsOf(
  asked: string,
  hops: readonly RecordedRequest[],
  domain: string,
): PageStep['kinds'] {
  const kinds = new Set<PageStep['kinds'][number]>();
  if (siteHost(asked) === domain && pathOf(asked) === '') kinds.add('homepage');
  for (const hop of hops) {
    const url = new URL(hop.url);
    if (!onSite(hop.url, domain)) continue;
    if (PRICING_PATH.test(url.pathname)) kinds.add('pricing');
    if (DOCS_HOST.test(url.host.toLowerCase()) || DOCS_PATH.test(url.pathname))
      kinds.add('docs');
  }
  return [...kinds];
}

/** What an earlier step offered the agent: addresses, by the turn it was in. */
interface Offer {
  readonly turn: number;
  readonly source: 'search_result' | 'page_link';
  readonly addresses: ReadonlySet<string>;
}

/** What reading one journey shares across its steps. */
interface Reader {
  readonly domain: string;
  readonly fetches: readonly RecordedRequest[];
  readonly bodies: ReadonlyMap<number, string>;
  readonly taskRoots: ReadonlySet<string | undefined>;
  readonly taken: Set<number>;
  readonly offered: Offer[];
}

function searchStep(reader: Reader, call: ToolCall): AgentJourneyStep {
  const results = searchResults(call.result?.facts);
  reader.offered.push({
    turn: call.turn,
    source: 'search_result',
    addresses: new Set(results.flatMap((url) => comparable(url) ?? [])),
  });
  return {
    kind: 'search',
    query: asString(call.input['query']) ?? '',
    results,
    error:
      call.result?.isError === true
        ? call.result.content.trim() || 'The search failed.'
        : null,
    pending: call.result === undefined,
  };
}

/** The addresses a page step offers later steps: its links, and a redirect handed back. */
function offeredBy(
  reader: Reader,
  hops: readonly RecordedRequest[],
  outcome: PageStep['outcome'],
): Set<string> {
  const links = new Set<string>();
  const last = hops[hops.length - 1];
  if (outcome === 'sent_elsewhere' && last?.location != null) {
    const handedBack = comparable(last.location, last.url);
    if (handedBack !== undefined) links.add(handedBack);
  }
  for (const hop of hops) {
    const body = reader.bodies.get(hop.seq);
    if (body !== undefined)
      for (const link of linksOf(body, hop.url)) links.add(link);
  }
  return links;
}

function pageStep(
  reader: Reader,
  call: ToolCall,
  asked: string,
  key: string,
): AgentJourneyStep {
  const hops = hopsOf(call, reader.fetches, reader.taken);
  const { outcome, error } = outcomeOf(call, hops);
  const loaded = outcome === 'loaded' ? hops[hops.length - 1] : undefined;
  // The first place the address appeared, in earlier turns only: two fetches
  // sent in one turn cannot have led to each other.
  const found: PageStep['found'] = reader.taskRoots.has(key)
    ? 'task'
    : (reader.offered.find(
        (earlier) => earlier.turn < call.turn && earlier.addresses.has(key),
      )?.source ?? 'typed');
  reader.offered.push({
    turn: call.turn,
    source: 'page_link',
    addresses: offeredBy(reader, hops, outcome),
  });
  return {
    kind: 'page',
    url: asked,
    found,
    hops: hops.map(hopOf),
    outcome,
    error,
    format: loaded === undefined ? null : formatOf(loaded.contentType),
    ownSite: onSite(asked, reader.domain),
    kinds: loaded === undefined ? [] : kindsOf(asked, hops, reader.domain),
  };
}

function factsOf(
  steps: readonly AgentJourneyStep[],
  domain: string,
): JourneyReading['facts'] {
  const firstFailed = steps.findIndex(
    (step) =>
      (step.kind === 'search' && step.error !== null) ||
      (step.kind === 'page' && step.outcome === 'failed'),
  );
  const pageKinds = new Set<PageStep['kinds'][number]>();
  let openedOwnSite = false;
  for (const step of steps) {
    if (step.kind !== 'page' || step.outcome !== 'loaded') continue;
    const last = step.hops[step.hops.length - 1];
    if (last !== undefined && onSite(last.url, domain)) openedOwnSite = true;
    for (const kind of step.kinds) pageKinds.add(kind);
  }
  return {
    openedOwnSite,
    pageKinds: [...pageKinds],
    firstFailedStep: firstFailed === -1 ? null : firstFailed,
  };
}

/** Reads a journey's record for the company at `domain` (its host without `www.`). */
export function readJourney(
  record: JourneyRecord,
  domain: string,
): JourneyReading {
  const { calls, version, model, result } = toolCalls(record);
  const reader: Reader = {
    domain,
    fetches: record.network.filter(
      (request) => request.userAgent?.startsWith(FETCH_AGENT) === true,
    ),
    bodies: new Map(record.pages.map((page) => [page.seq, page.body])),
    taskRoots: new Set(
      [`https://${domain}`, `https://www.${domain}`].map((root) =>
        comparable(root),
      ),
    ),
    taken: new Set(),
    offered: [],
  };
  const steps: AgentJourneyStep[] = [];
  for (const call of calls) {
    if (call.name === 'WebSearch') {
      steps.push(searchStep(reader, call));
      continue;
    }
    if (call.name !== 'WebFetch') continue;
    const asked = asString(call.input['url']);
    const key = asked === undefined ? undefined : comparable(asked);
    if (asked !== undefined && key !== undefined)
      steps.push(pageStep(reader, call, asked, key));
  }

  const answered =
    result !== undefined &&
    result['subtype'] === 'success' &&
    result['is_error'] !== true;
  const cost = result?.['total_cost_usd'];
  return {
    steps,
    facts: factsOf(steps, domain),
    agentVersion: version,
    model,
    ended:
      result === undefined
        ? null
        : { answered, costUsd: typeof cost === 'number' ? cost : null },
  };
}
