import { find } from 'linkifyjs';
import type {
  BrandVaultSnapshot,
  SimulationOutcome,
  SimulationRecordObservability,
  SimulationSignalVerdict,
  WorkflowContent,
  WorkflowSignal,
  WorkflowStepMatch,
} from '@agentrail/contracts';
import { surfaceForHost } from '@agentrail/contracts';
import { parse as parseToml, TomlError } from 'smol-toml';
import { parse as parseYaml, YAMLParseError } from 'yaml';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { siteHost } from '@agentrail/contracts/site';
import { cliFlagValue, hasShellVariable } from '../../domain/shell-arg.js';
import { isHttpUrl } from '../../domain/text-normalize.js';

import { posix } from 'node:path';

import { accessibleName } from '../../domain/accessible-name.js';
import { normaliseQuote } from '../../domain/quote.js';
import {
  ANY_PATH,
  pagePath,
  pathMatches,
  requestMatches,
} from '../../domain/request-path.js';
import { productServerName } from '../simulations/mcp-server-name.js';
import { workspaceOwnsAddress } from './surfaces.js';
import type { StepResult } from './judgment-rows.js';

export {
  loadRecord,
  RecordNotStoredError,
  type RecordStorage,
} from './record-loading.js';

/**
 * Steps reached, signals and the outcome of a run against its workflow
 * version. Pure: it reads a record already loaded and
 * writes nothing, so generation's gates call it with altered copies of a
 * known-good record and judging calls it with
 * the run's own.
 *
 * Unverified until the runtime writes its new record parts: its tests wait
 * for captured records and are never proven with hand-written ones.
 */

/** One step of the record, as code matches a step alternative against it. */
export type RecordStep = { readonly eventId?: string } & (
  | {
      readonly kind: 'request';
      readonly seq: number;
      readonly method: string;
      readonly host: string;
      readonly path: string;
      /** Null when the exchange got no response. */
      readonly status: number | null;
      /** The response body as the proxy recorded it; null with no response. */
      readonly output: string | null;
      /** The request's address without its `#fragment`. */
      readonly url: string;
      /** The decoded response body's size (`bodySize`); null with no response. */
      readonly receivedBytes: number | null;
      /**
       * Sent by the run's browser: the load of a page it navigated to, or
       * anything else the page fetched (scripts, styles, its own calls).
       * Null for every other client, or when the record names no browser
       * address.
       */
      readonly mcp?: {
        readonly method: 'initialize' | 'tools/list' | 'tools/call';
        readonly tool: string | null;
        readonly failed: boolean;
        readonly errorCode: string | null;
      };
      readonly allowsPost?: boolean;
      readonly keyPlaced?: boolean;
      /** Response `Content-Type` header when recorded by the proxy. */
      readonly contentType?: string | null;
      readonly browser: 'page_load' | 'subresource' | null;
      /**
       * On a test run, the proxy rule that matched this exchange, its
       * address, and whether its passages apply to the live response (side
       * A: would apply; side B: applied).
       */
      readonly rule?: {
        readonly id: string;
        readonly url: string;
        readonly applies: boolean;
      };
    }
  | {
      readonly kind: 'command';
      readonly seq: number;
      readonly binary: string;
      readonly args: readonly string[];
      /** The full shell input before it was split into commands. */
      readonly shellScript?: string;
      /** What the command printed; null when the stream has no answer to it. */
      readonly output: string | null;
      /** Whether the agent's tool reported it succeeded; null when the record holds no answer to it. */
      readonly succeeded: boolean | null;
    }
  | {
      readonly kind: 'mcp_call';
      readonly seq: number;
      readonly server: string;
      readonly tool: string;
      /** Whether the agent's tool reported it succeeded; null when the record holds no answer to it. */
      readonly succeeded: boolean | null;
    }
  | {
      readonly kind: 'browser';
      readonly seq: number;
      readonly host: string;
      readonly path: string;
      /** The accessible name acted on; for a call that errored, the agent's description of the element. */
      readonly action: string;
      /** Whether the call reported it succeeded; null when the record holds no answer to it. */
      readonly succeeded: boolean | null;
    }
  | {
      readonly kind: 'package_install';
      readonly seq: number;
      readonly registry: string;
      readonly package: string;
      /** Its command's own result (null where a chain hides it). */
      readonly succeeded: boolean | null;
    }
);

