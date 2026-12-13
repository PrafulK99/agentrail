import {
  SIMULATION_RENDERED_KINDS,
  type SimulationRowContent,
} from '@agentrail/contracts';

import { ValidationError } from '../../errors/index.js';
import { acpGrammar } from './acp-events.js';
import { kindOfCall } from './call-kinds.js';
import { classifyClaudeCodeEvent } from './claude-code-events.js';
import { classifyCodexEvent, codexCallTimes } from './codex-events.js';
import { cursorCallTimes, cursorGrammar } from './cursor-events.js';
import { classifyMuseCodeEvent } from './muse-code-events.js';
import { classifyOpenCodeEvent } from './opencode-events.js';
import { classifyPersonaEvent } from './persona-events.js';
import {
  configuredServersOf,
  type ConfiguredServer,
  type ProductMcpServerAt,
} from './mcp-calls.js';
import { classifyPiEvent } from './pi-events.js';

/**
 * What an agent's events mean, on the way out.
 *
 * **This is one of exactly two places that hold agent knowledge, and the only
 * one in our code.** The runner is never told which agent it is running; the
 * image knows how to launch its agent; this knows how to read what that agent
 * emitted. Nothing here is ever stored: a wrong interpretation is fixed by
 * changing this file, and every past run then reads correctly, because the
 * record is verbatim and was never rewritten.
 *
 * **`seq` is 1:1 with stored lines and is never renumbered.** A judgment cites
 * a `seq`, so one stored line is one rendered row -- even when the line holds
 * several content blocks, which the provider's API permits and which no run so
 * far has produced. The row then shows every block and takes its kind from
 * the most significant one, rather than becoming two rows whose citation would
 * be ambiguous.
 *
 * **A row shows what the event said, never the event.** Each block becomes
 * words, a call, an output, an error or a named bookkeeping event, so no
 * reader needs an agent's format. The event itself stays in the record.
 *
 * **Anything unrecognised still renders.** A trivial probe produced four kinds
 * of event and one realistic run produced eight, so a closed set of cases
 * would have silently dropped a third of a real run. An unknown shape becomes
 * a `meta` row named by its type.
 */

/**
 * The vocabulary, taken from the product this read path matches. Seven of its
 * eleven types; `mention`, `judge` and `pkg` are derived layers that need
 * catalogues we do not have, and are reported as unavailable rather than as
 * zero -- an absence we chose is not the same as an absence we observed. The
 * eleventh, `net`, is not the agent's log at all: its network proxy keeps its
 * own record, read through `/network`. Ours besides: `browser`, `mcp` and
 * `cli`, the calls one rule picks out of `tools` (`call-kinds.ts`).
 */
export const RENDERED_KINDS = SIMULATION_RENDERED_KINDS;

export type RenderedKind = (typeof RENDERED_KINDS)[number];

export type RowContent = SimulationRowContent;

export interface RenderedRow {
  /** The stored line's own position. Permanent, and never renumbered. */
  readonly seq: number;
  /** Our envelope's time. The agents do not reliably carry one themselves. */
  readonly at: string;
  readonly kind: RenderedKind;
  /** One entry for each block the line held; most lines hold one. */
  readonly content: readonly RowContent[];
}

/** One classified event, before a result is filed with its call. */
export interface ClassifiedEvent {
  readonly kind: RenderedKind;
  readonly content: readonly RowContent[];
  /**
   * Set when the line holds one streamed piece of a message or of reasoning,
   * by a grammar whose agent never prints the whole of it: the pieces next to
   * each other are one message, joined by `joinPieces`.
   */
  readonly piece?: 'message' | 'thinking';
}

export interface StoredLine {
  readonly seq: number;
  readonly at: string;
  /** What the agent emitted. `undefined` when the line was not JSON. */
  readonly event: unknown;
  /** The line verbatim, when it could not be parsed as JSON. */
  readonly raw?: string;
}

/**
 * How many rows of each kind the run holds, and which kinds we cannot capture
 * at all.
 *
 * Counted over the whole run rather than over a page or a filter, so a count
 * never moves as a reader pages or hides a type. Measured against the product
 * this matches: its hidden types still report their true totals.
 */
export interface SessionKindCount {
  readonly kind: string;
  /** How many rows of it this run holds. Null when we cannot capture it. */
  readonly count: number | null;
  /** Whether a reader sees it before touching any filter. */
  readonly inFocus: boolean;
  /** Why there is no count, present only when there is none. */
  readonly unavailable?: string;
}

