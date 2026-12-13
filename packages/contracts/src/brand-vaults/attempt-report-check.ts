/**
 * What an attempt's report must be before it is taken (brand discovery, the
 * sandbox runner and recording LLD 4.9). The agent says what it did; the
 * record says what happened. A report is taken only when every event it
 * cites -- a step's, and any other `{ file, seq }` anywhere in it (an
 * exploring report's sections, a job's outcome, the event that ended it) --
 * is in the record, from the agent's own time, and on the product's hosts,
 * when each literal field's words are in the event it cites, and when an
 * outcome that cites a request cites one the product accepted. A report
 * with steps needs one unless it ends not made, and a report with an
 * `endedEvent` that ends stopped or not made must cite it.
 *
 * One pure function, run twice: by the recorder inside the sandbox when the
 * agent calls its `report` tool (the agent is told what was wrong and may
 * report again), and by the API when the report arrives. It imports only
 * the shared site rule (`../site.js`), so the image runs the same bytes as
 * the API: the record's files come in as text, the results list as an
 * argument (the schemas own the list; this file only reads it).
 *
 * The cited-event files, and how each line is found and timed:
 * - `stream`: the runner's envelope `seq`. Every line is the agent's.
 * - `network`: the envelope `seq`; its `phase` must be `agent`, and an
 *   exchange's request host one of the product's.
 * - `pages`: the page log's own `seq`; its `t` must fall between the agent's
 *   start and end, and its `url`, when it has one, be on a product host.
 * - `cdp`: the command log's own `seq`; its `t` inside the same window.
 */

import { hostOf } from '../site.js';

export type AttemptReportCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly problems: readonly string[] };

export interface AttemptRecordText {
  /** `stream.jsonl`, `network.jsonl`, `browser/pages.jsonl`, `browser/cdp-commands.jsonl` as they stand. */
  readonly stream: string;
  readonly network: string;
  readonly pages: string;
  readonly cdp: string;
  /** When the agent was started and when it ended (or now, while it runs). */
  readonly agentStartedAt: string;
  readonly agentEndedAt: string;
  /** Each a host, `*` for any, or `*.example.com` for it and its subdomains. */
  readonly productHosts: readonly string[];
  /**
   * `field` and `event` are paths into the report; a segment ending in `[]`
   * goes through a list, one ending in `[0]` takes that one element, and a
   * field pairs with the event at the same list positions:
   * `{ field: 'steps[].found.path', event: 'steps[].event' }`.
   */
  readonly literalFields: readonly {
    readonly field: string;
    readonly event: string;
  }[];
  /**
   * What an outcome may cite, when the task's surface decides it: record
   * files, and `browser_result` for a stream line that is the browser's own
   * showing of a product page (a page-showing tool's result: see
   * `isBrowserResult`), never the agent's own words; absent for any.
   */
  readonly outcomeFiles?: readonly string[];
  /**
   * The steps are listed in the order they were taken: within one record
   * file, no step cites a line before an earlier step's. A job's report
   * (explore-attempts LLD §6.5); absent for a kind whose steps may cite
   * lines out of order (getting in's network lines come in the order
   * responses finished).
   */
  readonly stepsInOrder?: boolean;
}

const FILES = ['stream', 'network', 'pages', 'cdp'] as const;
type CitedFile = (typeof FILES)[number];

interface Line {
  readonly text: string;
  readonly value: Record<string, unknown>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Each line of a record file by its `seq`; a line that is not JSON has none. */
function linesBySeq(text: string): Map<number, Line> {
  const found = new Map<number, Line>();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      // A torn last line, written as the agent was stopped, cites nothing.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (isObject(value) && typeof value.seq === 'number')
      found.set(value.seq, { text: line, value });
  }
  return found;
}

/** The response status of a network line, when it has one. */
function statusOf(value: Record<string, unknown>): number | undefined {
  const event = value.event;
  const response = isObject(event) ? event.response : undefined;
  return isObject(response) && typeof response.status === 'number'
    ? response.status
    : undefined;
}

/**
 * The browser's tools whose result shows the page as the product rendered
 * it (Claude Code names them `mcp__playwright__<tool>`). A script's return
 * value (`browser_evaluate`, `browser_run_code`) and a typing tool's echo
 * (`browser_type`, `browser_fill_form`, …) hold the agent's own text, so
 * they are not here (parent's ruling, 2026-11-21).
 */
