import {
  SIMULATION_WEB_TOOLS,
  surfaceForHost,
  type BrandVaultSnapshot,
  type SimulationFailureKind,
  type SimulationFaultClass,
  type WorkflowContent,
  type SimulationSurface,
} from '@agentrail/contracts';
import { markdownLinks } from '../../domain/plain-text.js';
import { pathMatches } from '../../domain/request-path.js';
import { isHttpUrl } from '../../domain/text-normalize.js';
import { linksOf } from '../../domain/web-address.js';
import { hostOf, pathOf } from '@agentrail/contracts/site';

import type {
  ExperienceFacts,
  ProductEvidence,
  ProductResponse,
  RecordStepRef,
  RecordFacts,
  ServedEdit,
  StepFacts,
} from './judgment-rows.js';
import type { RenderedRow } from '../simulations/session-rendering.js';
import {
  classifyStepFailure,
  isExcludedFault,
  isNonProductNoiseRequest,
} from './fault-classification.js';
import { resultOf } from './judged-events.js';
import { stepMatches } from './workflow-evaluation.js';
import { productStepsOf } from './product-steps.js';
import {
  hasUnreadWorkspaceHost,
  surfacesOf,
  workspaceOwnsAddress,
  type StepSurface,
} from './surfaces.js';
import type {
  JudgedRecord,
  RecordStep,
  WorkflowEvaluation,
} from './workflow-evaluation.js';

/**
 * How the job went, beyond the workflow evaluation, from
 * the record's steps and their surfaces. Pure. Only the workspace's own
 * steps count: its company's and products' surfaces, never a competitor's.
 *
 * - A step failed when the product refused it: a request answered 4xx or
 *   5xx, or a command of its CLI that its tool reported failed. A
 *   connection whose key our setup couldn't place is never a step, so never
 *   a failure (section 5.7), and a request with no answer is not the
 *   product's.
 * - First error: the first failed step on each surface, and how many of the
 *   workspace's steps on that surface it took to get one through; null when
 *   none did.
 * - Stuck: a surface whose last step failed.
 * - A dead end is a failure the agent never got past on its surface (no
 *   later step there succeeded); the steps after the earliest one are steps
 *   after a dead end.
 * - Repeated steps repeat a change that already succeeded and that doing
 *   again cannot change: a PUT, PATCH or DELETE of the same path, or an
 *   install of the same package. A POST is not counted (two sends to
 *   `POST /emails` are two emails, and the record holds no bodies), nor are
 *   reads (reading the result back after a change is not waste), MCP calls
 *   (their arguments are not recorded) or commands (the record has no edits
 *   to tell a re-run from a retry).
 * - Needed a person: every action the simulated user took, with the surface
 *   of the page it opened.
 * - Failure kind and experience metrics use the same classification as
 *   product errors. Probes, cleared gates and agent mistakes are recorded
 *   but do not count as product failures.
 */
