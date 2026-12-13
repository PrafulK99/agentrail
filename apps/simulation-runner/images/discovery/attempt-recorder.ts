/**
 * The brand discovery recorder: runs INSIDE an attempt's Vercel Sandbox,
 * started by the API from the discovery image. It runs one agent on one
 * task against a customer's product and leaves the record a run leaves, in
 * the runner's own file names and line formats, written by the runner's own
 * code:
 *
 * 1. Reads its input file and deletes it, so nothing the agent starts can
 *    read the secrets it was handed.
 * 2. Starts the run's proxy (base/network-proxy/addon.py) as a proxy the
 *    tools are pointed at, listening once for the shell and once for the
 *    browser, and wraps its lines as the runner does (`seq`, `t`, `phase`).
 * 3. Starts the run's browser (browser/argus-browser) behind the browser's
 *    listener, when the task has one, and puts a saved signed-in state back
 *    into it (base/setup/restore-state.ts): the setup phase.
 * 4. Runs the agent with Playwright MCP on that browser, the task's own MCP
 *    servers and the attempt's tools, and keeps every line it prints,
 *    wrapped as the runner does. The agent's clock is kept here: Claude Code
 *    has a turn limit and no time limit. A proxy that stops under the agent
 *    stops the agent: with no proxy nothing it does is recorded.
 * 5. Once the agent has ended: sends what it spent (its last event's
 *    `modelUsage`, as printed, for the API to read), sends the signed-in
 *    state when the task asked for it and a report was accepted done, stops
 *    the browser and the proxy, masks every secret in every text file,
 *    uploads each file, then sends the report. Nothing of the record is sent
 *    before that, so nothing is stored unmasked.
 *
 * Calls to the API and to the model's host go straight out, never through
 * the proxy: the sandbox's network puts the attempt's token and the model
 * key on them, so neither is ever inside this machine.
 */

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
  createWriteStream,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { appendFile, cp, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsonLines } from '@agentrail/contracts/json-lines';
import { PassThrough, type Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

import {
  type AttemptRecorderInput,
  ATTEMPT_ENDED_BY,
  attemptAgentReportSchemas,
  attemptRecorderInputSchema,
  attemptReportEnvelope,
  BRAND_ATTEMPT_RESULTS,
  type BrowserState,
  checkAttemptReport,
  type PartState,
  readMailResponseSchema,
  saveCredentialRequestSchema,
  saveCredentialToolInputSchema,
  saveCredentialResponseSchema,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';
import { z } from 'zod';

import {
  eventEnvelopeStream,
  type PhaseTimes,
} from '../../src/record/event-stream.ts';
import {
  CdpClosedError,
  CdpCommandError,
  CdpConnectError,
} from '../base/driver/cdp.ts';
import { field, parseObject } from '../base/driver/json.ts';
import {
  NoPageShownError,
  readState,
  RestorePageError,
  type SavedBrowserState,
  restoreState,
} from '../base/setup/restore-state.ts';
import {
  keysAcceptedProblem,
  keysLifetimeProblem,
  keysStopProblem,
} from './attempt-keys-check.ts';
import { closedValuesOf, recordSecrets } from './attempt-masking.ts';
import {
  type AttemptPart,
  planRecord,
  type RecordMask,
  RETRY_MS,
  sendReport,
  uploadRecord,
} from './attempt-upload.ts';

const INPUT = '/run/argus/attempt.json';
const RECORD = '/record';
const BROWSER = '/browser';
const SHELL_LISTENER = '127.0.0.1:8080';
const BROWSER_LISTENER = '127.0.0.1:8082';
const CDP_ENDPOINT = 'http://127.0.0.1:9222';
/** What `browser/address.txt` holds, and each of the browser's lines names. */
const BROWSER_CLIENT = 'browser';
const SYSTEM_CA_BUNDLE = '/etc/ssl/certs/ca-certificates.crt';
/** What Claude Code holds for a key: the sandbox's network replaces it. */
const BROKERED_KEY_STAND_IN = 'sk-ant-replaced-by-the-sandbox-network';
/** The runner's own grace between asking a process to stop and ending it. */
const STOP_GRACE_MS = 10_000;
/** A run's `NETWORK_KILLED` (src/execution/record-parts.ts), in the report's words. */
const NETWORK_KILLED =
  'the proxy was killed at the end of its stop grace, so the connections still open then are not recorded';
/** The image's agent user (base/Dockerfile). */
const AGENT_UID = 10001;

/** The API started the recorder with an input it cannot use. */
export class AttemptInputError extends Error {
  override readonly name = 'AttemptInputError';
}

/** A part of the attempt's machine did not start, so the attempt cannot run. */
export class AttemptStartError extends Error {
  override readonly name = 'AttemptStartError';
}

export function parseInput(text: string): AttemptRecorderInput {
  const parsed = attemptRecorderInputSchema.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new AttemptInputError(
      `the attempt's input is not usable:\n${z.prettifyError(parsed.error)}`,
    );
  if (parsed.data.browserState !== undefined && !parsed.data.browser)
    throw new AttemptInputError(
      "the attempt's input has a browser state and no browser to load it into",
    );
  return parsed.data;
}

/** What each tool tells the agent it is for. The schemas are the contracts'. */
const TOOL_DESCRIPTIONS = {
  report:
    'Report how the attempt ended, citing for each step the recorded event ({ file, seq }) it rests on. A report that does not match the record is answered with what was wrong; correct it and report again.',
  save_credential:
    'Save a login, an emailed code or an API key you made or were shown, so later attempts can use it. The secret is kept out of the record.',
  read_mail:
    "Read the mail sent to this attempt's inbox since you last read it. Waits a while for mail to arrive.",
} as const;

/** The MCP tool list for the attempt's tools server, from the task's names. */
export function toolList(
  input: Pick<AttemptRecorderInput, 'kind' | 'tools'>,
): { name: string; description: string; inputSchema: unknown }[] {
  return input.tools.map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    inputSchema:
      name === 'report'
        ? z.toJSONSchema(attemptAgentReportSchemas[input.kind])
        : name === 'save_credential'
          ? z.toJSONSchema(saveCredentialToolInputSchema)
          : { type: 'object', properties: {}, additionalProperties: false },
  }));
}