const PAGE_SHOWING_TOOLS = new Set(
  [
    'browser_snapshot',
    'browser_navigate',
    'browser_navigate_back',
    'browser_click',
    'browser_hover',
    'browser_wait_for',
    'browser_tabs',
  ].map((tool) => `mcp__playwright__${tool}`),
);

/** A tool result part of a stream line: the call it answers and what it holds. */
interface ToolResult {
  readonly callId: string;
  readonly failed: boolean;
  readonly text: string;
}

/**
 * Whether a stream line is the browser's own showing of a product page: a
 * tool result, not marked failed, answering a call the agent made to one of
 * the page-showing tools, whose own "### Page" section shows a product
 * host and no HTTP status of 400 or more (a page the product refused is
 * not its answer). A wait counts only in its `text` form, which
 * succeeds once the page shows the text; `textGone` and a bare time would
 * echo words the page never showed. Tabs count only as a new tab opened
 * on a URL, the one action that makes Playwright write its "### Page";
 * list, select and close write none, so a "### Page" in their result is
 * someone's words. The agent's own words, a shell that
 * printed a saved snapshot, a script's value and a typed text's echo are
 * not (parent's rulings, 2026-11-21).
 */
function isBrowserResult(
  line: Line,
  stream: Map<number, Line>,
  productHosts: readonly string[],
): boolean {
  const results = toolResultsOf(line.value);
  if (results.length === 0) return false;
  const calls = new Map<string, { name: string; input: unknown }>();
  for (const { value } of stream.values())
    for (const call of toolCallsOf(value)) calls.set(call.id, call);
  return results.every(({ callId, failed, text }) => {
    const call = calls.get(callId);
    if (call === undefined) return false;
    const shown = browserPageShown(call, { failed, text });
    return (
      shown !== undefined &&
      isProductHost(productHosts, urlHost(shown.url), pathOf(shown.url))
    );
  });
}

/** A page as the browser itself showed it: Playwright's own words, never the agent's. */
export interface BrowserPageShown {
  readonly url: string;
  /** The "- Page Title:" line; null when Playwright wrote none. */
  readonly title: string | null;
  /** The snapshot's YAML, when the result carries one inline; null otherwise. */
  readonly snapshot: string | null;
}

/**
 * The page a browser tool's result shows, when it is the browser's own
 * showing of a page by the rules above: a page-showing tool, not failed, a
 * wait only for shown text, a tab only opened on a URL, and one "### Page"
 * section with no isolated context and no status of 400 or more. Whose host
 * it is is the caller's to check. Shared with judging, which shows the page
 * to the done judgement (workflows LLD, D16).
 *
 * The URL and status are read only from Playwright's own "### Page"
 * section, so words on the page itself (inside the snapshot) can neither
 * stand in for its URL nor hide its status. Playwright writes that section
 * as "- Page URL: <url>" first, then "- HTTP status: <n>" only when the
 * status is outside 200–299 (`renderTabMarkdown` in playwright-core). A tab
 * in an isolated context counts for nothing: its name is the agent's own
 * words, printed raw as "- Isolated context:" before the status line, so it
 * could start a section that carries the status off.
 */
export function browserPageShown(
  call: { readonly name: string; readonly input: unknown },
  result: { readonly failed: boolean; readonly text: string },
): BrowserPageShown | undefined {
  if (!PAGE_SHOWING_TOOLS.has(call.name) || result.failed) return undefined;
  if (call.name === WAIT_FOR && !waitsForShownText(call.input))
    return undefined;
  if (call.name === TABS && !opensTabOnUrl(call.input)) return undefined;
  const page = pageSectionOf(result.text);
  if (page === undefined) return undefined;
  const url = /^- Page URL: (\S+)$/u.exec(page[0] ?? '')?.[1];
  if (url === undefined) return undefined;
  const fine = page.every((line) => {
    if (line.startsWith(ISOLATED_CONTEXT)) return false;
    const status = /^- HTTP status: (\d+)/u.exec(line)?.[1];
    return status === undefined || Number(status) < 400;
  });
  if (!fine) return undefined;
  const title =
    page
      .map((line) => /^- Page Title: (.*)$/u.exec(line)?.[1])
      .find((one) => one !== undefined) ?? null;
  return { url, title, snapshot: snapshotOf(result.text) };
}

/**
 * The YAML of a result's one "### Snapshot" section, when it is inline. Read
 * from the sections as "### Page" is: words Playwright quotes raw could start
 * a section, so a result with two counts for no snapshot.
 */