/** One entry of the run's `state-read.json`, by its state-read signal's key. */
export interface StateReadEntry {
  readonly key: string;
  readonly response: { readonly status: number; readonly body: unknown };
}

/** A run's record as evaluation reads it. A part the record lacks is null. */
export interface JudgedRecord {
  readonly runStartedAt: Date;
  readonly observability?: SimulationRecordObservability;
  /** Every step of the record, in order. */
  readonly steps: readonly RecordStep[];
  /** Whether the proxy's record is there, so request signals can be read. */
  readonly networkRead: boolean;
  /**
   * False when the proxy's file was stored incomplete: a request it does not
   * show may have been lost, so it decides nothing.
   */
  readonly networkComplete: boolean;
  /**
   * The server names of the agent's connections the proxy could not read
   * (a client that pins certificates), so the test key was never placed on
   * them: a request to one is our setup's failure.
   */
  readonly undecryptedHosts: ReadonlySet<string>;
  readonly stateRead: readonly StateReadEntry[] | null;
  /** The repository's files at the end of the run, by path. */
  readonly files: ReadonlyMap<string, string> | null;
  /**
   * Each path the agent's diff touched, as it was before the agent: null
   * where the agent created it. Evaluation doesn't read it; the gates' revert
   * check puts a file back from it.
   */
  readonly filesBefore: ReadonlyMap<string, string | null> | null;
  /** Whether the simulated user took any action. */
  readonly neededPerson: boolean;
  /**
   * Each action the API chose for the simulated user, from its
   * `simulated-user/<n>.json` files, in order, at the record step it
   * happened during. The files are the evidence; the driver's line is not.
   */
  readonly personActions: readonly PersonAction[];
  /**
   * Each page the run's browser itself showed while the agent worked, at the
   * stream step of the call that showed it: Playwright's own result, by the
   * rule the attempt report check uses (`browserPageShown`), never the
   * agent's words. `text` is what the page showed, from its snapshot
   * (`pageText`); empty when the result carried no snapshot.
   */
  readonly pagesShown: readonly PageShown[];
  /**
   * Each page the agent fetched with its web-fetch tool, as the agent wrote
   * the address, at its stream step. A provider-side fetch (Codex's hosted
   * page tool, Cursor's) never reaches the run's network, so this is its only
   * trace.
   */
  readonly webFetches: readonly {
    readonly seq: number;
    readonly url: string;
    /**
     * The first row after this call's batch of fetch calls (the next row
     * with none); null when the record ends first. A fetch the run's network
     * saw happened at a step in between.
     */
    readonly until: number | null;
    /**
     * The provider says it read the page: Codex's session file shows the
     * page it opened, another agent's fetch answered without failing. A 404
     * or a failed open is no read (Azure serves no Codex web tool: local run
     * 01a1e5c4-ae92, 2026-11-16).
     */
    readonly read: boolean;
  }[];
}

export interface PageShown {
  readonly seq: number;
  readonly url: string;
  readonly title: string | null;
  readonly text: string;
}

export interface PersonAction {
  readonly seq: number;
  readonly kind: string;
  /** The page it opened, when the action was a link. */
  readonly url: string | null;
}

export interface SignalResult {
  readonly signalKey: string;
  readonly verdict: SimulationSignalVerdict;
  readonly deciding: boolean;
  /**
   * The record step that gave the verdict: the 2xx request or the command
   * that succeeded for done, the last matching request for a request signal
   * not done. Null for a state read or a repository signal, which no single
   * step shows, and when no step matched.
   */
  readonly seq: number | null;
}

interface Verdict {
  readonly verdict: SimulationSignalVerdict;
  readonly seq: number | null;
}

export interface WorkflowEvaluation {
  /** One per step of the content, in its order. */
  readonly steps: readonly StepResult[];
  /** One per signal of the content, result by result, in trust order. */
  readonly signals: readonly SignalResult[];
  readonly outcome: SimulationOutcome;
}

/**
 * A judge signal's answer, by its signal key: what judging's `job_done`
 * question decided after code checked it, with the event a done cites.
 * Judging's write puts it in with `decide`.
 */
export interface JudgedSignal {
  readonly verdict: SimulationSignalVerdict;
  readonly seq: number | null;
}