export interface SessionCounts {
  /**
   * Every kind, in display order, each carrying its own count and its own
   * state. One list rather than a map of counts beside a map of reasons: a
   * caller rendering the filter row would otherwise have to merge the two and
   * hold its own copy of which kinds are focused, which is this file's
   * knowledge leaking into every client that draws a chip.
   */
  readonly kinds: readonly SessionKindCount[];
  /** In the focused view: everything a person reads by default. */
  readonly focus: number;
  /** Every row, including the bookkeeping ones. */
  readonly all: number;
}

/** What a reader sees before touching any filter. */
export const FOCUS_KINDS: readonly RenderedKind[] = [
  'msg',
  'user',
  'think',
  'tools',
  'web',
  'browser',
  'mcp',
  'cli',
];

/**
 * Absent means the focused view -- conversation, tools and errors -- which is
 * what a reader wants before touching anything. A name that is not a kind is
 * refused, and named: answering with the default rows instead reads as the
 * filter having worked.
 */
export function selectedKinds(
  raw: string | undefined,
): readonly RenderedKind[] {
  if (raw === undefined) return FOCUS_KINDS;
  const asked = new Set(raw.split(',').map((one) => one.trim()));
  const unknown = [...asked].filter(
    (one) => one.length > 0 && !RENDERED_KINDS.some((kind) => kind === one),
  );
  if (unknown.length > 0) {
    throw new ValidationError(
      `Log rows can be filtered only by these kinds: ${RENDERED_KINDS.join(', ')}. Remove any other kind.`,
    );
  }
  const known = RENDERED_KINDS.filter((kind) => asked.has(kind));
  return known.length > 0 ? known : FOCUS_KINDS;
}

/**
 * Display order, matching the product this read path matches: the focused
 * kinds first, then the ones a reader opts into.
 */
const KIND_ORDER: readonly string[] = [
  'msg',
  'user',
  'think',
  'tools',
  'web',
  'browser',
  'mcp',
  'cli',
  'pkg',
  'usage',
  'meta',
];

/**
 * A type with no events differs from a type whose capture is unavailable.
 * Each of these names why, so a reader is never left to infer that an agent
 * did nothing when in fact we recorded nothing.
 */
export const UNAVAILABLE_KINDS: Readonly<Record<string, string>> = {
  pkg: 'package activity is not derived from command output yet',
};

type Grammar = (event: unknown) => ClassifiedEvent | undefined;

/**
 * Each agent's grammar is made anew for each run it reads, and reads the
 * run's lines in order: a grammar may remember what an earlier line of the
 * same run said (Cursor's `agent acp` names a tool on the call's first line
 * only), and never what another run said.
 */
type GrammarFor = () => Grammar;

/**
 * Each agent's grammar, by the catalogue name the run froze. Chosen once per
 * run rather than tried line by line: every agent so far names its events by
 * a `type` field, and nothing stops two agents using the same one. Trying each
 * grammar in turn would read one agent's line by another's rules, and let a
 * grammar added first change how every older run reads.
 */
const GRAMMARS: Readonly<Record<string, GrammarFor>> = {
  'claude-code': () => classifyClaudeCodeEvent,
  codex: () => classifyCodexEvent,
  opencode: () => classifyOpenCodeEvent,
  cursor: cursorGrammar,
  // Kept live through the Agent Client Protocol, as Cursor is.
  antigravity: acpGrammar,
  'grok-build': acpGrammar,
  openclaw: acpGrammar,
  pi: () => classifyPiEvent,
  'muse-code': () => classifyMuseCodeEvent,
  // The do-nothing agent prints nothing, so its grammar reads no line; a
  // line on its stdout would be the image's own mistake, shown as `meta`.
  'do-nothing': () => () => undefined,
};

/**
 * What one of an agent's lines says of when one of its calls ran, by the
 * agent's own id for the call: when it started and when it completed, each
 * null where the line does not say. A row cannot carry these, as the run page
 * shows a row as it is; run truth reads them to place a call the run's proxy
 * never saw (`web-reads.ts`).
 */
export interface CallTimes {
  readonly callId: string;
  readonly startedMs: number | null;
  readonly completedMs: number | null;
}