function snapshotOf(text: string): string | null {
  const sections = sectionsOf(text).filter(({ name }) => name === 'Snapshot');
  const [only] = sections;
  if (sections.length !== 1 || only === undefined) return null;
  const body = only.lines.join('\n');
  const fenced = /^```yaml\n([\s\S]*?)\n```/u.exec(body);
  return fenced?.[1] ?? null;
}

const WAIT_FOR = 'mcp__playwright__browser_wait_for';
const TABS = 'mcp__playwright__browser_tabs';

/** A wait for text the page shows: `text` set, and no `textGone`. */
function waitsForShownText(input: unknown): boolean {
  return (
    isObject(input) &&
    typeof input.text === 'string' &&
    input.text !== '' &&
    input.textGone === undefined
  );
}

/** A new tab opened on a URL: `action` "new" with a `url`. */
function opensTabOnUrl(input: unknown): boolean {
  return (
    isObject(input) &&
    input.action === 'new' &&
    typeof input.url === 'string' &&
    input.url !== ''
  );
}

const ISOLATED_CONTEXT = '- Isolated context:';

/**
 * The lines of a result's "### Page" section, when it has exactly one.
 * Sections start at a line beginning "### ", split at a real line break
 * only: a page title holding a line separator (U+2028) must not start a
 * section that carries off the header's "- HTTP status:" line, as a
 * regex's `^` with the `m` flag would. Playwright writes one "Page" per
 * result; words it quotes raw (the agent's own wait text in "Result", a
 * page's dialog message in "Modal state") can write another, and which is
 * Playwright's can't be told, so a result with two counts for nothing.
 */
function pageSectionOf(text: string): string[] | undefined {
  const pages = sectionsOf(text).filter(({ name }) => name === 'Page');
  return pages.length === 1 ? pages[0]?.lines : undefined;
}

/** A result's sections, each started by a line beginning "### ", split at real line breaks only. */
function sectionsOf(text: string): { name: string; lines: string[] }[] {
  const sections: { name: string; lines: string[] }[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('### '))
      sections.push({ name: line.slice('### '.length), lines: [] });
    else sections.at(-1)?.lines.push(line);
  }
  return sections;
}

/** The tool calls an assistant line of the stream makes. */
function toolCallsOf(
  value: Record<string, unknown>,
): { readonly id: string; readonly name: string; readonly input: unknown }[] {
  const event = value.event;
  const message = isObject(event) ? event.message : undefined;
  const content = isObject(message) ? message.content : undefined;
  if (!isObject(event) || event.type !== 'assistant' || !Array.isArray(content))
    return [];
  return (content as unknown[]).flatMap((part) =>
    isObject(part) &&
    part.type === 'tool_use' &&
    typeof part.id === 'string' &&
    typeof part.name === 'string'
      ? [{ id: part.id, name: part.name, input: part.input }]
      : [],
  );
}

/** A tool result's words: a string, or its text blocks joined. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[])
    .flatMap((block) =>
      isObject(block) && typeof block.text === 'string' ? [block.text] : [],
    )
    .join('\n');
}

/** The tool results a user line of the stream holds. */
function toolResultsOf(value: Record<string, unknown>): ToolResult[] {
  const event = value.event;
  const message = isObject(event) ? event.message : undefined;
  const content = isObject(message) ? message.content : undefined;
  if (!isObject(event) || event.type !== 'user' || !Array.isArray(content))
    return [];
  return (content as unknown[]).flatMap((part) =>
    isObject(part) &&
    part.type === 'tool_result' &&
    typeof part.tool_use_id === 'string'
      ? [
          {
            callId: part.tool_use_id,
            failed: part.is_error === true,
            text: resultText(part.content),
          },
        ]
      : [],
  );
}

/** How an outcome kind reads in a refusal. */
const OUTCOME_KIND_WORDS: Record<string, string> = {
  network: 'a network line (a request it accepted)',
  pages: 'a pages line (a page it showed)',
  browser_result:
    "the browser's own showing of the page in the stream (a snapshot, navigate, navigate-back, click, hover, new-tab-on-a-URL, or wait-for-text result: not failed, with its Page URL on the product's hosts and no error status)",
  stream: 'a stream line',
  cdp: 'a cdp line',
};

/**
 * An outcome is the product's answer: a request it refused is not one
 * (explore-attempts LLD §6.5). Checked here, so the agent is told and a
 * located report taken earlier stands.
 */