// ---- processes ----

/** Runs as the image's agent user when the sandbox started us as root. */
const asAgent =
  process.getuid?.() === 0
    ? { uid: AGENT_UID, gid: AGENT_UID, env: { HOME: '/home/agent' } }
    : { env: {} };

function ended(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', (code) => resolve(code));
  });
}

/**
 * Asks a process to stop, and ends it if it has not gone by the grace.
 * Answers whether it had to be ended.
 */
async function stop(
  child: ChildProcess,
  gone: Promise<unknown>,
): Promise<boolean> {
  child.kill('SIGTERM');
  let killed = false;
  const forced = setTimeout(() => {
    killed = true;
    child.kill('SIGKILL');
  }, STOP_GRACE_MS);
  await gone;
  clearTimeout(forced);
  return killed;
}

/**
 * Whether a process printed anything before its output ended, noticed as a
 * run's runner notices it (`attach` in src/container/agent-container.ts):
 * by a `data` listener, never a `readline` closed after the first line,
 * which pauses the stream and so stops whatever else reads it. The stream
 * keeps flowing; the caller reads it to the end.
 */
function printed(stream: Readable): Promise<boolean> {
  return new Promise((resolve) => {
    stream.once('data', () => resolve(true));
    stream.once('end', () => resolve(false));
  });
}

/** The file's text, or nothing when it has not been written. */
async function textOf(path: string): Promise<string> {
  return readFile(path, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return '';
    throw error;
  });
}

export type AgentEnding = {
  readonly by: (typeof ATTEMPT_ENDED_BY)[number];
  readonly exitCode: number | null;
  readonly costUsd: number | null;
};

/**
 * How an agent's run ended, from its exit and its own last event. Exported
 * for its test; `runAgent` is the only caller.
 */
export function endingOf(input: {
  readonly spawned: boolean;
  /** The recorder stopped it (the proxy stopped under it). */
  readonly stopped: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly lastResult: unknown;
}): AgentEnding {
  if (!input.spawned)
    return { by: 'could_not_start', exitCode: null, costUsd: null };
  const subtype = field(input.lastResult, 'subtype');
  const cost = field(input.lastResult, 'total_cost_usd');
  return {
    by: input.stopped
      ? 'interrupted'
      : input.timedOut
        ? 'time_budget'
        : subtype === 'error_max_turns'
          ? 'turn_limit'
          : input.exitCode === 0
            ? 'agent'
            : 'agent_failed',
    exitCode: input.exitCode,
    costUsd: typeof cost === 'number' ? cost : null,
  };
}

/**
 * How the agent ended, and what it spent: its own last event's `modelUsage`,
 * as it printed it, absent when it printed no last event (it was stopped
 * first) or no usage. The recorder does not read it; the API does.
 */
export interface AgentRun {
  readonly ending: AgentEnding;
  readonly modelUsage: unknown;
}

/**
 * Runs the agent until it exits, its time budget passes or `stopped` is
 * aborted, writing what it prints to the record. Exported for its test.
 */