/**
 * The agents whose web tool fetches a page on its vendor's servers, so the
 * run's proxy never sees the request, by catalogue name. Measured 2026-10-06:
 * Codex opens a page on OpenAI's side and Cursor fetches on Cursor's,
 * while Claude Code's `WebFetch` and OpenCode's `webfetch` fetch from the
 * container, through the proxy, where a request match claims what they
 * cause. The agents added on 2026-11-13 were not measured, and are not here
 * until they are.
 */
const FETCHES_ON_VENDOR_SIDE: ReadonlySet<string> = new Set([
  'codex',
  'cursor',
]);

/** Whether the agent's web tool reads a page on its vendor's servers. */
export function fetchesOnVendorSide(agent: string): boolean {
  return FETCHES_ON_VENDOR_SIDE.has(agent);
}

/**
 * Each agent's reader of its calls' times, by the catalogue name the run
 * froze, beside its grammar. Only the agents `fetchesOnVendorSide` names are
 * read, and an agent added there needs its reader here unless its rows show
 * every line of a call: without one, a call's times are only those of the
 * rows that show it. The protocol's lines name a call on rows that do not
 * show it (a first line with no input, an update), so an agent kept through
 * it takes `acpCallTimes`, as Cursor's reader does for its `agent acp` lines,
 * which give no time.
 */
const CALL_TIMES: Readonly<
  Record<string, (event: unknown) => CallTimes | undefined>
> = {
  codex: codexCallTimes,
  cursor: cursorCallTimes,
};

/** The agent's reader of its calls' times; undefined for an agent with none. */
export function callTimesReader(
  agent: string,
): ((event: unknown) => CallTimes | undefined) | undefined {
  return Object.hasOwn(CALL_TIMES, agent) ? CALL_TIMES[agent] : undefined;
}

export interface RenderOptions {
  /**
   * The agent is still writing, as it is in a live log: a streamed message
   * whose last piece may not have been written yet is left out until it has,
   * so a row is never shown before it is final.
   */
  readonly writing?: boolean;
  /**
   * Where the workspace's MCP servers are, from the run's Brand Vault
   * version, so a shell call to one is the call to that server it was
   * (`kindOfCall`). Left out for a run with no version, and by readers
   * that read calls by their own rules (judging).
   */
  readonly productMcpServerAt?: ProductMcpServerAt | undefined;
}

/**
 * `agent` is the run's catalogue name, which is never renamed. An agent with
 * no grammar here still renders: every line becomes a `meta` row named by its
 * type, as an unrecognised line of a known agent does.
 */
export function renderSession(
  lines: readonly StoredLine[],
  agent: string,
  options: RenderOptions = {},
): RenderedRow[] {
  const grammar = Object.hasOwn(GRAMMARS, agent)
    ? GRAMMARS[agent]?.()
    : undefined;
  const servers = configuredServersOf(lines);
  const classified = joinPieces(
    lines.map((line) => ({
      line,
      one: withCallKind(
        classify(line, grammar),
        servers,
        options.productMcpServerAt,
      ),
    })),
    options.writing === true,
  );

  // The kind each call was filed under, by the agent's own id for it. An
  // output names only the call it answers, and is filed with that call:
  // Claude Code's results carry no tool name, so a fetched page would
  // otherwise be `tools` while the fetch that produced it is `web`.
  const callKinds = new Map<string, RenderedKind>();
  for (const { one } of classified) {
    for (const content of one.content) {
      if (content.type === 'call' && content.callId !== undefined) {
        callKinds.set(content.callId, one.kind);
      }
    }
  }

  return classified.map(({ line, one }) => ({
    seq: line.seq,
    at: line.at,
    kind: answeredCallKind(one.content, callKinds) ?? one.kind,
    content: one.content,
  }));
}

/**
 * A row holding a call takes its kind from the call (`kindOfCall`), its
 * first when it holds several, and each call carries the name that rule
 * gives it. Only a row the grammar filed as a call (`tools` or `web`) is
 * read again: a message that quotes a tool's name is still a message.
 */
function withCallKind(
  one: ClassifiedEvent,
  servers: readonly ConfiguredServer[],
  serverAt: ProductMcpServerAt | undefined,
): ClassifiedEvent {
  if (one.kind !== 'tools' && one.kind !== 'web') return one;
  let kind: RenderedKind | undefined;
  const content = one.content.map((part) => {
    if (part.type !== 'call') return part;
    const read = kindOfCall(part, servers, serverAt);
    kind ??= read.kind;
    return read.call;
  });
  return kind === undefined ? one : { ...one, kind, content };
}