function outcomeProblems(
  event: Record<string, unknown>,
  line: Line,
  outcomeFiles: readonly string[] | undefined,
  stream: Map<number, Line>,
  productHosts: readonly string[],
): string[] {
  const allowed =
    outcomeFiles === undefined ||
    outcomeFiles.some((file) => file === event.file) ||
    (event.file === 'stream' &&
      outcomeFiles.includes('browser_result') &&
      isBrowserResult(line, stream, productHosts));
  if (!allowed)
    return [
      `outcome.event cites ${String(event.file)} line ${String(event.seq)}, but on this surface an outcome is the product's answer, never your own words: cite ${outcomeFiles.map((one) => OUTCOME_KIND_WORDS[one] ?? one).join(', or ')}`,
    ];
  if (event.file !== 'network') return [];
  const status = statusOf(line.value);
  if (status !== undefined && status >= 200 && status < 400) return [];
  return [
    `outcome.event cites network line ${String(event.seq)}, which the product answered with ${status === undefined ? 'no status' : `status ${String(status)}`}: an outcome is a request the product accepted (2xx or 3xx)`,
  ];
}

/**
 * Whether an address is the product's: an entry naming its host, `*` for
 * any, `*.useagentrail.example` for that domain and every host under it, or
 * `github.com/acme/tool` for that exact host and only the paths under that
 * prefix (a product that lives under a path on a host it shares, where
 * `github.com/other` is someone else's). A path-scoped entry admits nothing
 * when the path is not known. The host is read by `hostOf` (any case, no
 * port, no trailing dot). The one rule, read by this check, by each kind's
 * own and by the discovery recorder's keys stop; the recording proxy's
 * Python twin keeps its host-only entries in step
 * (test/fixtures/product-hosts.json).
 */
export function isProductHost(
  productHosts: readonly string[],
  host: string | undefined,
  path: string | undefined,
): boolean {
  // `*` admits any line, one with no host included, as the check always has.
  if (productHosts.includes('*')) return true;
  const name = host === undefined ? null : hostOf(host);
  if (name === null) return false;
  // A path is compared without its query or fragment: /acme/tool?tab=x is
  // under /acme/tool.
  const bare = path?.split(/[?#]/u)[0];
  return productHosts.some((entry) => {
    const one = entry.toLowerCase();
    const slash = entry.indexOf('/');
    if (slash !== -1) {
      // A host is any case; a path is as written.
      const prefix = entry.slice(slash).replace(/\/+$/u, '');
      return (
        one.slice(0, slash) === name &&
        bare !== undefined &&
        (prefix === '' || bare === prefix || bare.startsWith(`${prefix}/`))
      );
    }
    if (one === name) return true;
    if (!one.startsWith('*.')) return false;
    const domain = one.slice(2);
    return name === domain || name.endsWith(`.${domain}`);
  });
}

function pathOf(url: unknown): string | undefined {
  return typeof url === 'string' && URL.canParse(url)
    ? new URL(url).pathname
    : undefined;
}

function urlHost(url: unknown): string | undefined {
  return typeof url === 'string' && URL.canParse(url)
    ? new URL(url).hostname.toLowerCase()
    : undefined;
}

/** Every value at `path`, with the list positions it was reached through. */
function valuesAt(
  root: unknown,
  path: string,
): { readonly at: readonly number[]; readonly value: unknown }[] {
  let found: { at: number[]; value: unknown }[] = [{ at: [], value: root }];
  for (const segment of path.split('.')) {
    const list = segment.endsWith('[]');
    // `args[0]`: one element, which adds no list position to pair by.
    const element = /^(.+)\[(\d+)\]$/u.exec(segment);
    const name = list ? segment.slice(0, -2) : (element?.[1] ?? segment);
    const next: { at: number[]; value: unknown }[] = [];
    for (const { at, value } of found) {
      if (!isObject(value)) continue;
      const child = value[name];
      if (element !== null) {
        if (Array.isArray(child))
          next.push({ at, value: child[Number(element[2])] });
      } else if (!list) next.push({ at, value: child });
      else if (Array.isArray(child))
        child.forEach((item: unknown, index) =>
          next.push({ at: [...at, index], value: item }),
        );
    }
    found = next;
  }
  return found;
}

/** The words a literal field must show, or none when the field is absent. */
function wordsOf(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/\s+/u).filter(Boolean);
  if (typeof value === 'number') return [String(value)];
  if (Array.isArray(value)) return value.flatMap(wordsOf);
  return [];
}

/**
 * Every cited event in the report, wherever it sits: an object with a
 * `file` and a `seq`, named by its path as a literal field's path is written
 * (`sections[].event (2)`, `endedEvent`).
 */
function citationsIn(
  root: Record<string, unknown>,
): { readonly path: string; readonly event: Record<string, unknown> }[] {
  const found: { path: string; event: Record<string, unknown> }[] = [];
  const walk = (
    value: unknown,
    segments: readonly string[],
    at: readonly number[],
  ): void => {
    if (Array.isArray(value)) {
      const [last = '', ...rest] = [...segments].reverse();
      const listed = [...rest.reverse(), `${last}[]`];
      value.forEach((item: unknown, index) =>
        walk(item, listed, [...at, index]),
      );
      return;
    }
    if (!isObject(value)) return;
    if ('file' in value && 'seq' in value) {
      const positions =
        at.length > 0 ? ` (${at.map((i) => i + 1).join('.')})` : '';
      found.push({ path: `${segments.join('.')}${positions}`, event: value });
      return;
    }
    for (const [name, child] of Object.entries(value))
      walk(child, [...segments, name], at);
  };
  walk(root, [], []);
  return found;
}

function samePositions(a: readonly number[], b: readonly number[]): boolean {
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index += 1)
    if (a[index] !== b[index]) return false;
  return true;
}