export async function runAgent(input: {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly timeBudgetMs: number;
  readonly streamPath: string;
  readonly stderrPath: string;
  readonly stopped?: AbortSignal;
  readonly spawnOptions?: { readonly uid?: number; readonly gid?: number };
}): Promise<AgentRun> {
  const child = spawn(input.command, input.args, {
    ...input.spawnOptions,
    cwd: input.cwd,
    env: input.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let spawned = false;
  child.once('spawn', () => {
    spawned = true;
  });
  const gone = ended(child);
  let lastResult: unknown;
  // The agent's own last event says why it ended and what it cost.
  const resultStream = child.stdout.pipe(new PassThrough());
  const readResult = (async () => {
    for await (const line of jsonLines(resultStream)) {
      const event = parseObject(line);
      if (field(event, 'type') === 'result') lastResult = event;
    }
  })();
  const stream = createWriteStream(input.streamPath);
  const stderr = createWriteStream(input.stderrPath);
  const written = Promise.all([
    readResult,
    new Promise<void>((done) => stream.once('close', () => done())),
    new Promise<void>((done) => stderr.once('close', () => done())),
  ]);
  child.stdout.pipe(eventEnvelopeStream(() => new Date())).pipe(stream);
  child.stderr.pipe(stderr);

  let timedOut = false;
  const budget = AbortSignal.timeout(input.timeBudgetMs);
  const stopAtBudget = (): void => {
    timedOut = true;
    void stop(child, gone);
  };
  let stopped = false;
  const stopFromOutside = (): void => {
    stopped = true;
    void stop(child, gone);
  };
  budget.addEventListener('abort', stopAtBudget);
  input.stopped?.addEventListener('abort', stopFromOutside);
  // A signal aborted before this point never fires its listener: the proxy
  // stopped while the browser or the restore was still starting.
  if (input.stopped?.aborted === true) stopFromOutside();
  const exitCode = await gone;
  budget.removeEventListener('abort', stopAtBudget);
  input.stopped?.removeEventListener('abort', stopFromOutside);
  await written;
  return {
    ending: endingOf({ spawned, stopped, exitCode, timedOut, lastResult }),
    modelUsage: field(lastResult, 'modelUsage'),
  };
}

// ---- the parts of the attempt ----

interface Proxy {
  readonly gone: Promise<number | null>;
  /** Every credential the proxy saw: an Authorization value, a HttpOnly Set-Cookie value. */
  readonly captured: Promise<Set<string>>;
  /** Answers whether it had to be killed at the end of its grace. */
  stop(): Promise<boolean>;
}

export async function readProxyCredentials(
  input: Readable,
): Promise<Set<string>> {
  const seen = new Set<string>();
  for await (const line of jsonLines(input)) {
    const value: unknown = JSON.parse(line);
    if (typeof value === 'string' && value !== '') seen.add(value);
  }
  return seen;
}

async function startProxy(
  input: AttemptRecorderInput,
  phases: PhaseTimes,
): Promise<Proxy> {
  // Its lines arrive on descriptor 3 and become network.jsonl; the
  // credentials it sees arrive on descriptor 4 and are only remembered.
  const upstream = URL.parse(process.env.AGENTRAIL_SANDBOX_UPSTREAM ?? '');
  const mode = upstream ? `upstream:${upstream.origin}` : 'regular';
  const ca = upstream ? process.env.NODE_EXTRA_CA_CERTS : SYSTEM_CA_BUNDLE;
  const proxy = spawn(
    '/opt/argus/mitmproxy/bin/mitmdump',
    [
      '--mode',
      `${mode}@${SHELL_LISTENER}`,
      ...(input.browser ? ['--mode', `${mode}@${BROWSER_LISTENER}`] : []),
      '--set',
      `confdir=${await mkdtemp(join(tmpdir(), 'argus-mitmproxy-'))}`,
      '--set',
      'flow_detail=0',
      '--set',
      'termlog_verbosity=warn',
      // The sandbox's firewall terminates TLS for every host a network rule
      // changes (our API, the model provider) and re-signs it with its own
      // CA, which the system bundle holds. mitmproxy checks the server's
      // certificate against its bundled certifi list unless told otherwise,
      // so the browser's calls to those hosts failed "certificate verify
      // failed" (Agentrail's app, 2026-11-23).
      '--set',
      `ssl_verify_upstream_trusted_ca=${ca ?? SYSTEM_CA_BUNDLE}`,
      ...(upstream
        ? ['--upstream-auth', `${upstream.username}:${upstream.password}`]
        : []),
      '-s',
      '/usr/local/lib/argus/network-proxy/addon.py',
    ],
    {
      ...asAgent,
      env: {
        ...process.env,
        ...asAgent.env,
        ARGUS_PROXY: JSON.stringify({
          // The proxy keeps a product host's exchanges whole by host alone:
          // a place under a path (`github.com/acme/tool`) is kept by its
          // host, so its answers are in the record for the check to read.
          // `*` and `*.acme.com` pass as they are: the proxy reads them as
          // `isProductHost` does (network-proxy/site_hosts.py).
          productHosts: [
            ...new Set(
              input.productHosts.map((entry) =>
                entry.startsWith('*') ? entry : (entry.split('/')[0] ?? entry),
              ),
            ),
          ],
          listenerClients: { [`${mode}@${BROWSER_LISTENER}`]: BROWSER_CLIENT },
        }),
        ARGUS_SECRETS_FD: '4',
      },
      stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'pipe'],
    },
  );
  const gone = ended(proxy);
  const lines = proxy.stdio[3] as Readable;
  const network = createWriteStream(join(RECORD, 'network.jsonl'));
  const written = new Promise<void>((done) =>
    network.once('close', () => done()),
  );
  lines.pipe(eventEnvelopeStream(() => new Date(), phases)).pipe(network);
  const captured = Promise.all([
    written,
    readProxyCredentials(proxy.stdio[4] as Readable),
  ]).then(([, seen]) => seen);
  // The addon's first line says every listener is up and its CA is written.
  if (!(await printed(lines)))
    throw new AttemptStartError(
      `the proxy ended before it was listening (exit ${String(await gone)})`,
    );
  return {
    gone,
    captured,
    stop: () => stop(proxy, gone),
  };
}

interface Browser {
  readonly gone: Promise<number | null>;
  stop(): Promise<boolean>;
}

/**
 * The browser behind the proxy's browser listener; with no browser the
 * run's CA is trusted here instead, for the shell's tools.
 */
async function startBrowser(
  input: AttemptRecorderInput,
): Promise<Browser | undefined> {
  if (!input.browser) {
    const trusted = spawnSync(
      'bash',
      ['-c', 'source /usr/local/lib/argus-trust-run-ca.sh && trust_run_ca'],
      { ...asAgent, env: { ...process.env, ...asAgent.env }, stdio: 'inherit' },
    );
    if (trusted.status !== 0)
      throw new AttemptStartError("the run's CA could not be trusted");
    return undefined;
  }
  const browser = spawn('/usr/local/bin/argus-browser', [], {
    ...asAgent,
    env: {
      ...process.env,
      ...asAgent.env,
      ARGUS_BROWSER_PROXY: `http://${BROWSER_LISTENER}`,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const gone = ended(browser);
  // Its first line says CDP is up. The rest is operational: read and
  // dropped, as a run drops it, so the browser never blocks writing it.
  const up = printed(browser.stdout);
  browser.stdout.resume();
  if (!(await up))
    throw new AttemptStartError(
      `the browser ended before it was up (exit ${String(await gone)})`,
    );
  return { gone, stop: () => stop(browser, gone) };
}

/**
 * Puts the task's saved state into the browser and writes the setup line,
 * with no value of any cookie or item. Answers what went wrong, if it did.
 */
async function restoreIfGiven(
  state: BrowserState | undefined,
): Promise<string | undefined> {
  if (state === undefined) return undefined;
  try {
    const restored = await restoreState({
      cdpEndpoint: CDP_ENDPOINT,
      state,
    });
    await appendFile(
      join(RECORD, 'setup.jsonl'),
      `${JSON.stringify({
        step: 'restore_state',
        cookies: restored.cookies,
        origins: restored.origins,
        page: restored.page ?? null,
        // Left out of the line when Chromium and the product said nothing.
        notLoaded: restored.notLoaded,
        at: new Date().toISOString(),
      })}\n`,
    );
    return undefined;
  } catch (error) {
    if (
      error instanceof RestorePageError ||
      error instanceof CdpCommandError ||
      error instanceof CdpClosedError ||
      error instanceof CdpConnectError
    )
      return `the saved signed-in state could not be loaded: ${error.message}`;
    throw error;
  }
}

/** A call to one of the attempt's routes: its answer, or that none came. */
type RouteAnswer =
  | { readonly ok: true; readonly status: number; readonly text: string }
  | { readonly ok: false; readonly status: number; readonly text: string }
  | { readonly ok: false; readonly unreachable: string };

async function callRoute(
  url: string,
  method: 'POST' | 'PUT',
  body: unknown,
): Promise<RouteAnswer> {
  try {
    const response = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return response.ok
      ? { ok: true, status: response.status, text }
      : { ok: false, status: response.status, text };
  } catch (error) {
    // `fetch` fails with a TypeError when the API cannot be reached.
    if (error instanceof TypeError)
      return { ok: false, unreachable: error.message };
    throw error;
  }
}

interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
}

/** The host of the page a loaded state was signed in on. */
function signedInHostOf(url: string | undefined): string | undefined {
  return url === undefined ? undefined : (hostOf(url) ?? undefined);
}

/** A route that refused the call, or could not be reached, as a tool error. */
function refused(
  answer: Exclude<RouteAnswer, { readonly ok: true }>,
): ToolAnswer {
  return 'unreachable' in answer
    ? {
        text: `Agentrail could not be reached (${answer.unreachable}). Try again.`,
        isError: true,
      }
    : {
        text: `Agentrail answered ${String(answer.status)}: ${answer.text}`,
        isError: true,
      };
}

/** The API says the inbox could not be read: AgentMail's outage, by name. */
function inboxDown(
  answer: Exclude<RouteAnswer, { readonly ok: true }>,
): boolean {
  if ('unreachable' in answer || answer.status !== 503) return false;
  try {
    const body = JSON.parse(answer.text) as { code?: unknown };
    return body.code === 'UPSTREAM_UNAVAILABLE';
  } catch (error) {
    // A 503 whose body is not JSON (a proxy's page) is not the API's word.
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/** A done report whose signed-in evidence is a page the browser opened. */
export function signedInOnPage(report: unknown): boolean {
  if (typeof report !== 'object' || report === null) return false;
  const signedIn = (report as { signedIn?: unknown }).signedIn;
  if (typeof signedIn !== 'object' || signedIn === null) return false;
  const event = (signedIn as { event?: unknown }).event;
  return (
    typeof event === 'object' &&
    event !== null &&
    (event as { file?: unknown }).file === 'pages'
  );
}

/** What the attempt's tools have gathered by the time the agent ends. */
interface ToolsState {
  /** The agent's part of the report, from its last accepted `report`. */
  accepted: unknown;
  /** The browser's state read when a report was accepted done. */
  doneState: SavedBrowserState | undefined;
  /** Why the state could not be read then, for the browser part's note. */
  doneStateProblem: string | undefined;
  /** Each accepted "save credential", with no secret. */
  readonly saved: {
    surfaceEntityId: string;
    kind: 'login' | 'emailed_code' | 'api_key';
    howSupplied: unknown;
  }[];
  readonly savedSecrets: string[];
  /** Each mail's text, and each `read_mail` answer as the agent was given it. */
  readonly mailTexts: string[];
  readonly mailAnswers: Set<string>;
  /**
   * The last "read my mail" ended without the inbox read, for any reason on
   * our side (AgentMail's outage, or any other refusal from our API): a
   * stop of any reason then ends as ours. A later read that reaches the inbox
   * clears it.
   */
  mailUnreadable: boolean;
}

export function attemptTools(input: {
  readonly task: AttemptRecorderInput;
  readonly attemptUrl: string;
  readonly agentStartedAt: () => Date;
}): {
  readonly state: ToolsState;
  call(name: unknown, args: unknown): Promise<ToolAnswer>;
} {
  const { task, attemptUrl } = input;
  const state: ToolsState = {
    accepted: null,
    doneState: undefined,
    doneStateProblem: undefined,
    saved: [],
    savedSecrets: [],
    mailTexts: [],
    mailAnswers: new Set(),
    mailUnreadable: false,
  };
  /**
   * The `after` "read my mail" sends: none until a read returns mail, so the
   * API reads from the attempt's own window (which can start before the
   * agent did); then the newest `received` handed over.
   */
  let mailAfter: Date | undefined;
  /** Every message id handed over: two can share one whole-second stamp. */
  const mailSeen = new Set<string>();

  const report = async (args: unknown): Promise<ToolAnswer> => {
    const parsed = attemptAgentReportSchemas[task.kind].safeParse(args);
    if (!parsed.success)
      return {
        text: `The report was not taken. Correct it and report again:\n${z.prettifyError(parsed.error)}`,
        isError: true,
      };
    const [stream, network, pages, cdp] = await Promise.all([
      textOf(join(RECORD, 'stream.jsonl')),
      textOf(join(RECORD, 'network.jsonl')),
      textOf(join(BROWSER, 'pages.jsonl')),
      textOf(join(BROWSER, 'cdp-commands.jsonl')),
    ]);
    const checked = checkAttemptReport(
      parsed.data,
      {
        stream,
        network,
        pages,
        cdp,
        agentStartedAt: input.agentStartedAt().toISOString(),
        // The agent is still running when it reports.
        agentEndedAt: new Date().toISOString(),
        productHosts: task.productHosts,
        literalFields: task.literalFields,
        ...(task.outcomeFiles === undefined
          ? {}
          : { outcomeFiles: task.outcomeFiles }),
        ...(task.stepsInOrder === undefined
          ? {}
          : { stepsInOrder: task.stepsInOrder }),
      },
      BRAND_ATTEMPT_RESULTS,
    );
    if (!checked.ok)
      return {
        text: `The report was not taken. Correct it and report again:\n- ${checked.problems.join('\n- ')}`,
        isError: true,
      };
    const keysProblem =
      task.kind === 'keys'
        ? (keysAcceptedProblem({
            report: parsed.data,
            network,
            keys: [...Object.values(task.environment), ...state.savedSecrets],
            surfaceHosts: task.surfaceHosts,
          }) ??
          keysLifetimeProblem({
            report: parsed.data,
            network,
            handed: Object.values(task.environment),
            saved: state.savedSecrets,
          }) ??
          keysStopProblem({
            report: parsed.data,
            stream,
            network,
            pages,
            signedInHost: signedInHostOf(task.browserState?.signedInUrl),
            productHosts: task.productHosts,
            surfaceHosts: task.surfaceHosts,
            docsPaths: task.docsPaths,
          }))
        : null;
    if (keysProblem !== null)
      return {
        text: `The report was not taken. Correct it and report again:\n- ${keysProblem}`,
        isError: true,
      };
    state.accepted = parsed.data;
    state.doneState = undefined;
    state.doneStateProblem = undefined;
    // Only a sign-in the browser shows: a sign-in made by requests (a
    // `network` citation) leaves the browser blank, and a blank state would
    // be kept on the login as if it were signed in.
    if (
      task.saveBrowserState &&
      parsed.data.result === 'done' &&
      signedInOnPage(parsed.data)
    ) {
      // Read now, while the page the agent says it is done on is shown. The
      // origins the setup restored are read too, open in a tab or not: the
      // API keeps the state it is sent whole.
      try {
        state.doneState = await readState({
          cdpEndpoint: CDP_ENDPOINT,
          origins: task.browserState?.origins.map(({ origin }) => origin) ?? [],
        });
      } catch (error) {
        if (
          error instanceof NoPageShownError ||
          // A restored origin's blank page that never loaded.
          error instanceof RestorePageError ||
          error instanceof CdpCommandError ||
          error instanceof CdpClosedError ||
          error instanceof CdpConnectError
        )
          state.doneStateProblem = `the signed-in state could not be read: ${error.message}`;
        else throw error;
      }
    }
    // An explorer reports early as its safety net and a job agent reports
    // located before done, so neither is told to stop (explore-attempts LLD
    // D5, D7).
    return {
      text: 'The report was taken. A later report replaces it.',
      isError: false,
    };
  };

  const saveCredential = async (args: unknown): Promise<ToolAnswer> => {
    const asked = saveCredentialToolInputSchema.safeParse(args);
    if (!asked.success)
      return {
        text: `Nothing was saved. Correct the call and save again:\n${z.prettifyError(asked.error)}`,
        isError: true,
      };
    // A key handed in is named, never written by the agent: filled here
    // from the task's own environment, so its text never enters the stream.
    const { secretFromEnv, ...given } = asked.data;
    const filled =
      secretFromEnv === undefined ||
      !Object.hasOwn(task.environment, secretFromEnv)
        ? undefined
        : task.environment[secretFromEnv];
    if (secretFromEnv !== undefined && filled === undefined)
      return {
        text: `Nothing was saved: no key was handed to you as ${secretFromEnv}.`,
        isError: true,
      };
    const parsed = saveCredentialRequestSchema.safeParse(
      filled === undefined ? given : { ...given, secret: filled },
    );
    if (!parsed.success)
      return {
        text: `Nothing was saved. Correct the call and save again:\n${z.prettifyError(parsed.error)}`,
        isError: true,
      };
    // On the list before it leaves this process, so it is masked in
    // everything stored, wherever it appeared before.
    if (parsed.data.secret !== undefined)
      state.savedSecrets.push(parsed.data.secret);
    const answer = await callRoute(
      `${attemptUrl}/credentials`,
      'POST',
      parsed.data,
    );
    if (!answer.ok) return refused(answer);
    const saved = saveCredentialResponseSchema.parse(JSON.parse(answer.text));
    state.saved.push({
      surfaceEntityId: saved.surfaceEntityId,
      kind: parsed.data.kind,
      howSupplied: parsed.data.howSupplied ?? null,
    });
    return { text: answer.text, isError: false };
  };

  const readMail = async (): Promise<ToolAnswer> => {
    const holdUntil = Date.now() + (task.mailWaitMs ?? 0);
    for (;;) {
      const answer = await callRoute(`${attemptUrl}/mail`, 'POST', {
        ...(mailAfter === undefined ? {} : { after: mailAfter.toISOString() }),
        seen: [...mailSeen],
      });
      // The API unreachable or failing (a deploy, or AgentMail down) is asked
      // again within the wait. A read that ends without the inbox read, for
      // any reason on our side, marks the report: the agent's "the mail did
      // not arrive" cannot be trusted then, and ends as ours (our failures
      // are never the product's). AgentMail's own outage, which the API
      // names (503 UPSTREAM_UNAVAILABLE), hands the agent no mail; anything
      // else hands it the API's refusal.
      const failing =
        !answer.ok && ('unreachable' in answer || answer.status >= 500);
      if (failing && Date.now() < holdUntil) {
        await delay(Math.min(RETRY_MS, holdUntil - Date.now()));
        continue;
      }
      if (failing && inboxDown(answer)) {
        state.mailUnreadable = true;
        const none = JSON.stringify({ messages: [] });
        state.mailAnswers.add(none);
        return { text: none, isError: false };
      }
      if (!answer.ok) {
        state.mailUnreadable = true;
        return refused(answer);
      }
      const { messages } = readMailResponseSchema.parse(
        JSON.parse(answer.text),
      );
      if (messages.length > 0 || Date.now() >= holdUntil) {
        // The inbox was read: an earlier outage no longer stands for the
        // mail the agent relies on (parent's decision, Q-1).
        state.mailUnreadable = false;
        for (const message of messages) {
          state.mailTexts.push(message.text);
          mailSeen.add(message.id);
          const received = new Date(message.received);
          if (mailAfter === undefined || received > mailAfter)
            mailAfter = received;
        }
        state.mailAnswers.add(answer.text);
        return { text: answer.text, isError: false };
      }
      await delay(Math.min(RETRY_MS, holdUntil - Date.now()));
    }
  };

  return {
    state,
    call(name, args) {
      if (!task.tools.some((tool) => tool === name))
        return Promise.resolve({
          text: 'This attempt has no such tool.',
          isError: true,
        });
      switch (name) {
        case 'report':
          return report(args);
        case 'save_credential':
          return saveCredential(args);
        default:
          return readMail();
      }
    },
  };
}

/**
 * Sends the state read when the report was accepted done: to the last login
 * the attempt saved (a key it saved after the login is not where a browser
 * signs in), else to the task's `stateSurfaceEntityId` (a sign-in that saved
 * nothing). Answers the browser part's note when it was not taken.
 */
/** What the agent reads when one of its tools failed on our side. */
export const TOOL_FAILED_TEXT =
  'This tool failed because of a problem on our side. Go on without it.';

/**
 * One call from the agent's tools process, answered as the line its socket
 * sends back. A failure of ours inside a tool (an answer our schema refuses,
 * a file we cannot read, a line that is not JSON) never escapes: unanswered,
 * it would end the recorder on an unhandled rejection, before the record is
 * uploaded or the report sent. It is answered to the agent as a tool error
 * and kept as a problem of the stream, so the record says the agent saw a
 * failure of ours and the attempt ends as ours.
 */
export async function answerToolCall(
  tools: Pick<ReturnType<typeof attemptTools>, 'call'>,
  asked: string,
  problem: (said: string) => void,
): Promise<string> {
  try {
    const question = parseObject(asked);
    const { text, isError } = await tools.call(
      field(question, 'name'),
      field(question, 'arguments'),
    );
    return JSON.stringify({ content: [{ type: 'text', text }], isError });
  } catch (error: unknown) {
    problem(
      `a tool failed on our side: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
    );
    return JSON.stringify({
      content: [{ type: 'text', text: TOOL_FAILED_TEXT }],
      isError: true,
    });
  }
}

export async function sendBrowserState(
  attemptUrl: string,
  tools: ToolsState,
  stateSurfaceEntityId: string | undefined,
): Promise<string | undefined> {
  if (tools.doneStateProblem !== undefined) return tools.doneStateProblem;
  if (tools.doneState === undefined) return undefined;
  const surfaceEntityId =
    tools.saved.findLast((one) => one.kind !== 'api_key')?.surfaceEntityId ??
    stateSurfaceEntityId;
  if (surfaceEntityId === undefined)
    return 'the signed-in state was not sent: no login was saved to keep it with';
  for (;;) {
    const answer = await callRoute(`${attemptUrl}/browser-state`, 'PUT', {
      ...tools.doneState,
      surfaceEntityId,
    });
    // An API that cannot be reached, or a 5xx (a deploy), is tried again,
    // as the upload tries.
    if ('unreachable' in answer || answer.status >= 500) {
      await delay(RETRY_MS);
      continue;
    }
    if (answer.ok) return undefined;
    return `the signed-in state was refused: the API answered ${String(answer.status)}: ${answer.text}`;
  }
}

/**
 * Sends what the agent spent, once, as its last event printed it. An API
 * that cannot be reached, or a 5xx, is tried again; one that refuses the
 * body has reported why (Sentry, with what did not fit), and the refusal is
 * written to the recorder's own stderr, so the attempt goes on to its record.
 */
export async function sendModelUsage(
  attemptUrl: string,
  usage: { readonly agentEndedAt: string; readonly modelUsage: unknown },
): Promise<void> {
  for (;;) {
    const answer = await callRoute(`${attemptUrl}/usage`, 'POST', usage);
    if ('unreachable' in answer || answer.status >= 500) {
      await delay(RETRY_MS);
      continue;
    }
    if (!answer.ok)
      process.stderr.write(
        `The agent's usage was refused: the API answered ${String(answer.status)}: ${answer.text}\n`,
      );
    return;
  }
}

// ---- the attempt ----

async function main(): Promise<void> {
  const input = parseInput(readFileSync(INPUT, 'utf8'));
  rmSync(INPUT);
  const attemptUrl = `${input.apiOrigin}/internal/brand-attempts/${input.attemptId}`;
  const problems = new Map<AttemptPart, string>();
  const phases: PhaseTimes = {
    agentStartedAt: undefined,
    stateReadsStartedAt: undefined,
  };
  await mkdir(join(RECORD, 'session'), { recursive: true });

  const proxy = await startProxy(input, phases);
  let proxyStopping = false;
  /** Aborted when the proxy stops by itself: the agent is stopped with it. */
  const proxyDied = new AbortController();
  /** When the proxy stopped under the agent: the agent's end, as we stopped it. */
  let proxyDiedAt: Date | undefined;
  void proxy.gone.then((code) => {
    if (proxyStopping) return;
    problems.set(
      'network',
      `the proxy stopped by itself (exit ${String(code)})`,
    );
    proxyDiedAt = new Date();
    proxyDied.abort();
  });

  const browser = await startBrowser(input);
  let browserStopping = false;
  void browser?.gone.then((code) => {
    if (!browserStopping)
      problems.set(
        'browser',
        `the browser stopped by itself (exit ${String(code)})`,
      );
  });
  const setupProblem = await restoreIfGiven(input.browserState);
  if (setupProblem !== undefined) problems.set('setup', setupProblem);

  // The attempt's tools: the server's list, and the socket it calls us on.
  const run = await mkdtemp(join(tmpdir(), 'argus-attempt-'));
  const toolsFile = join(run, 'tools.json');
  const toolsSocket = join(run, 'tools.sock');
  const mcpFile = join(run, 'mcp.json');
  writeFileSync(toolsFile, JSON.stringify(toolList(input)), { mode: 0o644 });
  const tools = attemptTools({
    task: input,
    attemptUrl,
    // The tools are reachable only while the agent runs.
    agentStartedAt: () => {
      if (phases.agentStartedAt === undefined)
        throw new Error('a tool was called before the agent was started');
      return phases.agentStartedAt;
    },
  });
  const toolsServer = createServer((socket) => {
    let asked = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      asked += chunk;
      if (!asked.includes('\n')) return;
      void answerToolCall(tools, asked, (said) => {
        if (!problems.has('stream')) problems.set('stream', said);
      }).then((answer) => socket.end(answer));
    });
  });
  await new Promise<void>((listening) => {
    toolsServer.listen(toolsSocket, listening);
  });
  writeFileSync(
    mcpFile,
    JSON.stringify({
      mcpServers: {
        ...Object.fromEntries(
          input.mcpServers.map((server) => [
            server.name,
            { type: 'http', url: server.url, headers: server.headers },
          ]),
        ),
        ...(input.browser
          ? {
              playwright: {
                type: 'stdio',
                command: 'playwright-mcp',
                args: ['--cdp-endpoint', CDP_ENDPOINT],
              },
            }
          : {}),
        agentrail: {
          type: 'stdio',
          command: 'node',
          args: ['/usr/local/lib/argus/discovery/attempt-tools.ts'],
          env: {
            AGENTRAIL_TOOLS_FILE: toolsFile,
            AGENTRAIL_TOOLS_SOCKET: toolsSocket,
          },
        },
      },
    }),
    { mode: 0o644 },
  );

  const version = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  const directHosts = [
    'localhost',
    '127.0.0.1',
    new URL(input.apiOrigin).hostname,
    input.modelHost,
  ].join(',');
  const shellProxy = `http://${SHELL_LISTENER}`;
  const workspace = '/home/agent/work';
  await mkdir(workspace, { recursive: true });
  const agentStartedAt = new Date();
  phases.agentStartedAt = agentStartedAt;
  const { ending, modelUsage } = await runAgent({
    command: 'claude',
    args: [
      '--print',
      input.prompt,
      '--verbose',
      '--output-format',
      'stream-json',
      '--model',
      input.model,
      '--max-turns',
      String(input.maxTurns),
      '--dangerously-skip-permissions',
      '--mcp-config',
      mcpFile,
      '--strict-mcp-config',
    ],
    cwd: workspace,
    spawnOptions: asAgent,
    env: {
      ...process.env,
      ...asAgent.env,
      ...input.environment,
      HTTPS_PROXY: shellProxy,
      HTTP_PROXY: shellProxy,
      https_proxy: shellProxy,
      http_proxy: shellProxy,
      // On Docker the host gateway is upstream of the recording proxy.
      // Sending the model directly would bypass its credential rule.
      NO_PROXY: process.env.AGENTRAIL_SANDBOX_UPSTREAM
        ? '127.0.0.1,localhost'
        : directHosts,
      no_proxy: process.env.AGENTRAIL_SANDBOX_UPSTREAM
        ? '127.0.0.1,localhost'
        : directHosts,
      // The system bundle holds the run's CA and the sandbox network's own.
      NODE_EXTRA_CA_CERTS: SYSTEM_CA_BUNDLE,
      SSL_CERT_FILE: SYSTEM_CA_BUNDLE,
      REQUESTS_CA_BUNDLE: SYSTEM_CA_BUNDLE,
      ANTHROPIC_API_KEY: BROKERED_KEY_STAND_IN,
      ANTHROPIC_MODEL: input.model,
      // Claude Code's own traffic -- telemetry, error reports, auto-updates --
      // went through the shell's listener and into network.jsonl as if it
      // were the agent's work (I1 Run 1, 2026-11-20: posts to a Datadog log
      // intake). Claude Code's documented switch for all of it
      // (code.claude.com/docs/en/env-vars).
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
    timeBudgetMs: input.timeBudgetMs,
    stopped: proxyDied.signal,
    streamPath: join(RECORD, 'stream.jsonl'),
    stderrPath: join(RECORD, 'stderr.log'),
  });
  const agentEndedAt =
    ending.by === 'interrupted' && proxyDiedAt !== undefined
      ? proxyDiedAt
      : new Date();
  // A request that begins from here on is not the agent's.
  phases.stateReadsStartedAt = agentEndedAt;
  toolsServer.close();
  // Before anything else is sent: an attempt whose record is refused
  // still keeps what its agent spent.
  if (modelUsage !== undefined)
    await sendModelUsage(attemptUrl, {
      agentEndedAt: agentEndedAt.toISOString(),
      modelUsage,
    });

  const stateProblem = await sendBrowserState(
    attemptUrl,
    tools.state,
    input.stateSurfaceEntityId,
  );
  if (stateProblem !== undefined && !problems.has('browser'))
    problems.set('browser', stateProblem);
  if (browser !== undefined) {
    browserStopping = true;
    await browser.stop();
    writeFileSync(join(BROWSER, 'address.txt'), `${BROWSER_CLIENT}\n`);
  }
  proxyStopping = true;
  if ((await proxy.stop()) && !problems.has('network'))
    problems.set('network', NETWORK_KILLED);
  const seen = await proxy.captured;
  // The transcript, and the tool results Claude Code keeps on disk and not
  // in its stream (claude-code/entrypoint.sh, collect_session).
  await cp(
    '/home/agent/.claude/projects',
    join(RECORD, 'session', 'projects'),
    { recursive: true },
  ).catch((error: unknown) => {
    // An agent that never started wrote none.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  });

  await finish({
    input,
    attemptUrl,
    problems,
    seen,
    tools: tools.state,
    ended: {
      ...ending,
      agentVersion: version.status === 0 ? version.stdout.trim() : null,
      agentStartedAt,
      agentEndedAt,
    },
  });
}

/**
 * Masks and uploads the record, then sends the report: how the agent ended,
 * what each part holds, the credentials saved and the agent's own part.
 */
async function finish(context: {
  readonly input: AttemptRecorderInput;
  readonly attemptUrl: string;
  readonly problems: Map<AttemptPart, string>;
  readonly seen: Iterable<string>;
  readonly tools: ToolsState;
  readonly ended: AgentEnding & {
    readonly agentVersion: string | null;
    readonly agentStartedAt: Date;
    readonly agentEndedAt: Date;
  };
}): Promise<void> {
  const { input, attemptUrl, problems, tools, ended } = context;
  const network = await textOf(join(RECORD, 'network.jsonl'));
  const secrets = recordSecrets({
    handedIn: input.secrets,
    environment: input.environment,
    loadedCookies: input.browserState?.cookies ?? [],
    seen: context.seen,
    saved: tools.savedSecrets,
    mailTexts: tools.mailTexts,
    recordTexts: [
      await textOf(join(RECORD, 'stream.jsonl')),
      network,
      await textOf(join(BROWSER, 'cdp-commands.jsonl')),
    ],
    network,
  });
  const mask: RecordMask = { ...secrets, mailAnswers: tools.mailAnswers };
  const uploaded = await uploadRecord({
    files: await planRecord({
      record: RECORD,
      browser: input.browser ? BROWSER : undefined,
      session: join(RECORD, 'session'),
    }),
    mask,
    attemptUrl,
  });
  if (uploaded.refused) return;
  for (const [part, said] of uploaded.problems)
    if (!problems.has(part)) problems.set(part, said);
  const partState = (part: AttemptPart): PartState => {
    const note = problems.get(part);
    if (note !== undefined) return { state: 'incomplete', note };
    if (
      (part === 'setup' && input.browserState === undefined) ||
      (part === 'browser' && !input.browser)
    )
      return { state: 'not_applicable' };
    return { state: 'complete' };
  };
  // An agent that never started has no times: none is invented.
  const started = ended.by !== 'could_not_start';
  await sendReport({
    report: {
      ended: {
        ...ended,
        agentStartedAt: started ? ended.agentStartedAt.toISOString() : null,
        agentEndedAt: started ? ended.agentEndedAt.toISOString() : null,
      },
      recordParts: {
        stream: partState('stream'),
        stderr: partState('stderr'),
        network: partState('network'),
        setup: partState('setup'),
        browser: partState('browser'),
        session: partState('session'),
      },
      saved: tools.saved,
      mailUnreadable: tools.mailUnreadable,
      agent: tools.accepted,
    },
    mask,
    closed: closedValuesOf(
      z.toJSONSchema(
        attemptReportEnvelope(attemptAgentReportSchemas[input.kind]),
      ),
    ),
    attemptUrl,
  });
}

if (import.meta.main) {
  await main();
  process.exit(0);
}
