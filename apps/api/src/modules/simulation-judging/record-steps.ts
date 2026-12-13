import {
  browserPageShown,
  type BrandVaultSnapshot,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

import { bodySize } from '../../domain/body-size.js';
import { pagePath } from '../../domain/request-path.js';
import {
  readCodexSessionSearch,
  type SessionWebCall,
} from '../simulations/codex-session-search.js';
import {
  BROWSER_SERVER,
  configuredServersOf,
  mcpCallOf,
  type ConfiguredServer,
} from '../simulations/mcp-calls.js';
import { parseStream } from '../simulations/run-read-service.js';
import {
  INSTALLERS,
  journeySteps,
  packagesIn,
  segmentsOf,
  SHELL_TOOLS,
  shellWords,
} from '../simulations/journey-stages.js';
import {
  renderSession,
  type RenderedRow,
} from '../simulations/session-rendering.js';
import { fetchCallsOf, fetchedUrl } from '../simulations/web-reads.js';
import { hasUnreadWorkspaceHost } from './surfaces.js';
import type {
  JudgedRecord,
  PageShown,
  PersonAction,
  RecordStep,
  StateReadEntry,
} from './workflow-evaluation.js';

/**
 * One ordered step list from an attempt's record parts.
 * Pure: `loadRecord` reads the parts and hands their text here.
 *
 * - The agent's stream gives its commands (a shell call's script, with
 *   Codex's `bash -lc` unwrapped, one step per command of a chain), its MCP
 *   calls, and the package installs among its commands.
 * - The proxy's `network.jsonl` gives the requests: only `agent`-phase
 *   exchanges, each placed at the stream step it happened during, by time.
 *   A runner before the phased proxy (#445's) writes only connection and
 *   lookup lines with no `phase`: those are never request evidence, and the
 *   record then has no network read, so request signals read unavailable.
 * - `state-read.json` is kept by its signal's key.
 * - The final repository files, and the same paths before the agent, are
 *   read by `loadRecord` from the workspace archive and the diff.
 *
 * - A browser action is a Playwright MCP call whose printed code names the
 *   element by role, `getByRole('button', { name: 'Send' })`: the action is
 *   that accessible name, and the page is the last navigation in
 *   `browser/pages.jsonl` before the call (the user's decision, 2026-11-05).
 *   A run with no page log has no browser steps.
 *
 * Unverified until captured records of the new runtime exist; never proven
 * with hand-written ones.
 */

/**
 * The runner's envelope around one `network.jsonl` line. `phase` is absent from the earlier proxy's lines, and `event` from a
 * line that was not JSON, which the runner keeps as `raw`.
 */
const networkLineSchema = z.object({
  seq: z.number().int(),
  t: z.string(),
  phase: z.enum(['setup', 'agent', 'after']).optional(),
  event: z.object({ type: z.string() }).loose().optional(),
});

/**
 * An exchange's event: a request the proxy read, so the agent's own. Its
 * `keyPlaced` is not read: it is false on every request that needs no swap
 * (a signed API's, a browser's with the test account's cookies).
 */
const exchangeBody = {
  body: z.string().optional(),
  bodyEncoding: z.literal('base64').optional(),
};

const exchangeSchema = z.object({
  request: z.object({ method: z.string(), url: z.string(), ...exchangeBody }),
  keyPlaced: z.boolean().optional(),
  /**
   * Absent when the exchange got no response. The body is text, base64 with
   * `bodyEncoding`, or, off the product's hosts, only its size as
   * `bodyBytes` (`exchange_record.py`).
   */
  response: z
    .object({
      status: z.number().int(),
      ...exchangeBody,
      headers: z.record(z.string(), z.string()).optional(),
      bodyBytes: z.number().int().optional(),
    })
    .nullish(),
  /** When the proxy received the request; `t` is when the line was written. */
  startedAt: z.string(),
  /** The run-network address of the container that sent it; absent from an earlier proxy's lines. */
  client: z.string().optional(),
  /** A test run's proxy rule that matched the exchange (`addon.py`). */
  rule: z.string().optional(),
  /** Present exactly when `rule` is: whether its passages apply. */
  ruleApplies: z.boolean().optional(),
});

/**
 * A connection the proxy could not read, because its client pins
 * certificates: `tls_refused` for the first, `passthrough` for the rest to
 * that name. The test key's placeholder reaches the product unswapped.
 */
const undecryptedSchema = z.object({ serverName: z.string().nullable() });

/**
 * One entry of `state-read.json`: the answer, its
 * body the text that came back, or the words of what stopped the read.
 */
const stateReadSchema = z.array(
  z.union([
    z.object({
      key: z.string(),
      response: z.object({ status: z.number().int(), body: z.string() }),
    }),
    z.object({ key: z.string(), error: z.string() }),
  ]),
);

/**
 * One `simulated-user/<n>.json` file: only
 * what judging reads. A code read from the inbox is already the marker.
 */
const simulatedUserSchema = z
  .object({
    n: z.number().int(),
    at: z.string(),
    action: z.object({ kind: z.string(), url: z.string().optional() }).loose(),
  })
  .loose();

/**
 * One `browser/pages.jsonl` line: only what
 * judging reads. `url` is on navigation lines.
 */
const pageLineSchema = z
  .object({ t: z.string(), event: z.string(), url: z.string().optional() })
  .loose();

/** The page-log events that move a tab to a new address. */
const NAVIGATIONS = new Set([
  'Page.frameNavigated',
  'Page.navigatedWithinDocument',
]);

/** The element's accessible name in Playwright's role locator, quoted either way. */
const ROLE_NAME =
  /getByRole\(\s*(['"])[^'"]*\1\s*,\s*\{[^}]*?\bname:\s*(['"])((?:\\.|(?!\2).)*)\2/;

/** Each registry, in `INSTALLERS`' order. */
const INSTALLER_REGISTRIES = [
  'npm',
  'pypi',
  'pypi',
  'pypi',
  'rubygems',
  'go',
  'crates',
] as const;

/** `bash -lc` and its kin, as Codex runs every command. */
const SHELL_C = /^(?:\/bin\/)?(?:ba|z)?sh\s+-l?c\s+/;

/** A JSONL record part: either one string or streamed lines (for >512 MiB artifacts). */
export type LineSource = string | readonly string[];

function linesOf(source: LineSource): readonly string[] {
  return typeof source === 'string' ? source.split('\n') : source;
}

export interface RecordParts {
  readonly agent: string;
  /** When the agent started, after the seeds; the state read's `createdAfterRunStart`. */
  readonly startedAt: Date;
  readonly stream: LineSource;
  /** Null when the attempt stored no network part. */
  readonly network: LineSource | null;
  readonly stateRead: string | null;
  readonly files: ReadonlyMap<string, string> | null;
  readonly filesBefore: ReadonlyMap<string, string | null> | null;
  /** The text of each simulated-user file the API stored. */
  readonly simulatedUser: readonly string[];
  /** `browser/pages.jsonl`; null when the attempt stored no page log. */
  readonly browserPages: LineSource | null;
  /**
   * `browser/cdp-commands.jsonl`: the commands the agent's browser client
   * sent, with times; null when the attempt stored none.
   */
  readonly browserCommands: LineSource | null;
  /** False when the runner stored the network file incomplete (the proxy stopped early). */
  readonly networkComplete: boolean;
  readonly streamComplete?: boolean;
  /**
   * The browser container's run-network address, from `browser/address.txt`;
   * null for a run with no browser, or one stored before the runner wrote it.
   */
  readonly browserAddress: string | null;
  /**
   * Codex's session files (`rollout-*.jsonl`), where it logs what its web
   * calls returned; empty for every other agent, and for a Codex attempt
   * that stored none.
   */
  readonly codexSessions: readonly LineSource[];
}

export function recordFromParts(
  parts: RecordParts,
  snapshot?: BrandVaultSnapshot,
): JudgedRecord {
  const { lines } = parseStream(parts.stream);
  const rows = renderSession(lines, parts.agent);
  const servers = configuredServersOf(lines);
  const navigations =
    parts.browserPages === null ? [] : navigationsOf(parts.browserPages);
  const inputs =
    parts.browserCommands === null ? [] : inputTimesOf(parts.browserCommands);
  const agentSteps = journeySteps(rows).flatMap((step) =>
    streamSteps(step, navigations, callTiming(rows, inputs, step), servers),
  );
  const network = parts.network === null ? null : networkLines(parts.network);
  const requests =
    network === null
      ? []
      : requestSteps(network.lines, rows, {
          address: parts.browserAddress,
          navigated: new Set(
            navigations.map(({ url }) => withoutFragment(url)),
          ),
        });
  const networkRead =
    network !== null && network.lines.some((line) => line.phase !== undefined);
  const undecrypted = new Set(
    network === null ? [] : undecryptedHosts(network.lines),
  );
  const networkComplete = parts.networkComplete && network?.complete !== false;
  const streamComplete =
    parts.streamComplete !== false &&
    lines.length === linesOf(parts.stream).filter((line) => line !== '').length;
  const observability = observabilityOf({
    hasStream: lines.length > 0,
    streamComplete,
    networkRead,
    networkComplete,
    hasUndecrypted:
      snapshot === undefined
        ? undecrypted.size > 0
        : hasUnreadWorkspaceHost(undecrypted, snapshot),
  });
  return {
    runStartedAt: parts.startedAt,
    observability,
    // Stable: a request placed at a stream step follows that step's own.
    steps: [
      ...agentSteps.map((step, index) => ({
        ...step,
        eventId: `stream:${step.seq}:${index}`,
      })),
      ...requests,
    ].sort((a, b) => a.seq - b.seq),
    // Only the phased proxy records exchanges; an earlier one's file holds
    // none, which must not read as "the agent made no request".
    networkRead,
    networkComplete,
    undecryptedHosts: undecrypted,
    stateRead:
      parts.stateRead === null ? null : stateReadEntries(parts.stateRead),
    files: parts.files,
    filesBefore: parts.filesBefore,
    neededPerson: parts.simulatedUser.length > 0,
    personActions: personActions(parts.simulatedUser, rows),
    webFetches: webFetchesOf(rows, parts.agent, codexWebCalls(parts)),
    pagesShown: pagesShownOf(rows, servers),
  };
}

/**
 * Each page the browser itself showed: a call whose result is Playwright's
 * own showing of a page (`browserPageShown`, the attempt report check's
 * rule: a page-showing tool, not failed, one "### Page" section, no error
 * status). Whose host it is, judging reads where it is used.
 */
function pagesShownOf(
  rows: readonly RenderedRow[],
  servers: readonly ConfiguredServer[],
): PageShown[] {
  return journeySteps(rows).flatMap((step): PageShown[] => {
    if (step.tool === null || step.output === undefined) return [];
    const call = mcpCallOf(step.tool, servers);
    if (call === undefined || call.server !== BROWSER_SERVER) return [];
    // The browser's tool by Claude Code's name, whichever client called it.
    const shown = browserPageShown(
      {
        name: `mcp__${BROWSER_SERVER}__${call.tool}`,
        input: parsedInput(step.input),
      },
      { failed: step.output.failed, text: step.output.text },
    );
    if (shown === undefined) return [];
    return [
      {
        seq: step.seq,
        url: shown.url,
        title: shown.title,
        text: shown.snapshot === null ? '' : pageText(shown.snapshot),
      },
    ];
  });
}

/**
 * A snapshot node as Playwright writes it: a role, then its quoted name if
 * it has one, then its attributes (`link "Migrate a CLI tool" [ref=e9]
 * [cursor=pointer]`). Only the trailing attributes are dropped, never a
 * bracket inside the name.
 */
const SNAPSHOT_NODE = /^[a-z]+(?: "((?:[^"\\]|\\.)*)")?(?:\s*\[[^\]]*\])*$/;