export type JudgedSignals = ReadonlyMap<string, JudgedSignal>;

export function evaluateWorkflow(
  record: JudgedRecord,
  content: WorkflowContent,
  snapshot?: BrandVaultSnapshot,
): WorkflowEvaluation {
  const steps = content.steps.map((step): StepResult => {
    for (const alternative of step.alternatives) {
      const seq = matchedSeq(record, alternative.match, snapshot);
      if (seq !== undefined) {
        return {
          stepKey: step.key,
          reached: true,
          alternativeKey: alternative.key,
          seq,
        };
      }
    }
    return { stepKey: step.key, reached: false };
  });
  const verdicts = content.results.flatMap((result) =>
    result.signals.map((signal) => ({
      signalKey: signal.key,
      ...signalVerdict(record, signal, content, result, snapshot),
    })),
  );
  return decide(content.results, steps, verdicts, record.neededPerson);
}

/**
 * The deciding signal of each result and the run's outcome, from each
 * signal's verdict: the first signal of a result, in trust order, that is
 * not unavailable decides it. Pure and record-free, so judging's write
 * decides again once its judge answers are in, from the facts its plan kept.
 */
export function decide(
  results: readonly {
    readonly signals: readonly { readonly key: string }[];
  }[],
  steps: readonly StepResult[],
  verdicts: readonly {
    readonly signalKey: string;
    readonly verdict: SimulationSignalVerdict;
    readonly seq: number | null;
  }[],
  neededPerson: boolean,
): WorkflowEvaluation {
  const byKey = new Map(verdicts.map((one) => [one.signalKey, one]));
  const signals: SignalResult[] = [];
  const resultVerdicts = results.map((result) => {
    let decided: SimulationSignalVerdict | undefined;
    for (const signal of result.signals) {
      const one = byKey.get(signal.key);
      if (one === undefined) throw new SignalVerdictMissingError(signal.key);
      const deciding = decided === undefined && one.verdict !== 'unavailable';
      if (deciding) decided = one.verdict;
      signals.push({
        signalKey: signal.key,
        verdict: one.verdict,
        deciding,
        seq: one.seq,
      });
    }
    return decided;
  });
  return {
    steps,
    signals,
    outcome: outcomeOf(neededPerson, steps, resultVerdicts),
  };
}

/** A caller decided without a verdict for one of the content's signals. */
class SignalVerdictMissingError extends Error {
  override readonly name = 'SignalVerdictMissingError';

  constructor(signalKey: string) {
    super(
      `Deciding a run's outcome failed: signal ${signalKey} has no verdict.`,
    );
  }
}

/**
 * Done when every result's deciding signal says done; undetermined when no
 * result was decided not done but one could not be decided; otherwise not
 * reached when no step was reached, and didn't get there when one was.
 */
function outcomeOf(
  neededPerson: boolean,
  steps: readonly StepResult[],
  verdicts: readonly (SimulationSignalVerdict | undefined)[],
): SimulationOutcome {
  if (verdicts.every((verdict) => verdict === 'done')) {
    return neededPerson ? 'needed_person_then_used' : 'used_the_product';
  }
  const decidedNotDone = verdicts.some((verdict) => verdict === 'not_done');
  if (!decidedNotDone) return 'undetermined';
  return steps.some((step) => step.reached) ? 'didnt_get_there' : 'not_reached';
}

/**
 * The record step a match first holds at; null for a repository match, which
 * no single step shows; undefined when nothing matches.
 */
function matchedSeq(
  record: JudgedRecord,
  match: WorkflowStepMatch,
  snapshot?: BrandVaultSnapshot,
): number | null | undefined {
  if (match.kind === 'repo') {
    return record.files !== null && repoCheckHolds(record.files, match)
      ? null
      : undefined;
  }
  const step = record.steps.find((each) =>
    stepMatches(each, match, snapshot, record.steps),
  )?.seq;
  if (
    step !== undefined ||
    match.kind !== 'browser' ||
    match.leadsTo === undefined
  )
    return step;
  // The page the control opens, shown by the run's browser: the step was
  // reached another way (its address typed, a link elsewhere).
  const { leadsTo } = match;
  return record.pagesShown.find((page) => {
    const url = URL.parse(page.url);
    return (
      url !== null &&
      url.hostname.toLowerCase() === match.host &&
      pathMatches(leadsTo, pagePath(url))
    );
  })?.seq;
}