interface Classified {
  readonly line: StoredLine;
  readonly one: ClassifiedEvent;
}

/**
 * An agent that streams a message as pieces, one line each, and never prints
 * the whole of it (Cursor's `agent acp`, a few words a line) would otherwise
 * show one message as hundreds of rows, and a reader -- judging among them,
 * which takes the last `message` row as the agent's answer -- would get its
 * last few words. The pieces on lines next to each other are one message: its
 * last line's row holds the whole of it, and each earlier piece's row is a
 * `meta` row naming the step that does. Every line still has its row, so
 * `seq` stays 1:1 with stored lines.
 *
 * The last piece is known only once the line after it is written, so while
 * the agent is still writing, a message that runs to the end of the lines so
 * far is left out until it ends: a live log never shows a row that changes.
 */
function joinPieces(
  classified: readonly Classified[],
  writing: boolean,
): Classified[] {
  const joined: Classified[] = [];
  let start = 0;
  while (start < classified.length) {
    const first = classified[start];
    const piece = first?.one.piece;
    if (first === undefined || piece === undefined) {
      if (first !== undefined) joined.push(first);
      start += 1;
      continue;
    }
    let end = start;
    while (classified[end + 1]?.one.piece === piece) end += 1;
    if (writing && end === classified.length - 1) break;

    const run = classified.slice(start, end + 1);
    const last = run.at(-1) ?? first;
    const text = run
      .flatMap(({ one }) => one.content)
      .map((content) =>
        content.type === 'message' || content.type === 'thinking'
          ? content.text
          : '',
      )
      .join('');
    for (const { line } of run.slice(0, -1)) {
      joined.push({
        line,
        one: {
          kind: 'meta',
          content: [
            {
              type: 'event',
              text: `part of the ${piece} at step ${String(last.line.seq)}`,
            },
          ],
        },
      });
    }
    joined.push({
      line: last.line,
      one: {
        kind: piece === 'message' ? 'msg' : 'think',
        content: [{ type: piece, text }],
      },
    });
    start = end + 1;
  }
  return joined;
}

/** The kind of the call an output answers, when that call was recorded. */
function answeredCallKind(
  content: readonly RowContent[],
  callKinds: ReadonlyMap<string, RenderedKind>,
): RenderedKind | undefined {
  for (const one of content) {
    if (one.type === 'output' && one.callId !== undefined) {
      return callKinds.get(one.callId);
    }
  }
  return undefined;
}

export function countSession(rows: readonly RenderedRow[]): SessionCounts {
  const byKind = Object.fromEntries(
    RENDERED_KINDS.map((kind) => [kind, 0]),
  ) as Record<RenderedKind, number>;
  for (const row of rows) byKind[row.kind] += 1;

  const kinds = KIND_ORDER.map((kind): SessionKindCount => {
    const why = UNAVAILABLE_KINDS[kind];
    return why === undefined
      ? {
          kind,
          count: byKind[kind as RenderedKind],
          inFocus: FOCUS_KINDS.includes(kind as RenderedKind),
        }
      : { kind, count: null, inFocus: false, unavailable: why };
  });

  return {
    kinds,
    focus: FOCUS_KINDS.reduce((total, kind) => total + byKind[kind], 0),
    all: rows.length,
  };
}

function classify(
  line: StoredLine,
  grammar: Grammar | undefined,
): ClassifiedEvent {
  // A line that was not JSON is shown as the agent wrote it.
  if (line.raw !== undefined) {
    return { kind: 'meta', content: [{ type: 'event', text: line.raw }] };
  }

  // The image's own line, the persona's reply, is read before any agent's
  // grammar: it is the same whichever agent ran.
  return (
    classifyPersonaEvent(line.event) ??
    grammar?.(line.event) ?? {
      kind: 'meta',
      content: [{ type: 'event', text: eventType(line.event) }],
    }
  );
}

/**
 * An event no grammar knows is named by the one field every shape so far has
 * carried, rather than dropped.
 */
function eventType(event: unknown): string {
  const type =
    typeof event === 'object' && event !== null && 'type' in event
      ? (event as { type?: unknown }).type
      : undefined;
  return typeof type === 'string' ? type : 'unrecognised event';
}