/**
 * What a page showed, from its accessibility snapshot (YAML): each node's
 * name, and each text a node shows, in order, joined by " | ", with roles,
 * refs, cursors and link targets left out and a repeat of the text just
 * before it dropped (a link's name and its own text). A node is a list item
 * or a mapping's key; a mapping's value is the text the node shows
 * (`generic [ref=e25]: testing`), kept whole: one word or several, brackets
 * and all. Playwright quotes every key and value that would break YAML, so
 * a snapshot that does not parse is a defect, and throws.
 */
export function pageText(snapshot: string): string {
  const words: string[] = [];
  const push = (text: string) => {
    const trimmed = text.trim();
    if (trimmed !== '' && words.at(-1) !== trimmed) words.push(trimmed);
  };
  // A role alone (`generic`, `list`) says nothing the page showed.
  const node = (text: string) => {
    const named = SNAPSHOT_NODE.exec(text.trim());
    if (named === null) push(text);
    else push((named[1] ?? '').replace(/\\(.)/g, '$1'));
  };
  const walk = (value: unknown): void => {
    if (typeof value === 'string') node(value);
    else if (Array.isArray(value)) for (const each of value) walk(each);
    else if (typeof value === 'object' && value !== null)
      for (const [key, inner] of Object.entries(value)) {
        // `/url`, `/placeholder`: where a link goes, not what it shows.
        if (key.startsWith('/')) continue;
        node(key);
        if (typeof inner === 'string' || typeof inner === 'number')
          push(String(inner));
        else walk(inner);
      }
  };
  walk(parseYaml(snapshot) as unknown);
  return words.join(' | ');
}