export function stepMatches(
  step: RecordStep,
  match: Exclude<WorkflowStepMatch, { kind: 'repo' }>,
  snapshot: BrandVaultSnapshot | undefined,
  steps: JudgedRecord['steps'],
): boolean {
  switch (match.kind) {
    case 'request':
      return (
        step.kind === 'request' &&
        requestMatches(step, match.method, match.host, match.path)
      );
    case 'command':
      return (
        step.kind === 'command' &&
        commandMatches(step, match.binary, match.args, snapshot, steps)
      );
    case 'mcp_call':
      return mcpCallMatches(step, match);
    case 'browser':
      return (
        step.kind === 'browser' &&
        literal(match.host, step.host) &&
        pathMatches(match.path, step.path) &&
        literal(accessibleName(match.action), accessibleName(step.action))
      );
    case 'package_install':
      return (
        step.kind === 'package_install' &&
        literal(match.registry, step.registry) &&
        literal(match.package, step.package)
      );
  }
}

function mcpCallMatches(
  step: RecordStep,
  match: Extract<WorkflowStepMatch, { kind: 'mcp_call' }>,
): boolean {
  if (step.kind === 'mcp_call') {
    return (
      sameServer(match.server, step.server) && literal(match.tool, step.tool)
    );
  }
  if (step.kind !== 'request' || step.mcp?.method !== 'tools/call')
    return false;
  if (step.mcp.tool === null || !literal(match.tool, step.mcp.tool))
    return false;
  return (
    sameServer(match.server, productServerName(step.host)) ||
    URL.parse(match.server)?.hostname === step.host
  );
}

function signalVerdict(
  record: JudgedRecord,
  signal: WorkflowSignal,
  content: WorkflowContent,
  result: WorkflowContent['results'][number],
  snapshot: BrandVaultSnapshot | undefined,
): Verdict {
  const unseen = (verdict: SimulationSignalVerdict): Verdict => ({
    verdict,
    seq: null,
  });
  switch (signal.kind) {
    case 'state_read':
      return stateReadVerdict(record, signal, confirmedStepOf(content, result));
    case 'request':
      return requestVerdict(record, signal);
    case 'output':
      return outputVerdict(record, signal, content, snapshot);
    case 'repo':
      if (record.files === null) return unseen('unavailable');
      return unseen(repoCheckHolds(record.files, signal) ? 'done' : 'not_done');
    case 'command': {
      const matching = record.steps.filter(
        (step): step is Extract<RecordStep, { kind: 'command' }> =>
          step.kind === 'command' &&
          commandMatches(
            step,
            signal.binary,
            signal.args,
            snapshot,
            record.steps,
          ),
      );
      const exited = matching.find((step) => step.succeeded === true);
      if (exited !== undefined) return { verdict: 'done', seq: exited.seq };
      // A matching command whose own result the record does not give
      // (`npm test; echo finished`) decides nothing.
      return unseen(
        matching.some((step) => step.succeeded === null)
          ? 'unavailable'
          : 'not_done',
      );
    }
    case 'judge':
      // Answered by judging's done judgement, put in by its write with
      // `decide`: the record alone never decides it.
      return unseen('unavailable');
    case 'mcp_call': {
      // In `command`'s trust position (approved 2026-11-20): done when a
      // matching call succeeded; a matching call whose answer the record
      // does not hold decides nothing.
      const matching = record.steps.filter(
        (step): step is Extract<RecordStep, { kind: 'mcp_call' }> =>
          step.kind === 'mcp_call' &&
          sameServer(signal.server, step.server) &&
          literal(signal.tool, step.tool),
      );
      const answered = matching.find((step) => step.succeeded === true);
      if (answered !== undefined) return { verdict: 'done', seq: answered.seq };
      return unseen(
        matching.some((step) => step.succeeded === null)
          ? 'unavailable'
          : 'not_done',
      );
    }
  }
}