/**
 * What the report's ending needs before any citation is read: a step,
 * unless it ends not made; the product's words when stopped; and the event
 * that ended it, for a kind whose report has one. A kind with no steps
 * (exploring) needs no citation: its first report names the navigation
 * before anything is opened, so that a cut-short attempt still leaves it
 * (explore-attempts LLD D5).
 */
function endingProblems(
  report: Record<string, unknown>,
  result: unknown,
  steps: readonly unknown[] | undefined,
): string[] {
  const problems: string[] = [];
  const ends = String(result);
  if (result !== 'not_made' && steps?.length === 0)
    problems.push(
      `a report that ends ${ends} needs at least one step, each citing the recorded event that shows it`,
    );
  const stoppedBy = report.stoppedBy;
  if (
    result === 'stopped' &&
    (typeof stoppedBy !== 'string' || stoppedBy.trim() === '')
  )
    problems.push(
      "a report that ends stopped needs stoppedBy: the product's own answer that stopped it",
    );
  if (
    'endedEvent' in report &&
    (result === 'stopped' || result === 'not_made') &&
    !isObject(report.endedEvent)
  )
    problems.push(
      `a report that ends ${ends} needs endedEvent: the recorded event that shows ${result === 'stopped' ? "the product's answer" : 'it could not be begun'}`,
    );
  return problems;
}

/**
 * Within one record file, no step cites a line before an earlier step's: a
 * report lists what the agent did in the order it did it.
 */
function orderProblems(steps: readonly unknown[]): string[] {
  const last = new Map<unknown, number>();
  const problems: string[] = [];
  steps.forEach((step, index) => {
    const event = isObject(step) ? step.event : undefined;
    const file = isObject(event) ? event.file : undefined;
    const seq = isObject(event) ? event.seq : undefined;
    // A citation that is not one is already a problem of its own.
    if (typeof seq !== 'number') return;
    const before = last.get(file);
    if (before !== undefined && seq < before)
      problems.push(
        `step ${String(index + 1)} cites ${String(file)} line ${String(seq)}, before line ${String(before)} that an earlier step cites: list the steps in the order you took them`,
      );
    last.set(file, Math.max(seq, before ?? seq));
  });
  return problems;
}