export function experienceFactsOf(
  record: JudgedRecord,
  evaluation: WorkflowEvaluation,
  snapshot: BrandVaultSnapshot,
  rows: readonly RenderedRow[],
  content?: WorkflowContent,
): ExperienceFacts {
  const own = ownSteps(record, surfacesOf(record.steps, snapshot)).map(
    (one) => ({
      ...one,
      failure: classifiedFailure(record, one.step, one.surface, rows),
    }),
  );
  const stepKeyOf = (seq: number): string | null =>
    evaluation.steps.find((one) => one.reached && one.seq === seq)?.stepKey ??
    null;
  const refOf = (
    one: (typeof own)[number],
  ): RecordStepRef & ProductResponse => ({
    seq: one.step.seq,
    surface: one.surface,
    stepKey: stepKeyOf(one.step.seq),
    status: one.step.kind === 'request' ? one.step.status : null,
    errorCode: errorCodeOf(one.step),
  });

  const bySurface = new Map<StepSurface['surface'], typeof own>();
  for (const one of own) {
    bySurface.set(one.surface, [...(bySurface.get(one.surface) ?? []), one]);
  }

  const firstErrors: ExperienceFacts['firstErrors'][number][] = [];
  const stuck: (RecordStepRef & ProductResponse)[] = [];
  for (const [surface, steps] of bySurface) {
    const at = steps.findIndex((one) => isProductFailure(one.failure));
    const first = steps[at];
    if (first !== undefined) {
      const through = steps
        .slice(at + 1)
        .findIndex((one) => succeeded(one.step));
      firstErrors.push({
        ...refOf(first),
        surface,
        recoveredInSteps: through === -1 ? null : through + 1,
      });
    }
    const last = steps.findLast(
      (one) => one.failure === null || isProductFailure(one.failure),
    );
    if (last !== undefined && isProductFailure(last.failure))
      stuck.push(refOf(last));
  }

  return {
    surfaces: [...bySurface].map(([surface, steps]) => ({
      surface,
      steps: steps.length,
      firstSeq: steps[0]?.step.seq ?? 0,
    })),
    steps: evaluation.steps,
    signals: evaluation.signals.map((one) => ({
      signalKey: one.signalKey,
      verdict: one.verdict,
      deciding: one.deciding,
      seq: one.seq,
    })),
    outcome: evaluation.outcome,
    neededPerson: record.personActions.map((action) => ({
      seq: action.seq,
      ...personSurface(action.url, snapshot),
      stepKey: personStepKey(record, content, own, action, stepKeyOf, snapshot),
    })),
    firstErrors,
    stuck,
    // One per record step: a shell call chaining two failed commands is one
    // step, asked its failure kind once.
    failedSteps: own
      .filter(
        (one, index) =>
          one.failure !== null &&
          own.findIndex(
            (other) =>
              other.step.seq === one.step.seq && other.failure !== null,
          ) === index,
      )
      .map((one) => {
        const responseText =
          one.step.kind === 'request'
            ? firstErrorLine(one.step.output, one.step.contentType)
            : one.step.kind === 'command'
              ? firstErrorLine(one.step.output)
              : null;
        const fault = one.failure?.faultClass ?? null;
        return {
          ...refOf(one),
          place: placeOf(one.step),
          responseText,
          failureKind: isExcludedFault(fault)
            ? 'not_a_problem'
            : failureKindOf(one.step, one.surface, responseText),
          note: one.failure?.note ?? null,
        };
      }),
  };
}

/**
 * The step counts judged on every run, with or without a workflow: they need only the record's steps
 * and the vault snapshot, never the workflow evaluation. Pure.
 *
 * - Product steps: the one list every count of product steps reads
 *   (`productStepsOf`); `product_touching_steps` is its length.
 * - A dead end is a failure the agent never got past on its surface (no
 *   later step there succeeded); the steps after the earliest one are steps
 *   after a dead end.
 * - Repeated steps, by `repeatsOf`.
 *
 * Dead ends and repeats read `own`, as before; only the product-step list
 * leaves out the browser's other requests and adds registry downloads and
 * provider-side reads (Change 5).
 */
export function stepFactsOf(
  record: JudgedRecord,
  snapshot: BrandVaultSnapshot,
  rows: readonly RenderedRow[] = [],
): StepFacts {
  const surfaces = surfacesOf(record.steps, snapshot);
  const own = ownSteps(record, surfaces);
  const bySurface = new Map<StepSurface['surface'], typeof own>();
  for (const one of own) {
    bySurface.set(one.surface, [...(bySurface.get(one.surface) ?? []), one]);
  }
  let deadEnd: number | null = null;
  for (const steps of bySurface.values()) {
    // A failure no later step on the surface got past, whether or not it
    // was the surface's first failure.
    const lastThrough = steps.findLastIndex((one) => succeeded(one.step));
    const unrecovered = steps
      .slice(lastThrough + 1)
      .find(({ step, surface }) =>
        isProductFailure(classifiedFailure(record, step, surface, rows)),
      );
    if (
      unrecovered !== undefined &&
      (deadEnd === null || unrecovered.step.seq < deadEnd)
    ) {
      deadEnd = unrecovered.step.seq;
    }
  }
  const after = deadEnd;
  const seqs = [...new Set(record.steps.map((step) => step.seq))];
  return {
    productSteps: record.networkRead
      ? productStepsOf(record, surfaces, snapshot)
      : null,
    stepsAfterDeadEnd:
      after === null ? 0 : seqs.filter((seq) => seq > after).length,
    repeatedSteps: repeatsOf(own.map((one) => one.step)),
  };
}