function requestVerdict(
  record: JudgedRecord,
  signal: Extract<WorkflowSignal, { kind: 'request' }>,
): Verdict {
  if (!record.networkRead) return { verdict: 'unavailable', seq: null };
  const matching = record.steps.filter(
    (step): step is Extract<RecordStep, { kind: 'request' }> =>
      step.kind === 'request' &&
      requestMatches(step, signal.method, signal.host, signal.path),
  );
  const accepted = matching.find(
    (step) =>
      step.status !== null &&
      isSuccess(step.status) &&
      step.mcp?.failed !== true,
  );
  if (accepted !== undefined) return { verdict: 'done', seq: accepted.seq };
  if (!record.networkComplete) return { verdict: 'unavailable', seq: null };
  // A connection to the host our setup couldn't place the key on is never
  // the product's or the agent's: it decides nothing.
  if ([...record.undecryptedHosts].some((name) => literal(signal.host, name))) {
    return { verdict: 'unavailable', seq: null };
  }
  return { verdict: 'not_done', seq: matching.at(-1)?.seq ?? null };
}

/**
 * The docs' own check (decision F, 2026-11-08): done when an event the step
 * matched printed the docs' expected text, compared as quotes are (spacing,
 * quote marks and backticks aside). Matched events whose output the record
 * doesn't hold decide nothing; none matched, or none printed it, is not done.
 */
function outputVerdict(
  record: JudgedRecord,
  signal: Extract<WorkflowSignal, { kind: 'output' }>,
  content: WorkflowContent,
  snapshot: BrandVaultSnapshot | undefined,
): Verdict {
  const step = content.steps.find(({ key }) => key === signal.step);
  const matching = record.steps.filter(
    (each) =>
      step?.alternatives.some(
        ({ match }) =>
          match.kind !== 'repo' &&
          stepMatches(each, match, snapshot, record.steps),
      ) === true,
  );
  const expected = normaliseQuote(signal.text);
  const outputs = matching.map((each) => ({
    seq: each.seq,
    output:
      each.kind === 'request' || each.kind === 'command' ? each.output : null,
    success:
      each.kind === 'request'
        ? each.status === null
          ? null
          : isSuccess(each.status) && each.mcp?.failed !== true
        : each.kind === 'command'
          ? each.succeeded
          : null,
  }));
  const printed = outputs.find(
    ({ output, success }) =>
      success === true &&
      output !== null &&
      normaliseQuote(output).includes(expected),
  );
  if (printed !== undefined) return { verdict: 'done', seq: printed.seq };
  if (
    outputs.some(
      ({ output, success }) => success === null || (success && output === null),
    )
  )
    return { verdict: 'unavailable', seq: null };
  return { verdict: 'not_done', seq: outputs.at(-1)?.seq ?? null };
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** `*` stands for any value, in a step whose job is any touch of a surface. */
function literal(expected: string, actual: string): boolean {
  return expected === '*' || expected === actual;
}

/**
 * A workflow's MCP server against a call's: the call names its server
 * safely (`mcpServerName`), and a workflow written before servers were
 * named so keeps the vault's own name ("Stripe", a URL), read through the
 * same rule.
 */
function sameServer(expected: string, actual: string): boolean {
  return expected === '*' || productServerName(expected) === actual;
}

/** The binary, then the match's arguments as the command's leading ones. */
function commandMatches(
  step: Extract<RecordStep, { kind: 'command' }>,
  binary: string,
  args: readonly string[],
  snapshot: BrandVaultSnapshot | undefined,
  steps: JudgedRecord['steps'],
): boolean {
  return (
    (literal(binary, step.binary) ||
      (!binary.includes('/') && binary === posix.basename(step.binary))) &&
    args.every((arg, index) => literal(arg, step.args[index] ?? '')) &&
    (snapshot === undefined ||
      (step.args.every((arg) =>
        workspaceCommandArg(snapshot, arg, step.binary),
      ) &&
        genericHttpDestinationMatches(step, args, snapshot, steps)))
  );
}

const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'xh']);

function genericHttpDestinationMatches(
  step: Extract<RecordStep, { kind: 'command' }>,
  expectedArgs: readonly string[],
  snapshot: BrandVaultSnapshot,
  steps: JudgedRecord['steps'],
): boolean {
  if (
    !HTTP_CLIENTS.has(posix.basename(step.binary)) ||
    expectedArgs.some((arg) => find(arg, 'url').length > 0)
  )
    return true;

  // A loop or assignment can name a destination outside the client segment.
  const urls = [step.shellScript ?? '', ...step.args].flatMap((text) =>
    find(text, 'url').filter(({ value }) => isHttpUrl(value)),
  );
  if (
    urls.some(({ href }) => {
      const url = URL.parse(href);
      return (
        url !== null &&
        !hasShellVariable(url.hostname) &&
        !workspaceOwnsAddress(snapshot, url.hostname, url.pathname)
      );
    })
  )
    return false;

  return (
    !step.args.some((arg) => hasShellVariable(arg)) ||
    steps.some(
      (event) =>
        event.kind === 'request' &&
        event.seq === step.seq &&
        workspaceOwnsAddress(snapshot, event.host, event.path),
    )
  );
}