/**
 * The run's rendered rows with each Codex web call's results filed as its
 * output (`withWebResults`); every other agent's rows come back as rendered.
 */
export function rowsWithWebResults(parts: RecordParts): RenderedRow[] {
  return withWebResults(
    renderSession(parseStream(parts.stream).lines, parts.agent),
    codexWebCalls(parts),
  );
}

/**
 * The rows with each Codex web call's results filed as its output, so a
 * search or an opened page reads what came back as the other agents' do:
 * Codex's stream says a search or a page happened and holds none of what
 * came back. An `open` that opened several pages names them all in its
 * output. Pure.
 */
export function withWebResults(
  rows: readonly RenderedRow[],
  results: ReadonlyMap<string, SessionWebCall>,
): RenderedRow[] {
  return rows.map((row) => {
    const outputs = row.content.flatMap((content) => {
      if (content.type !== 'call' || content.callId === undefined) return [];
      const call = results.get(content.callId);
      if (call?.results === undefined) return [];
      return [
        {
          type: 'output' as const,
          callId: content.callId,
          text: [...call.opened, call.results].join('\n'),
          failed: false,
        },
      ];
    });
    return outputs.length === 0
      ? row
      : { ...row, content: [...row.content, ...outputs] };
  });
}

/** Codex's web calls with what they returned, by the id its stream gives each. */
function codexWebCalls(parts: RecordParts): Map<string, SessionWebCall> {
  const calls = new Map<string, SessionWebCall>();
  for (const text of parts.codexSessions) {
    for (const [id, call] of readCodexSessionSearch(text)) calls.set(id, call);
  }
  return calls;
}