/** The workspace's own steps: its company's and products' surfaces, never a competitor's. */
function ownSteps(
  record: JudgedRecord,
  surfaces: readonly StepSurface[],
): { readonly step: RecordStep; readonly surface: SimulationSurface }[] {
  return record.steps.flatMap((step, index) => {
    const surface = surfaces[index];
    return surface?.owner?.kind === 'workspace'
      ? [{ step, surface: surface.surface }]
      : [];
  });
}

/**
 * Where a step happened, as run: a request's
 * method, host and path, a command's binary and the words before its first flag
 * (`mailer emails send`), an MCP tool, a registry and package, a page's host
 * and path. Recommendations masks it; judging stores it as it was.
 */
export function placeOf(step: RecordStep): string {
  switch (step.kind) {
    case 'request':
      return `${step.method.toUpperCase()} ${step.host}${step.path}`;
    case 'command': {
      const flag = step.args.findIndex((arg) => arg.startsWith('-'));
      const leading = flag === -1 ? step.args : step.args.slice(0, flag);
      return [step.binary, ...leading].join(' ');
    }
    case 'mcp_call':
      return step.tool;
    case 'package_install':
      return `${step.registry} ${step.package}`;
    case 'browser':
      return `${step.host}${step.path}`;
  }
}

/** What a made-up address's failure kind says, on the run page. */
export const MADE_UP_ADDRESS =
  'Nothing the agent was shown before this request held this address: no page, doc, search result, answer or instruction. The agent made it up, so it is not counted as a problem in the product.';

/**
 * An agent's own 404/410 request is a guessed address if no earlier
 * response, tool output or user instruction showed its path. A redirect
 * and an unrecorded provider-side read on the same host leave the path's
 * provenance unknown. Browser requests and root paths are excluded.
 */
export function madeUpAddress(
  record: JudgedRecord,
  step: RecordStep,
  surface: SimulationSurface,
  rows: readonly RenderedRow[],
): boolean {
  if (
    step.kind !== 'request' ||
    step.browser !== null ||
    (step.status !== 404 && step.status !== 410)
  )
    return false;
  const path = step.path.replace(/\/+$/u, '');
  if (path === '') return false;
  const holds = pathEvidence(path, surface, step.host);
  const index = record.steps.indexOf(step);
  // A redirect earlier in the same step: the product pointed the agent here,
  // unless all it did was add a trailing slash to the agent's own address.
  if (
    record.steps
      .slice(0, index)
      .some(
        (earlier) =>
          earlier.kind === 'request' &&
          earlier.seq === step.seq &&
          earlier.status !== null &&
          earlier.status >= 300 &&
          earlier.status < 400 &&
          earlier.path.replace(/\/+$/u, '') !== path,
      )
  )
    return false;
  // A page the agent's own web tool read on this host: its words never
  // reach the record (Codex's stream says nothing of what came back).
  if (
    (surface === 'website' || surface === 'docs') &&
    record.webFetches.some(
      (fetch) =>
        fetch.read &&
        fetch.seq < step.seq &&
        URL.canParse(fetch.url) &&
        hostOf(fetch.url) === step.host,
    )
  )
    return false;
  if (
    record.steps
      .slice(0, index)
      .some(
        (earlier) =>
          (earlier.kind === 'request' && holds(earlier.output)) ||
          (earlier.kind === 'command' &&
            earlier.seq < step.seq &&
            holds(earlier.output)),
      )
  )
    return false;
  if (
    record.personActions.some(
      (action) => action.seq < step.seq && holds(action.url),
    )
  )
    return false;
  return !rows.some(
    (row) =>
      row.seq < step.seq &&
      row.content.some((part) => {
        switch (part.type) {
          case 'user':
          case 'output':
            return holds(part.text);
          case 'persona':
            return holds(part.reply);
          // What the agent itself wrote, and the runtime's own lines.
          case 'message':
          case 'thinking':
          case 'call':
          case 'error':
          case 'event':
            return false;
        }
      }),
  );
}