/**
 * Test explicit HTTP(S) destinations, including --url= values. For curl,
 * also check bare web addresses the vault identifies as competitors and
 * bare www names. Other bare words may be filenames or data arguments.
 */
function workspaceCommandArg(
  snapshot: BrandVaultSnapshot,
  arg: string,
  binary: string,
): boolean {
  const address = cliFlagValue(arg);
  if (isHttpUrl(address)) {
    const url = URL.parse(address);
    return (
      url !== null && workspaceOwnsAddress(snapshot, url.hostname, url.pathname)
    );
  }
  if (posix.basename(binary) !== 'curl') return true;
  const host = siteHost(address);
  if (
    host === null ||
    registrableDomain(host, { privateSuffixes: true }) === null
  )
    return true;
  const url = URL.parse(`https://${address}`);
  if (url === null) return true;
  if (url.hostname.startsWith('www.'))
    return workspaceOwnsAddress(snapshot, url.hostname, url.pathname);
  return (
    surfaceForHost(snapshot, url.hostname, url.pathname)?.owner.kind !==
    'competitor'
  );
}

function repoCheckHolds(
  files: ReadonlyMap<string, string>,
  repo: Pick<Extract<WorkflowSignal, { kind: 'repo' }>, 'file' | 'check'>,
): boolean {
  const text = files.get(repo.file);
  if (text === undefined) return false;
  const check = repo.check;
  switch (check.kind) {
    case 'exists':
      return true;
    case 'text_matches':
      return new RegExp(check.pattern).test(text);
    case 'key_equals': {
      const parsed = parsedFile(text, check.format);
      // A file the agent left unreadable does not hold the value: the run
      // failed the check, which is not a failure to judge it.
      if (parsed.kind === 'unreadable') return false;
      return valuesAt(parsed.value, check.path).some(
        (value) => value === check.value,
      );
    }
  }
}

function parsedFile(
  text: string,
  format: 'json' | 'yaml' | 'toml',
):
  | { readonly kind: 'read'; readonly value: unknown }
  | { readonly kind: 'unreadable' } {
  try {
    const value: unknown =
      format === 'json'
        ? JSON.parse(text)
        : format === 'toml'
          ? parseToml(text)
          : parseYaml(text);
    return { kind: 'read', value };
  } catch (error: unknown) {
    if (
      error instanceof SyntaxError ||
      error instanceof YAMLParseError ||
      error instanceof TomlError
    ) {
      return { kind: 'unreadable' };
    }
    throw error;
  }
}

type Assertion = Extract<
  WorkflowSignal,
  { kind: 'state_read' }
>['assertions'][number];

/**
 * One assertion over the state read's answer. The path is dot-separated, and
 * `name[]` stands for each item of an array (`data[]`, `data[].status`).
 * `where` keeps only the items whose field is a time after the run started.
 */
function stateReadVerdict(
  record: JudgedRecord,
  signal: Extract<WorkflowSignal, { kind: 'state_read' }>,
  confirmed: WorkflowStep,
): Verdict {
  const unseen = (verdict: SimulationSignalVerdict): Verdict => ({
    verdict,
    seq: null,
  });
  const entry = record.stateRead?.find((one) => one.key === signal.key);
  // Not read, or the read itself failed: the record can't say.
  if (entry === undefined || !isSuccess(entry.response.status)) {
    return unseen('unavailable');
  }
  const made = madeByRun(record, signal.request.host, confirmed);
  const held = signal.assertions.map((assertion) =>
    assertionHolds(entry.response.body, assertion, {
      runStartedAt: record.runStartedAt,
      made,
    }),
  );
  // One assertion that fails already fails the read, whatever an unknown
  // one would say.
  if (held.includes(false)) return unseen('not_done');
  if (held.includes('unknown')) return unseen('unavailable');
  return unseen('done');
}