/**
 * Each web-fetch call's address, at its row, with the row where its batch
 * of fetches ends: the next row holding no fetch call. A bare `docs.x/page`
 * is read as https. `read` is whether the provider says it read the page.
 */
function webFetchesOf(
  rows: ReturnType<typeof renderSession>,
  agent: string,
  codexCalls: ReadonlyMap<string, SessionWebCall>,
): JudgedRecord['webFetches'] {
  return rows.flatMap((row, index) => {
    const until =
      rows.slice(index + 1).find((later) => fetchCallsOf(later).length === 0)
        ?.seq ?? null;
    return fetchCallsOf(row).flatMap(({ text, callId }) => {
      const url = fetchedUrl(text);
      if (url === null) return [];
      if (agent !== 'codex') {
        const read = answered(rows.slice(index), callId);
        return [{ seq: row.seq, url, until, read }];
      }
      // One open can read several pages while the stream names one.
      const pages = codexPagesRead(codexCalls, callId);
      return pages.length === 0
        ? [{ seq: row.seq, url, until, read: false }]
        : pages.map((page) => ({ seq: row.seq, url: page, until, read: true }));
    });
  });
}

/**
 * The pages a Codex open read: each one its session file shows the open's
 * source for, `Source: open({"ref_id":"<url>",…})`, once. One open can read
 * several pages while its stream names the first (p4-codex: three). Its
 * stream says nothing of what came back; a failed open prints the error
 * instead (`http 404 Not Found`: Azure serves no Codex web tool, local run
 * 01a1e5c4-ae92), and a call the session file does not hold proves nothing.
 */
function codexPagesRead(
  calls: ReadonlyMap<string, SessionWebCall>,
  callId: string | undefined,
): string[] {
  const results = callId === undefined ? undefined : calls.get(callId)?.results;
  if (results === undefined) return [];
  const pages = [...results.matchAll(OPEN_SOURCE)].flatMap(([, quoted]) => {
    const opened = z.string().parse(JSON.parse(quoted ?? ''));
    return URL.canParse(opened) ? [withoutFragment(new URL(opened))] : [];
  });
  return [...new Set(pages)];
}