/** A whole path or a relative suffix of at least two path segments. */
function pathEvidence(
  path: string,
  surface: SimulationSurface,
  host: string,
): (text: string | null | undefined) => boolean {
  const segments = path.slice(1).split('/');
  const relative = segments
    .slice(0, -1)
    .map((_, index) => segments.slice(index).join('/'));
  const seen = new Set([path, ...relative].map(decodedPath));
  // A docs link can be explicitly relative to its current directory.
  const slug =
    surface === 'docs' || surface === 'website' ? segments.at(-1) : undefined;
  return (text) => {
    if (text === null || text === undefined) return false;
    if (slug !== undefined && relativeLinkTo(text, slug)) return true;
    return text.split(/[\s"'`<>()=\[\]{},;]+/u).some((token) => {
      const address = decodedPath(
        token.replace(/\.+$/u, '').split(/[?#]/u, 1)[0] ?? '',
      ).replace(/\/+$/u, '');
      const candidate = address.startsWith(`${host}/`)
        ? address.slice(host.length)
        : address;
      const url = isHttpUrl(candidate) ? URL.parse(candidate) : null;
      return seen.has(
        url === null
          ? candidate.replace(/^\.\//u, '')
          : decodedPath(url.pathname),
      );
    });
  };
}

const RELATIVE_LINK_BASE = 'https://example.invalid/__rel__/';
const RELATIVE_LINK_PREFIX = 'example.invalid/__rel__/';

function relativeLinkTo(text: string, slug: string): boolean {
  // A bare word is evidence only when it is a link target (HTML href or Markdown link).
  const target = decodedPath(slug);
  for (const link of linksOf(text, RELATIVE_LINK_BASE)) {
    if (!link.startsWith(RELATIVE_LINK_PREFIX)) continue;
    const rest = link.slice(RELATIVE_LINK_PREFIX.length).split('?', 1)[0] ?? '';
    if (!rest.includes('/') && decodedPath(rest) === target) return true;
  }
  return markdownLinks(text).some((raw) => {
    const url = URL.parse(raw, RELATIVE_LINK_BASE);
    if (url === null || !url.pathname.startsWith('/__rel__/')) return false;
    const rest = url.pathname.slice('/__rel__/'.length).replace(/\/+$/u, '');
    return !rest.includes('/') && decodedPath(rest) === target;
  });
}

/** A path as a person reads it; as recorded when it does not decode. */
function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch (error) {
    if (error instanceof URIError) return path;
    throw error;
  }
}

/**
 * A version or dependency conflict, as the package managers word it on the
 * error line: npm's `ERESOLVE` and its "conflicting peer dependency", pnpm's
 * `ERR_PNPM_PEER_DEP_ISSUES`, pip's `ResolutionImpossible` and "conflicting
 * dependencies", and an incompatible or conflicting version. Not set from
 * captured runs: none of ours holds such a line yet.
 */
const VERSION_CONFLICT =
  /\bERESOLVE\b|ERR_PNPM_PEER_DEP_ISSUES|\bResolutionImpossible\b|conflicting (peer )?dependenc|peer dep(endency)? conflict|(incompatible|conflicting) versions?\b|version conflict/i;

/**
 * A failed step's kind, the first row that matches: a server error is a product API error; a client error on
 * docs or a website is a docs problem; a 401 is missing credentials elsewhere; an error line matching the
 * version-conflict pattern is a version conflict; a failed install from a
 * registry is an install failure; anything else the product answered -- a 403
 * included, the product turning agents away -- is a product API error.
 */
export function failureKindOf(
  step: RecordStep,
  surface: SimulationSurface | null,
  responseText: string | null,
): SimulationFailureKind {
  if (
    step.kind === 'request' &&
    (surface === 'docs' || surface === 'website') &&
    step.status !== null &&
    step.status >= 400 &&
    step.status < 500
  ) {
    return 'product_docs_problem';
  }
  if (step.kind === 'request') {
    if (step.status === 401) return 'missing_credentials';
    if (step.status !== null && step.status >= 500) return 'product_api_error';
  }
  if (responseText !== null && VERSION_CONFLICT.test(responseText)) {
    return 'version_conflict';
  }
  if (step.kind === 'package_install' && step.succeeded === false) {
    return 'package_install_failure';
  }
  return 'product_api_error';
}

/**
 * The lab's rule for a line that names an error, measured on 141 failed steps' lines. "invalid", "denied" and "not
 * found" also match ordinary prose; kept, as the measured rule had them.
 */
const ERROR_LINE =
  /(HTTP\/[\d.]+ (4|5)\d\d|"status(Code)?"\s*:\s*(4|5)\d\d|\b(401|403|404|409|422|429|500|502|503)\b[^\n]{0,40}(Unauthorized|Forbidden|Not Found|Unprocessable|Too Many|Error|error)|\berror\b\s*[:=]|Error:|ERR_|denied|not found|invalid)/i;

/** As the lab read it: the output's first 3,000 characters. */
const ERROR_LINE_WINDOW = 3_000;

const HTML_CONTENT_TYPE =
  /(?:^|[\s;,])(?:text\/html|application\/xhtml\+xml)\b/i;
const HTML_DOCUMENT =
  /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)|<\/(?:head|body)>/i;

function isHtmlResponse(text: string, contentType?: string | null): boolean {
  if (contentType != null && HTML_CONTENT_TYPE.test(contentType)) return true;
  return HTML_DOCUMENT.test(text.slice(0, ERROR_LINE_WINDOW));
}

/**
 * A failed step's first output line that names an error, else its first
 * non-empty line, unmasked (Recommendations masks it). Null when it printed
 * nothing or returned an HTML document (detected via HTTP Content-Type or
 * document markup).
 */
export function firstErrorLine(
  output: string | null,
  contentType?: string | null,
): string | null {
  if (output === null || isHtmlResponse(output, contentType)) return null;
  const lines = output
    .slice(0, ERROR_LINE_WINDOW)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.find((line) => ERROR_LINE.test(line)) ?? lines[0] ?? null;
}

function failed(step: RecordStep): boolean {
  if (step.kind === 'request') {
    return (
      step.mcp?.failed === true || (step.status !== null && step.status >= 400)
    );
  }
  return step.kind === 'command' && step.succeeded === false;
}

function succeeded(step: RecordStep): boolean {
  if (step.kind === 'request') {
    return resultOf(step) === 'succeeded';
  }
  // A browser action fails only when its call errored with no effect in the
  // record; one with no answer recorded is taken as done, as before.
  if (step.kind === 'browser') return step.succeeded !== false;
  return step.succeeded === true;
}

/** Changes repeated after the same change already succeeded. */
export function repeatsOf(steps: readonly RecordStep[]): number {
  const done = new Set<string>();
  let repeats = 0;
  for (const step of steps) {
    const key = changeKey(step);
    if (key === null) continue;
    if (done.has(key)) repeats += 1;
    else if (succeeded(step)) done.add(key);
  }
  return repeats;
}

function changeKey(step: RecordStep): string | null {
  switch (step.kind) {
    case 'request':
      return ['PUT', 'PATCH', 'DELETE'].includes(step.method.toUpperCase())
        ? `request ${step.method.toUpperCase()} ${step.host}${step.path}`
        : null;
    case 'package_install':
      return `install ${step.registry} ${step.package.toLowerCase()}`;
    case 'mcp_call':
    case 'command':
    case 'browser':
      return null;
  }
}

/** The consent reply is recorded after the agent's browser tool call. */
function precedingBrowserStepKey(
  record: JudgedRecord,
  seq: number,
  stepKeyOf: (seq: number) => string | null,
): string | null {
  const preceding = record.steps.findLast(
    (step) =>
      step.seq <= seq && !(step.kind === 'request' && step.browser !== null),
  );
  return preceding?.kind === 'browser' ? stepKeyOf(preceding.seq) : null;
}

/** The workspace surface of the page a simulated-user action opened; null without one. */
function personSurface(
  url: string | null,
  snapshot: BrandVaultSnapshot,
): Pick<RecordStepRef, 'surface'> {
  if (url === null || !URL.canParse(url)) return { surface: null };
  const host = hostOf(url);
  if (host === null) return { surface: null };
  const match = surfaceForHost(snapshot, host, new URL(url).pathname);
  return {
    surface:
      match === undefined || match.owner.kind === 'competitor'
        ? null
        : match.surface.kind,
  };
}

/**
 * Each exchange a test's proxy rule matched, in record order. Empty on every run
 * that is not a test run: only a test run's proxy has rules.
 */
export function servedEditsOf(steps: readonly RecordStep[]): ServedEdit[] {
  return steps.flatMap((step) =>
    step.kind === 'request' && step.rule !== undefined
      ? [
          {
            seq: step.seq,
            url: step.rule.url,
            ruleId: step.rule.id,
            applies: step.rule.applies,
          },
        ]
      : [],
  );
}

type RequestStep = Extract<RecordStep, { kind: 'request' }>;
type CommandStep = Extract<RecordStep, { kind: 'command' }>;

function errorCodeOf(step: RecordStep): string | null {
  if (step.kind !== 'request' && step.kind !== 'command') return null;
  if (step.kind === 'request' && step.mcp?.errorCode != null)
    return step.mcp.errorCode;
  if (step.output === null) return null;
  let body: unknown;
  try {
    body = JSON.parse(step.output) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
  const detail = (value: unknown): unknown[] => {
    if (typeof value !== 'object' || value === null) return [value];
    const fields = value as Record<string, unknown>;
    return [fields['code'], fields['type'], fields['error']];
  };
  const code = detail(body)
    .flatMap(detail)
    .find(
      (value): value is number | string =>
        typeof value === 'number' ||
        (typeof value === 'string' && /^[\w.-]+$/.test(value)),
    );
  return code === undefined ? null : String(code);
}

function matchingWorkflowStep(
  content: WorkflowContent | null | undefined,
  event: RecordStep,
  snapshot: BrandVaultSnapshot,
  steps: JudgedRecord['steps'],
) {
  return (
    content?.steps.find((step) =>
      step.alternatives.some(
        ({ match }) =>
          match.kind !== 'repo' && stepMatches(event, match, snapshot, steps),
      ),
    )?.key ?? null
  );
}

function personStepKey(
  record: JudgedRecord,
  content: WorkflowContent | undefined,
  events: readonly { readonly step: RecordStep }[],
  action: JudgedRecord['personActions'][number],
  stepKeyOf: (seq: number) => string | null,
  snapshot: BrandVaultSnapshot,
): string | null {
  const direct = personUrlStepKey(content, action.url) ?? stepKeyOf(action.seq);
  if (direct !== null) return direct;
  if (action.kind === 'approve_consent') {
    const browserStep = precedingBrowserStepKey(record, action.seq, stepKeyOf);
    if (browserStep !== null) return browserStep;
  }
  for (const { step } of events.toReversed()) {
    if (step.seq > action.seq) continue;
    const match = matchingWorkflowStep(content, step, snapshot, record.steps);
    if (match !== null) return match;
  }
  return null;
}

function personUrlStepKey(
  content: WorkflowContent | undefined,
  address: string | null,
): string | null {
  const url = address === null ? null : URL.parse(address);
  const linked =
    url === null
      ? undefined
      : content?.steps.find((step) =>
          step.alternatives.some(
            ({ match }) =>
              (match.kind === 'request' || match.kind === 'browser') &&
              match.host === url.hostname &&
              match.path !== '*' &&
              pathMatches(match.path, url.pathname),
          ),
        );
  return linked?.key ?? null;
}

interface ClassifiedFailure {
  readonly faultClass: SimulationFaultClass | null;
  readonly errorCode: string | null;
  readonly recovered: boolean;
  readonly note: string | null;
}

function classifiedFailure(
  record: JudgedRecord,
  step: RecordStep,
  surface: SimulationSurface | null,
  rows: readonly RenderedRow[],
): ClassifiedFailure | null {
  if ((step.kind !== 'request' && step.kind !== 'command') || !failed(step))
    return null;
  if (step.kind === 'request' && isNonProductNoiseRequest(step, surface))
    return null;
  const recovered = record.steps
    .slice(record.steps.indexOf(step) + 1)
    .some(
      (after) => sameAction(step, after) && resultOf(after) === 'succeeded',
    );
  const errorCode = errorCodeOf(step);
  const madeUp = surface !== null && madeUpAddress(record, step, surface, rows);
  return {
    faultClass: classifyStepFailure(step, recovered, madeUp, errorCode),
    errorCode,
    recovered,
    note: madeUp ? MADE_UP_ADDRESS : null,
  };
}

function isProductFailure(failure: ClassifiedFailure | null): boolean {
  return failure !== null && !isExcludedFault(failure.faultClass);
}

function sameAction(
  before: RequestStep | CommandStep,
  after: RecordStep,
): boolean {
  if (before.kind === 'request' && after.kind === 'request')
    return (
      before.host === after.host &&
      before.path === after.path &&
      before.method === after.method &&
      before.mcp?.tool === after.mcp?.tool
    );
  return (
    before.kind === 'command' &&
    after.kind === 'command' &&
    placeOf(before) === placeOf(after)
  );
}

function networkCanRuleOutVisit(
  record: JudgedRecord,
  snapshot: BrandVaultSnapshot,
): boolean {
  return (
    record.networkRead &&
    record.networkComplete &&
    !hasUnreadWorkspaceHost(record.undecryptedHosts, snapshot)
  );
}

function firstFetchedCompanyHost(
  rows: readonly RenderedRow[],
  snapshot: BrandVaultSnapshot,
): RecordFacts['companyHostEvent'] {
  for (const row of rows) {
    for (const content of row.content) {
      if (
        content.type !== 'call' ||
        content.tool !== SIMULATION_WEB_TOOLS.fetch
      )
        continue;
      const host = hostOf(content.input);
      if (
        host !== null &&
        workspaceOwnsAddress(snapshot, host, pathOf(content.input) ?? '/')
      )
        return { eventId: null, host, seq: row.seq };
    }
  }
  return null;
}

function firstOwnDocsVisit(
  visitedDocs: readonly ProductEvidence[] | undefined,
): RecordFacts['companyHostEvent'] {
  const doc = visitedDocs?.find(
    (entry) => entry.product.kind === 'workspace_product',
  );
  if (doc === undefined) return null;
  const host = doc.identifier.split('/')[0]?.toLowerCase() ?? '';
  if (host === '') return null;
  return { eventId: doc.eventId ?? null, host, seq: doc.seq };
}

export function recordFactsOf(input: {
  readonly record: JudgedRecord;
  readonly snapshot: BrandVaultSnapshot;
  readonly content: WorkflowContent | null;
  readonly rows: readonly RenderedRow[];
  readonly finalAnswerSeq: number | null;
  readonly evaluation: Pick<WorkflowEvaluation, 'steps'> | null;
  readonly visitedDocs?: readonly ProductEvidence[] | undefined;
}): RecordFacts {
  const { record, snapshot, content, rows, finalAnswerSeq } = input;
  const surfaces = surfacesOf(record.steps, snapshot);
  const verified = record.steps.map((step, index) => ({
    step,
    own:
      surfaces[index]?.owner?.kind === 'workspace' ||
      (step.kind === 'request' &&
        surfaces[index]?.owner === null &&
        workspaceOwnsAddress(snapshot, step.host, step.path)),
    surface: surfaces[index]?.surface ?? null,
  }));
  const isHostVisitStep = (step: RecordStep) =>
    (step.kind === 'request' && step.browser !== 'subresource') ||
    step.kind === 'browser';
  const visited =
    verified.find(
      ({ step, own }) =>
        own &&
        isHostVisitStep(step) &&
        (finalAnswerSeq === null || step.seq <= finalAnswerSeq),
    )?.step ??
    verified.find(({ step, own }) => own && isHostVisitStep(step))?.step;
  const companyHostEvent: RecordFacts['companyHostEvent'] =
    visited?.kind === 'request' || visited?.kind === 'browser'
      ? {
          eventId: visited.eventId ?? null,
          host: visited.host,
          seq: visited.seq,
        }
      : (firstFetchedCompanyHost(rows, snapshot) ??
        firstOwnDocsVisit(input.visitedDocs));
  // The current-row index does not include the request address or event ID.
  // Keep the first error per seq, surface and workflow step, in record order.
  const seenErrors = new Set<string>();
  const errors: RecordFacts['errors'] = verified.flatMap(
    ({ step, own, surface }) => {
      if (!own || (step.kind !== 'request' && step.kind !== 'command'))
        return [];
      if (step.kind === 'request' && isNonProductNoiseRequest(step, surface))
        return [];
      const failure = classifiedFailure(record, step, surface, rows);
      if (failure === null) return [];
      const stepKey = matchingWorkflowStep(
        content,
        step,
        snapshot,
        record.steps,
      );
      const key = JSON.stringify([step.seq, surface, stepKey]);
      if (seenErrors.has(key)) return [];
      seenErrors.add(key);
      const contentType = step.kind === 'request' ? step.contentType : null;
      return [
        {
          seq: step.seq,
          eventId: step.eventId ?? null,
          host: step.kind === 'request' ? step.host : null,
          status: step.kind === 'request' ? step.status : null,
          stepKey,
          surface,
          errorCode: failure.errorCode,
          faultClass: failure.faultClass,
          requestSummary: placeOf(step),
          replySummary:
            firstErrorLine(step.output, contentType) ??
            (step.output === null || isHtmlResponse(step.output, contentType)
              ? null
              : step.output.slice(0, ERROR_LINE_WINDOW)),
          recovered: failure.recovered,
        },
      ];
    },
  );
  const evaluatedSteps = input.evaluation?.steps ?? [];
  const workflowSteps = (content?.steps ?? []).map((step) => {
    const matches = step.alternatives.flatMap<
      NonNullable<RecordFacts['workflowSteps'][number]['attempted']> & {
        readonly success: boolean;
      }
    >((alternative) => {
      const match = alternative.match;
      if (match.kind === 'repo') {
        const reached = evaluatedSteps.find(
          (result) => result.stepKey === step.key,
        );
        return reached?.reached === true &&
          reached.alternativeKey === alternative.key
          ? [
              {
                eventId: null,
                alternativeKey: alternative.key,
                seq: null,
                surface: alternative.surface,
                success: true,
              },
            ]
          : [];
      }
      return verified.flatMap(({ step: event, own }) =>
        own && stepMatches(event, match, snapshot, record.steps)
          ? [
              {
                eventId: event.eventId ?? null,
                alternativeKey: alternative.key,
                seq: event.seq,
                surface: alternative.surface,
                success: resultOf(event) === 'succeeded',
              },
            ]
          : [],
      );
    });
    return {
      stepKey: step.key,
      attempted: matches[0] ?? null,
      succeeded: matches.find(({ success }) => success) ?? null,
    };
  });
  return {
    companyHostVisited:
      companyHostEvent !== null
        ? true
        : networkCanRuleOutVisit(record, snapshot)
          ? false
          : null,
    companyHostEvent,
    errors,
    workflowSteps,
  };
}