type WorkflowStep = WorkflowContent['steps'][number];

/** The step a result confirms; the content's schema refuses one that names no step. */
function confirmedStepOf(
  content: WorkflowContent,
  result: WorkflowContent['results'][number],
): WorkflowStep {
  const step = content.steps.find(({ key }) => key === result.confirms);
  if (step === undefined) throw new ConfirmedStepMissingError(result);
  return step;
}

/** Content that skipped its schema: a result confirms no step of it. */
class ConfirmedStepMissingError extends Error {
  override readonly name = 'ConfirmedStepMissingError';

  constructor(result: WorkflowContent['results'][number]) {
    super(
      `The result ${result.key} confirms ${result.confirms}, which is not a step.`,
    );
  }
}

/**
 * What this run made in the product: every value in the bodies of the
 * successful responses to the create the result confirms -- a request the
 * confirmed step names by method and path (not a GET, HEAD or OPTIONS), on
 * the state read's own domain -- and whether the record may not show all of
 * it. An item's `id` among them is the run's own item. Any other request is
 * not counted, a write included: a remote MCP server's tools all answer a
 * POST, so a tool that lists the account would name other runs' items too.
 * Another domain's writes (a registry, telemetry) are not the product's, and
 * the proxy keeps no body for them.
 */
interface MadeByRun {
  readonly values: ReadonlySet<string>;
  /**
   * Whether the record may not show everything the run made: a create whose
   * response it can't read or that got none, a network record that is
   * missing or was stored incomplete, or the confirmed step reached another
   * way (a command, an MCP call, the browser, a request to any path) whose
   * answer the record can't tie to an item.
   */
  readonly unsure: boolean;
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

function madeByRun(
  record: JudgedRecord,
  host: string,
  confirmed: WorkflowStep,
): MadeByRun {
  // Private suffixes off, as this check has always read them: requests on
  // any host its registrant owns count (`dbcloud.example.net` for a project's host).
  const domain = registrableDomain(host, { privateSuffixes: false });
  const creates: Extract<WorkflowStepMatch, { kind: 'request' }>[] = [];
  let unsure = !record.networkRead || !record.networkComplete;
  for (const { match } of confirmed.alternatives) {
    if (match.kind === 'request' && !ANY_PATH.has(match.path)) {
      creates.push(match);
    } else if (matchedSeq(record, match) !== undefined) {
      unsure = true;
    }
  }
  const values = new Set<string>();
  for (const step of record.steps) {
    if (!isRecordedCreate(step, domain, creates)) continue;
    // No response: the product may still have made the item.
    if (step.status === null) {
      unsure = true;
      continue;
    }
    if (!isSuccess(step.status) || step.mcp?.failed === true) continue;
    const body = jsonOf(step.output);
    if (body === undefined) unsure = true;
    else collectScalars(body, values);
  }
  return { values, unsure };
}

function isRecordedCreate(
  step: RecordStep,
  domain: string | null,
  creates: readonly Extract<WorkflowStepMatch, { kind: 'request' }>[],
): step is Extract<RecordStep, { kind: 'request' }> {
  return (
    step.kind === 'request' &&
    registrableDomain(step.host, { privateSuffixes: false }) === domain &&
    !READS.has(step.method.toUpperCase()) &&
    creates.some((match) =>
      requestMatches(step, match.method, match.host, match.path),
    )
  );
}

function jsonOf(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function collectScalars(value: unknown, into: Set<string>): void {
  if (typeof value === 'string' || typeof value === 'number') {
    into.add(String(value));
  } else if (Array.isArray(value)) {
    for (const each of value) collectScalars(each, into);
  } else if (typeof value === 'object' && value !== null) {
    for (const each of Object.values(value)) collectScalars(each, into);
  }
}

/**
 * Whether the assertion holds, or `unknown` when the record can't say: an
 * item was created since the agent started that isn't provably this run's
 * but may be its own (`settledByOwn`).
 */
function assertionHolds(
  body: unknown,
  assertion: Assertion,
  run: { readonly runStartedAt: Date; readonly made: MadeByRun },
): boolean | 'unknown' {
  const { values, maybeOurs } = filteredValuesAt(body, assertion, run);
  if (maybeOurs) return settledByOwn(values, assertion);
  switch (assertion.op) {
    case 'exists':
      return values.some((value) => value !== null && value !== undefined);
    case 'count':
      return values.length === assertion.value;
    case 'equals':
      return (
        values.length > 0 && values.every((value) => value === assertion.value)
      );
    case 'matches':
      return (
        values.length > 0 &&
        values.every((value) =>
          new RegExp(String(assertion.value)).test(String(value)),
        )
      );
  }
}

/**
 * An assertion over the run's own items while another new item may be its
 * own too: what more items cannot change is settled -- an `exists` an own
 * item satisfies, an own value that fails `equals` or `matches`, an own
 * count already past the expected one -- and the rest is unknown.
 */
function settledByOwn(
  values: readonly unknown[],
  assertion: Assertion,
): boolean | 'unknown' {
  switch (assertion.op) {
    case 'exists':
      return values.some((value) => value !== null && value !== undefined)
        ? true
        : 'unknown';
    case 'count':
      return typeof assertion.value === 'number' &&
        values.length > assertion.value
        ? false
        : 'unknown';
    case 'equals':
      return values.some((value) => value !== assertion.value)
        ? false
        : 'unknown';
    case 'matches':
      return values.some(
        (value) => !new RegExp(String(assertion.value)).test(String(value)),
      )
        ? false
        : 'unknown';
  }
}

/**
 * The values at the assertion's path. `where` names a field of the items of
 * the path's last array (`data[].status` with `created_at`: each item of
 * `data`), or of the body when the path has no array, so the items are
 * filtered before the rest of the path is read: created after the agent
 * started, and made by this run -- its `id` in a response to the confirmed
 * create. A workspace's runs share one test account, so an item another run
 * made in the same minutes is never this run's (Dbcloud's `GET
 * /v1/projects` lists both runs' projects). A new item with no `id` to read
 * (a product naming its items `ref` or `key`) can't be told apart, so when
 * the run made anything it may be the run's own.
 */
function filteredValuesAt(
  body: unknown,
  assertion: Assertion,
  run: { readonly runStartedAt: Date; readonly made: MadeByRun },
): { readonly values: unknown[]; readonly maybeOurs: boolean } {
  const where = assertion.where;
  if (where === undefined)
    return { values: valuesAt(body, assertion.path), maybeOurs: false };
  const cut = assertion.path.lastIndexOf('[]');
  const itemsPath = cut === -1 ? '' : assertion.path.slice(0, cut + 2);
  const rest = cut === -1 ? assertion.path : assertion.path.slice(cut + 2);
  const created = valuesAt(body, itemsPath).filter((item) =>
    createdAfter(item, where.field, run.runStartedAt),
  );
  const own: unknown[] = [];
  let others = 0;
  let unnamed = 0;
  for (const item of created) {
    const id = fieldOf(item, 'id');
    if (typeof id !== 'string' && typeof id !== 'number') unnamed += 1;
    else if (run.made.values.has(String(id))) own.push(item);
    else others += 1;
  }
  const madeAny = run.made.unsure || run.made.values.size > 0;
  return {
    values: own.flatMap((item) => valuesAt(item, rest)),
    // An item left out may be the run's own when the record may not show
    // everything it made, or when it has no `id` to compare.
    maybeOurs: (others > 0 && run.made.unsure) || (unnamed > 0 && madeAny),
  };
}

function valuesAt(root: unknown, path: string): unknown[] {
  let current: unknown[] = [root];
  for (const segment of path.split('.').filter((one) => one.length > 0)) {
    const each = segment.endsWith('[]');
    const name = each ? segment.slice(0, -2) : segment;
    current = current.flatMap((value) => {
      const next = name.length === 0 ? value : fieldOf(value, name);
      if (!each) return next === undefined ? [] : [next];
      return Array.isArray(next) ? (next as unknown[]) : [];
    });
  }
  return current;
}

function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/** A time given as an ISO string or as Unix seconds, after the run started. */
function createdAfter(
  item: unknown,
  field: string,
  runStartedAt: Date,
): boolean {
  const raw = fieldOf(item, field);
  const at =
    typeof raw === 'number'
      ? new Date(raw > 1e12 ? raw : raw * 1000)
      : typeof raw === 'string'
        ? new Date(raw)
        : undefined;
  return at !== undefined && at.getTime() > runStartedAt.getTime();
}