/** The address in an open's source line, as the JSON string Codex printed. */
const OPEN_SOURCE = /Source: open\(\{"ref_id":("(?:[^"\\]|\\.)*")/g;

/** Another agent's fetch read the page when its output came back without failing. */
function answered(
  rows: ReturnType<typeof renderSession>,
  callId: string | undefined,
): boolean {
  if (callId === undefined) return false;
  const output = rows
    .flatMap((row) => row.content)
    .find((content) => content.type === 'output' && content.callId === callId);
  return output?.type === 'output' && !output.failed;
}

/** An address without its `#fragment`, as two reads of one page compare. */
export function withoutFragment(url: URL): string {
  const copy = new URL(url);
  copy.hash = '';
  return copy.href;
}

/**
 * The reads that got an answer. A read that got none is left out, so its
 * signal reads unavailable, as a read that never ran does.
 */
function stateReadEntries(text: string): StateReadEntry[] {
  return stateReadSchema
    .parse(JSON.parse(text))
    .flatMap((entry): StateReadEntry[] =>
      'error' in entry
        ? []
        : [
            {
              key: entry.key,
              response: {
                status: entry.response.status,
                body: bodyOf(entry.response.body),
              },
            },
          ],
    );
}

/**
 * The body as assertions read it: parsed JSON, or the text itself when the
 * product answered with something else, which no JSON field assertion holds
 * on.
 */
function bodyOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return text;
    throw error;
  }
}

/** Each simulated-user action, in the order chosen, at the stream step it happened during. */
function personActions(
  files: readonly string[],
  rows: readonly { readonly seq: number; readonly at: string }[],
): PersonAction[] {
  return files
    .map((text) => simulatedUserSchema.parse(JSON.parse(text)))
    .sort((a, b) => a.n - b.n)
    .map((file) => ({
      seq: stepAt(rows, Date.parse(file.at)),
      kind: file.action.kind,
      url: file.action.url ?? null,
    }));
}

/** The last stream step that began at or before a time; 0 before the first. */
function stepAt(
  rows: readonly { readonly seq: number; readonly at: string }[],
  at: number,
): number {
  return rows.findLast((row) => Date.parse(row.at) <= at)?.seq ?? 0;
}

interface Navigation {
  readonly at: number;
  readonly url: URL;
}

/** The page log's navigations, in the order written. */
function navigationsOf(text: LineSource): Navigation[] {
  return linesOf(text)
    .filter((line) => line.trim() !== '')
    .map((line) => pageLineSchema.parse(JSON.parse(line)))
    .flatMap((line) =>
      NAVIGATIONS.has(line.event) &&
      line.url !== undefined &&
      URL.canParse(line.url)
        ? [{ at: Date.parse(line.t), url: new URL(line.url) }]
        : [],
    );
}

/** When a browser call acted, and when its answer came back. */
interface CallTiming {
  readonly actedAt: number;
  readonly answeredAt: number;
  /** Whether the browser client logged an input for this call. */
  readonly inputLogged: boolean;
}

/**
 * A call's own stream line can be written after the call ran (Claude Code
 * wrote a Playwright click's line once the click had navigated), so the line
 * does not say when the call acted. It acted after the line before it; the
 * first input the browser client sent after that (`Input.*` in the CDP
 * command log) is the action itself. A page that changed while the agent was
 * thinking is before that input, so it counts as the page acted on; the
 * click's own navigation comes after. With no input logged, the line before
 * the call is the latest moment it can have begun.
 */
function callTiming(
  rows: readonly { readonly seq: number; readonly at: string }[],
  inputs: readonly number[],
  step: ReturnType<typeof journeySteps>[number],
): CallTiming {
  const before = rows.findLast((row) => row.seq < step.seq);
  const began =
    before === undefined ? Number.NEGATIVE_INFINITY : Date.parse(before.at);
  const answer =
    step.output === undefined
      ? undefined
      : rows.find((row) => row.seq === step.output?.seq);
  const answeredAt =
    answer === undefined ? Number.POSITIVE_INFINITY : Date.parse(answer.at);
  const input = inputs.find((at) => at > began && at <= answeredAt);
  return {
    actedAt: input ?? began,
    answeredAt,
    inputLogged: input !== undefined,
  };
}

const commandLineSchema = z
  .object({ t: z.string(), method: z.string() })
  .loose();

/** The times of the browser client's input commands, in order. */
function inputTimesOf(text: LineSource): number[] {
  return linesOf(text)
    .filter((line) => line.trim() !== '')
    .map((line) => commandLineSchema.parse(JSON.parse(line)))
    .flatMap((line) =>
      line.method.startsWith('Input.') ? [Date.parse(line.t)] : [],
    )
    .sort((a, b) => a - b);
}