export function checkAttemptReport(
  report: unknown,
  record: AttemptRecordText,
  results: readonly string[],
): AttemptReportCheck {
  if (!isObject(report))
    return { ok: false, problems: ['the report is not an object'] };
  const problems: string[] = [];
  const result = report.result;
  if (typeof result !== 'string' || !results.includes(result))
    problems.push(`result must be one of ${results.join(', ')}`);

  // A kind whose report has no steps (exploring) is read by its other
  // citations alone.
  const steps = 'steps' in report ? report.steps : undefined;
  if (steps !== undefined && !Array.isArray(steps)) {
    problems.push('steps must be a list');
    return { ok: false, problems };
  }
  // Every other citation in the report (a section's page, a tool's listing,
  // the outcome, the event that ended it) rests on the record as a step does.
  const citations = citationsIn(report).filter(
    ({ path }) => !/^steps\[\]\.event \(\d+\)$/u.test(path),
  );
  problems.push(...endingProblems(report, result, steps));

  const files: Record<CitedFile, Map<number, Line>> = {
    stream: linesBySeq(record.stream),
    network: linesBySeq(record.network),
    pages: linesBySeq(record.pages),
    cdp: linesBySeq(record.cdp),
  };
  const onProductHost = (host: string | undefined, path: string | undefined) =>
    isProductHost(record.productHosts, host, path);
  const startedAt = Date.parse(record.agentStartedAt);
  const endedAt = Date.parse(record.agentEndedAt);
  const inAgentTime = (t: unknown) =>
    typeof t === 'string' &&
    Date.parse(t) >= startedAt &&
    Date.parse(t) <= endedAt;

  /** The cited line, or undefined with the problem already said. */
  const cited = (event: unknown, at: string): Line | undefined => {
    const file = isObject(event) ? event.file : undefined;
    const seq = isObject(event) ? event.seq : undefined;
    if (typeof seq !== 'number' || !FILES.some((one) => one === file)) {
      problems.push(
        `${at} must cite its recorded event as { file: "${FILES.join('" | "')}", seq: <number> }`,
      );
      return undefined;
    }
    const name = file as CitedFile;
    const line = files[name].get(seq);
    if (line === undefined) {
      problems.push(
        `${at} cites ${name} line ${String(seq)}, which is not in the record`,
      );
      return undefined;
    }
    const where = `${at} cites ${name} line ${String(seq)}`;
    if (name === 'network') {
      if (line.value.phase !== 'agent') {
        problems.push(
          `${where}, which is from ${String(line.value.phase)}, not from your own work`,
        );
        return undefined;
      }
      const event = line.value.event;
      const request = isObject(event) ? event.request : undefined;
      const url = isObject(request) ? request.url : undefined;
      const host = urlHost(url);
      if (!onProductHost(host, pathOf(url))) {
        problems.push(
          `${where}, a request to ${host ?? 'no host'}, which is not one of the product's hosts`,
        );
        return undefined;
      }
    } else if (name === 'pages' || name === 'cdp') {
      if (!inAgentTime(line.value.t)) {
        problems.push(`${where}, which is from before or after your own work`);
        return undefined;
      }
      if (name === 'pages' && line.value.url !== undefined) {
        const host = urlHost(line.value.url);
        if (!onProductHost(host, pathOf(line.value.url))) {
          problems.push(
            `${where}, a page on ${host ?? 'no host'}, which is not one of the product's hosts`,
          );
          return undefined;
        }
      }
    }
    return line;
  };

  steps?.forEach((step: unknown, index) => {
    cited(isObject(step) ? step.event : undefined, `step ${String(index + 1)}`);
  });
  if (record.stepsInOrder === true && steps !== undefined)
    problems.push(...orderProblems(steps));
  for (const { path, event } of citations) {
    const line = cited(event, path);
    if (path === 'outcome.event' && line !== undefined)
      problems.push(
        ...outcomeProblems(
          event,
          line,
          record.outcomeFiles,
          files.stream,
          record.productHosts,
        ),
      );
  }

  for (const literal of record.literalFields) {
    const events = valuesAt(report, literal.event);
    for (const { at, value } of valuesAt(report, literal.field)) {
      const words = wordsOf(value);
      if (words.length === 0) continue;
      const event = events.find((one) => samePositions(one.at, at));
      const name = `${literal.field}${at.length > 0 ? ` (${at.map((i) => i + 1).join('.')})` : ''}`;
      if (event === undefined) {
        problems.push(`${name} has no cited event at ${literal.event}`);
        continue;
      }
      const cite = event.value;
      const file = isObject(cite) ? cite.file : undefined;
      const seq = isObject(cite) ? cite.seq : undefined;
      const line =
        typeof seq === 'number' && FILES.some((one) => one === file)
          ? files[file as CitedFile].get(seq)
          : undefined;
      // A missing citation is already a problem of its own.
      if (line === undefined) continue;
      const missing = words.filter(
        (word) =>
          !line.text.includes(word) &&
          !line.text.includes(JSON.stringify(word).slice(1, -1)),
      );
      if (missing.length > 0)
        problems.push(
          `${name} says ${missing.map((word) => `"${word}"`).join(', ')}, which the event it cites does not show`,
        );
    }
  }
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}