/**
 * The browser action a Playwright MCP call took, on the page of the last
 * navigation at or before it acted. A call that succeeded prints its code:
 * the action is the accessible name that code clicked or typed into. A call
 * that errored prints no code. When the record shows it took effect (the
 * browser logged its input, and the tab then went where the element points,
 * before the call's answer, as a click that timed out waiting for its
 * navigation does), it is that action, named from the call's
 * own `element` text less the element's role, which the error's call log
 * shows. Otherwise it is an attempt that did not succeed, named by its
 * `element` text, so where a run stopped can name it. None when the call
 * names no element, or no page was open.
 */
function browserStep(
  step: ReturnType<typeof journeySteps>[number],
  navigations: readonly Navigation[],
  timing: CallTiming,
): RecordStep[] {
  const page = navigations.findLast(
    (navigation) => navigation.at <= timing.actedAt,
  );
  const host = page === undefined ? null : hostOf(page.url.href);
  if (page === undefined || host === null) return [];
  const on = (action: string, succeeded: boolean | null): RecordStep[] => [
    {
      kind: 'browser',
      seq: step.seq,
      host,
      // Its query kept: `?view=agent-tools` is another page.
      path: pagePath(page.url),
      action,
      succeeded,
    },
  ];
  if (step.output?.failed !== true) {
    const name = ROLE_NAME.exec(step.output?.text ?? '')?.[3];
    if (name === undefined) return [];
    return on(
      name.replace(/\\(.)/g, '$1'),
      step.output === undefined ? null : true,
    );
  }
  const element = elementOf(step.input);
  if (element === undefined) return [];
  const target = targetOf(step.output.text, page.url);
  // Its own effect only: the browser logged this call's input, and the tab
  // then went where the element points. A refresh or another navigation
  // while the call waited proves nothing (review).
  const tookEffect =
    timing.inputLogged &&
    target !== undefined &&
    navigations.some(
      (navigation) =>
        navigation.at > timing.actedAt &&
        navigation.at <= timing.answeredAt &&
        navigation.url.host === target.host &&
        navigation.url.pathname === target.pathname,
    );
  return tookEffect
    ? on(withoutRole(element, step.output.text), true)
    : on(element, false);
}

/**
 * Where the element the call resolved points, from the call log's
 * `locator resolved to <a href="…">`, against the page it was on.
 */
function targetOf(callLog: string, page: URL): URL | undefined {
  const href = /locator resolved to <a\b[^>]*\bhref="([^"]+)"/i.exec(
    callLog,
  )?.[1];
  if (href === undefined) return undefined;
  try {
    return new URL(href, page);
  } catch (error: unknown) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

/** The roles an element's tag gives, as the call log prints the element. */
const TAG_ROLES: Readonly<Record<string, string>> = {
  a: 'link',
  button: 'button',
};

/**
 * The element's name from the agent's description: "Instance Types link" on
 * an `<a>` is the link named "Instance Types". The role comes from the call
 * log's resolved element, never guessed from the words.
 */
function withoutRole(element: string, callLog: string): string {
  const tag = /locator resolved to <([a-z]+)/i.exec(callLog)?.[1];
  const role = tag === undefined ? undefined : TAG_ROLES[tag.toLowerCase()];
  if (role === undefined) return element;
  const suffix = ` ${role}`;
  return element.toLowerCase().endsWith(suffix)
    ? element.slice(0, -suffix.length).trim()
    : element;
}

/**
 * The element a Playwright MCP call names in its own words: `element`. The
 * rendered call carries its input as the JSON text the agent sent.
 */
function elementOf(input: unknown): string | undefined {
  const value = typeof input === 'string' ? parsedInput(input) : input;
  if (typeof value !== 'object' || value === null || !('element' in value))
    return undefined;
  const { element } = value;
  return typeof element === 'string' && element.trim() !== ''
    ? element.trim()
    : undefined;
}

function parsedInput(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/**
 * Each command's own result, where the call's result gives it: one command
 * has the call's; an `&&` chain that succeeded ran every command, each
 * succeeding. Otherwise (`npm test || true`, a failed `&&` chain, `;`, a
 * pipe) the call's result is not any one command's, so null.
 */
function commandResult(
  step: ReturnType<typeof journeySteps>[number],
  commands: number,
  andOnly: boolean,
): boolean | null {
  if (step.output === undefined) return null;
  const succeeded = !step.output.failed;
  if (commands === 1) return succeeded;
  return andOnly && succeeded ? true : null;
}

function streamSteps(
  step: ReturnType<typeof journeySteps>[number],
  navigations: readonly Navigation[],
  timing: CallTiming,
  servers: readonly ConfiguredServer[],
): RecordStep[] {
  if (step.tool === null) return [];
  const mcp = mcpCallOf(step.tool, servers);
  if (mcp !== undefined) {
    return [
      {
        kind: 'mcp_call',
        seq: step.seq,
        server: mcp.server,
        tool: mcp.tool,
        succeeded:
          step.output === undefined
            ? null
            : !step.output.failed && mcpFailure(step.output.text) === undefined,
      },
      ...browserStep(step, navigations, timing),
    ];
  }
  if (!SHELL_TOOLS.has(step.tool.toLowerCase())) return [];
  const script = unquote(step.input.replace(SHELL_C, ''));
  const { segments, andOnly, piped } = segmentsOf(script);
  const succeeded = commandResult(step, segments.length, andOnly);
  const pipedInstaller =
    piped &&
    segments.length === 2 &&
    /^(?:curl|wget)\b.+?\|\s*(?:\/bin\/)?(?:ba|z)?sh(?:\s+[-\w]+)*\s*$/.test(
      script,
    );

  // The shell exits with echo's status. Read the status it actually printed
  // for the preceding command, and never apply it to another segment.
  const printedStatus =
    step.output?.failed === false &&
    /;\s*echo\s+["']?\$\?["']?\s*$/.test(script) &&
    segments.length === 2
      ? /(?:^|\n)([0-9]{1,3})\s*$/.exec(step.output.text)?.[1]
      : undefined;
  return segments.flatMap((segment, index): RecordStep[] => {
    const segmentSucceeded =
      index === 0 && printedStatus !== undefined && Number(printedStatus) <= 255
        ? Number(printedStatus) === 0
        : pipedInstaller && index === 1 && step.output !== undefined
          ? !step.output.failed
          : succeeded;
    const [binary, ...args] = shellWords(segment.replace(/^do\s+/u, ''));
    if (binary === undefined) return [];
    const command: RecordStep = {
      kind: 'command',
      seq: step.seq,
      binary,
      args,
      shellScript: script,
      output: step.output?.text ?? null,
      succeeded: segmentSucceeded,
    };
    const installs = INSTALLERS.flatMap((installer, index) => {
      const found = installer.exec(segment)?.[1];
      const registry = INSTALLER_REGISTRIES[index];
      return found === undefined || registry === undefined
        ? []
        : packagesIn(found).map((name): RecordStep => ({
            kind: 'package_install',
            seq: step.seq,
            registry,
            package: name,
            succeeded: segmentSucceeded,
          }));
    });
    return [command, ...installs];
  });
}

type NetworkLine = z.infer<typeof networkLineSchema>;

function networkLines(network: LineSource): {
  readonly lines: NetworkLine[];
  readonly complete: boolean;
} {
  const lines: NetworkLine[] = [];
  let complete = true;
  const raw = linesOf(network);
  for (const [index, line] of raw.entries()) {
    if (line.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      if (!(error instanceof SyntaxError) || index !== raw.length - 1)
        throw error;
      complete = false;
      continue;
    }
    lines.push(networkLineSchema.parse(value));
  }
  return { lines, complete };
}

/** The server names of the agent's connections the proxy could not read. */
function undecryptedHosts(network: readonly NetworkLine[]): string[] {
  return network.flatMap((line) => {
    if (
      line.phase !== 'agent' ||
      (line.event?.type !== 'passthrough' && line.event?.type !== 'tls_refused')
    ) {
      return [];
    }
    const name = undecryptedSchema.parse(line.event).serverName;
    return name === null ? [] : [name.toLowerCase()];
  });
}

/**
 * Each agent-phase exchange, at the last stream step that began before the
 * proxy received it: a slow response is logged after later steps began.
 */
function requestSteps(
  network: readonly NetworkLine[],
  rows: readonly { readonly seq: number; readonly at: string }[],
  browser: {
    readonly address: string | null;
    /** The addresses the browser's main frame navigated to, without fragments. */
    readonly navigated: ReadonlySet<string>;
  },
): RecordStep[] {
  return network.flatMap((line, index): RecordStep[] => {
    if (line.phase !== 'agent' || line.event?.type !== 'exchange') return [];
    const step = exchangeToRequestStep(line, index, rows, browser);
    return step === null ? [] : [step];
  });
}

function observabilityOf(state: {
  readonly hasStream: boolean;
  readonly streamComplete: boolean;
  readonly networkRead: boolean;
  readonly networkComplete: boolean;
  readonly hasUndecrypted: boolean;
}): NonNullable<JudgedRecord['observability']> {
  if (!state.hasStream && !state.networkRead) return 'unobservable';
  if (!state.streamComplete || !state.hasStream) return 'partial_stream';
  if (!state.networkRead || !state.networkComplete || state.hasUndecrypted)
    return 'partial_network';
  return 'complete';
}

function browserKindOf(
  client: string | undefined,
  address: string,
  browser: {
    readonly address: string | null;
    readonly navigated: ReadonlySet<string>;
  },
): 'page_load' | 'subresource' | null {
  if (browser.address === null || client !== browser.address) return null;
  return browser.navigated.has(address) ? 'page_load' : 'subresource';
}

function exchangeToRequestStep(
  line: NetworkLine,
  index: number,
  rows: readonly { readonly seq: number; readonly at: string }[],
  browser: {
    readonly address: string | null;
    readonly navigated: ReadonlySet<string>;
  },
): RecordStep | null {
  const exchange = exchangeSchema.parse(line.event);
  if (!URL.canParse(exchange.request.url)) return null;
  const url = new URL(exchange.request.url);
  const host = hostOf(exchange.request.url);
  if (host === null) return null;
  const address = withoutFragment(url);
  const response = exchange.response ?? null;
  const mcp = readNetworkMcp(exchange, url.pathname);
  const allowsPost =
    response?.headers?.['allow']
      ?.split(',')
      .some((method) => method.trim().toUpperCase() === 'POST') === true;
  const contentType = response?.headers?.['content-type'] ?? null;
  return {
    kind: 'request',
    eventId: `network:${line.seq}:${index}`,
    ...(mcp === undefined ? {} : { mcp }),
    allowsPost,
    ...(exchange.keyPlaced === undefined
      ? {}
      : { keyPlaced: exchange.keyPlaced }),
    ...(contentType === null ? {} : { contentType }),
    seq: stepAt(rows, Date.parse(exchange.startedAt)),
    method: exchange.request.method,
    host,
    path: url.pathname,
    status: response?.status ?? null,
    output: response === null ? null : exchangeText(response),
    url: address,
    receivedBytes: response === null ? null : bodySize(response),
    browser: browserKindOf(exchange.client, address, browser),
    ...(exchange.rule === undefined
      ? {}
      : {
          rule: {
            id: exchange.rule,
            url: exchange.request.url,
            applies: exchange.ruleApplies === true,
          },
        }),
  };
}

function unquote(word: string): string {
  return word.replace(/^(['"])([\s\S]*)\1$/, '$2');
}

type ExchangeBody = {
  readonly body?: string | undefined;
  readonly bodyEncoding?: 'base64' | undefined;
};

function exchangeText(value: ExchangeBody): string | null {
  if (value.body === undefined) return null;
  return value.bodyEncoding === 'base64'
    ? Buffer.from(value.body, 'base64').toString('utf8')
    : value.body;
}

const mcpRequest = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.enum(['initialize', 'tools/list', 'tools/call']),
  params: z.object({ name: z.string().optional() }).optional(),
});

const mcpReply = z.object({
  isError: z.boolean().optional(),
  error: z
    .object({ code: z.union([z.string(), z.number()]).optional() })
    .optional(),
  result: z.object({ isError: z.boolean().optional() }).optional(),
});

function readNetworkMcp(
  exchange: z.infer<typeof exchangeSchema>,
  path: string,
) {
  if (
    exchange.request.method.toUpperCase() !== 'POST' ||
    !/\/mcp\/?$/.test(path)
  )
    return undefined;
  const call = mcpRequest.safeParse(
    bodyOf(exchangeText(exchange.request) ?? ''),
  );
  if (!call.success) return undefined;
  const text =
    exchange.response == null ? '' : (exchangeText(exchange.response) ?? '');
  const failure = mcpFailure(text);
  const code = failure?.success === true ? failure.data.error?.code : undefined;
  return {
    method: call.data.method,
    tool:
      call.data.method === 'tools/call'
        ? (call.data.params?.name ?? null)
        : null,
    failed: failure !== undefined,
    errorCode: code === undefined ? null : String(code),
  };
}

function mcpFailure(text: string) {
  const replies = [
    text,
    ...[...text.matchAll(/^data: *(.+)$/gm)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  ];
  return replies
    .map((reply) => mcpReply.safeParse(bodyOf(reply)))
    .find(
      (reply) =>
        reply.success &&
        (reply.data.error !== undefined ||
          reply.data.result?.isError === true ||
          reply.data.isError === true),
    );
}
