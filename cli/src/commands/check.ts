// `agentrail check <url>`: the open-source Agent Readiness check, run on this
// machine. It contacts only the site it scans (and the hosts that site
// publishes for agents): no Agentrail server, no account, no telemetry and no
// update check. Nothing it imports reaches the CLI's session, telemetry or
// update code; ESLint and test/check-isolation.test.ts hold it to that.
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import {
  decideSiteFacts,
  scoreScan,
  siteEvidence,
  unansweredLookups,
} from '@agentrail/agent-readiness';
import type { Observation, Surface } from '@agentrail/readiness-contracts';
import {
  SiteFailureError,
  canonicalUrl,
  collectSite,
  emulatedUserAgents,
  honestUserAgents,
  localUrlPolicy,
  type UrlPolicy,
} from '@agentrail/readiness-probe';

import {
  BaselineError,
  compareBaseline,
  readBaseline,
  signed,
  type Baseline,
  type BaselineComparison,
} from '../check/baseline.js';
import { fixPrompt } from '../check/fix-prompt.js';
import {
  buildReport,
  colors,
  failing,
  plain,
  renderMarkdown,
  renderTable,
  terminalSafe,
} from '../check/report.js';
import { causeOf, CliError, EXIT, type ExitCode } from '../errors.js';
import { VERSION } from '../version.js';

export interface CheckStream {
  write(text: string): void;
  readonly isTTY: boolean;
}

/** What `check` reads from and writes to: nothing else of the CLI's runtime. */
export interface CheckIo {
  readonly stdout: CheckStream;
  readonly stderr: CheckStream;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const FORMATS = ['table', 'json', 'markdown'] as const;
type Format = (typeof FORMATS)[number];

const DEFAULT_TIMEOUT_SECONDS = 120;

const ISSUES_URL = 'https://github.com/agentrail-co/agentrail/issues';

export const CHECK_HELP = `Usage: agentrail check <url> [options]

Test whether AI agents can discover, read, and use a site, its docs, API and
MCP server. Runs on this machine: it contacts only the URLs you give it (and
the hosts those sites publish for agents), never Agentrail. No account needed.

Works on a local dev server (http://localhost:3000), a preview, or production.

Options:
  --docs <url>          Also read your docs site (a second surface).
  --api <url>           Also read your app or API origin (the "app" surface).
  --emulate-agents      Ask as named AI agents (ChatGPT-User and others) too,
                        to test how robots.txt rules and WAFs treat them.
                        Default: requests say Agentrail-Readiness/<version>.
  --format <format>     table (default), json, or markdown.
  --fail-below <n>      Exit 1 when the score is below n (0-100). Default 0.
  --baseline <path>     Compare with an earlier --format json report: show
                        the score change and the checks newly falling short
                        or newly fixed, and exit 1 on a regression.
  --fix-prompt          Add a fix-steps prompt for a coding agent, made from
                        templates for every check that fell short.
  --fix-prompt-only     Print only that prompt (nothing when no check fell
                        short), to pipe to pbcopy or a coding agent.
  --json-file <path>    Also write the JSON report to this file (for CI
                        artifacts), whatever --format prints.
  --timeout <seconds>   Stop reading after this long. Default ${String(DEFAULT_TIMEOUT_SECONDS)}.
  --no-color            No ANSI colors (also NO_COLOR=1, or when not a terminal).
  --browser             Not available yet: see the message it prints.
  -h, --help            Show this help.

Exit codes:
  0  the scan finished at or above --fail-below, with no regression against
     --baseline
  1  the scan finished below --fail-below, or regressed against --baseline:
     a lower score, no score, or a check that passed now falling short
  2  usage error: a bad flag, a URL the local URL policy refuses, or a
     --baseline file that cannot be read or is not a JSON report
  4  the target could not be reached (DNS, connection refused, timeout)
  5  an unexpected error: a bug in agentrail check (set DEBUG=1 for the
     stack trace, and report it)

Scores come from a local profile: site facts Agentrail Cloud decides with a
model, registry lookups and rendered-page checks are not counted, and every
output lists what was counted and why the rest was not. They are not
comparable with Cloud leaderboard scores.
`;

const BROWSER_UNAVAILABLE = `--browser is not available in agentrail check yet.

Rendering a page in Chrome on your machine needs Chrome's own connections to
go through the same address check every HTTP read here goes through (so a
public site cannot steer it into your private network). Until they do, the
probe refuses to start a local browser (UnguardedConnectionError), and this
run would not be honest about what it checked.

Run without --browser: the checks that need a rendered page are listed as
"need a rendered page (Cloud; --browser planned)" and left out of the score.`;

interface Options {
  readonly url: string;
  readonly docs: string | undefined;
  readonly api: string | undefined;
  readonly emulateAgents: boolean;
  readonly format: Format;
  readonly failBelow: number;
  readonly baseline: string | undefined;
  readonly fixPrompt: boolean;
  readonly fixPromptOnly: boolean;
  readonly jsonFile: string | undefined;
  readonly timeoutSeconds: number;
  readonly color: boolean;
}

function usage(message: string): CliError {
  return new CliError(
    EXIT.usage,
    `${message}\nRun agentrail check --help for its options.`,
  );
}

function isParseArgsError(error: unknown): error is TypeError {
  if (!(error instanceof TypeError)) return false;
  const { code } = error as TypeError & { code?: unknown };
  return typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS_');
}

function numberIn(
  name: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max)
    throw usage(
      `--${name} takes a number from ${String(min)} to ${String(max)}, not "${value}".`,
    );
  return parsed;
}

/** Parsed options, or null when help was asked for. */
function parseOptions(
  argv: readonly string[],
  io: CheckIo,
): Options | 'help' | 'browser' {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        docs: { type: 'string' },
        api: { type: 'string' },
        'emulate-agents': { type: 'boolean' },
        format: { type: 'string' },
        'fail-below': { type: 'string' },
        baseline: { type: 'string' },
        'fix-prompt': { type: 'boolean' },
        'fix-prompt-only': { type: 'boolean' },
        'json-file': { type: 'string' },
        timeout: { type: 'string' },
        'no-color': { type: 'boolean' },
        browser: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    if (isParseArgsError(error)) throw usage(error.message);
    throw error;
  }
  const { values, positionals } = parsed;
  if (values.help === true) return 'help';
  if (values.browser === true) return 'browser';
  if (positionals.length !== 1 || positionals[0] === undefined)
    throw usage(
      positionals.length === 0
        ? 'Name the URL to check: agentrail check <url>.'
        : `Check one URL at a time; got ${String(positionals.length)}. Use --docs and --api for a site's other surfaces.`,
    );
  const format = values.format ?? 'table';
  if (!(FORMATS as readonly string[]).includes(format))
    throw usage(`--format is one of ${FORMATS.join(', ')}, not "${format}".`);
  const fixPromptOnly = values['fix-prompt-only'] === true;
  if (fixPromptOnly && values.format !== undefined)
    throw usage(
      '--fix-prompt-only prints only the prompt, so it takes no --format. Use --json-file for the report beside it.',
    );
  return {
    url: positionals[0],
    docs: values.docs,
    api: values.api,
    emulateAgents: values['emulate-agents'] === true,
    format: format as Format,
    failBelow: numberIn('fail-below', values['fail-below'], 0, 0, 100),
    baseline: values.baseline,
    fixPrompt: values['fix-prompt'] === true || fixPromptOnly,
    fixPromptOnly,
    jsonFile: values['json-file'],
    timeoutSeconds: numberIn(
      'timeout',
      values.timeout,
      DEFAULT_TIMEOUT_SECONDS,
      1,
      3600,
    ),
    color:
      values['no-color'] !== true &&
      !io.env.NO_COLOR &&
      io.stdout.isTTY &&
      format === 'table' &&
      !fixPromptOnly,
  };
}

/** A URL the scan may read, or a usage error naming why not. */
function admitted(flag: string, value: string, policy: UrlPolicy): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    if (error instanceof TypeError)
      throw usage(
        `${flag} "${value}" is not a URL. Give a full URL, such as https://example.com or http://localhost:3000.`,
      );
    throw error;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw usage(
      `${flag} "${value}" is not an http or https URL. Give a full URL, such as https://example.com or http://localhost:3000.`,
    );
  try {
    return canonicalUrl(url.href, policy);
  } catch (error) {
    if (error instanceof SiteFailureError)
      throw usage(
        `${flag} ${url.href} cannot be checked: ${error.message.replace(/^Checking an address before reading it failed: /, '')}.`,
      );
    throw error;
  }
}

/**
 * Whether the target answered at all: some read of its origin got an HTTP
 * status. Null when it did; otherwise the reason the entry reads ended.
 */
function unreachable(
  observations: readonly Observation[],
  target: URL,
): string | null {
  const reads = observations.filter(
    (observation) =>
      observation.kind === 'http' &&
      new URL(observation.requestedUrl).origin === target.origin,
  );
  if (reads.some((observation) => observation.response.status !== null))
    return null;
  const entry =
    reads.find((observation) => observation.requestedUrl === target.href) ??
    reads[0];
  return entry?.reasonCode ?? 'no read of it was made';
}

export async function runCheck(
  io: CheckIo,
  argv: readonly string[],
): Promise<ExitCode> {
  try {
    return await check(io, argv);
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr.write(`${error.message}\n`);
      return error.exitCode;
    }
    // Anything else is a failure check does not know: never exit 1, which a
    // CI step reads as "the score is below --fail-below".
    io.stderr.write(
      `Unexpected error: ${causeOf(error)}. Please report this at ${ISSUES_URL}\n`,
    );
    if (io.env.DEBUG === '1' && error instanceof Error && error.stack)
      io.stderr.write(`${error.stack}\n`);
    return EXIT.unexpected;
  }
}

async function check(io: CheckIo, argv: readonly string[]): Promise<ExitCode> {
  const options = parseOptions(argv, io);
  if (options === 'help') {
    io.stdout.write(CHECK_HELP);
    return EXIT.ok;
  }
  if (options === 'browser') {
    io.stderr.write(`${BROWSER_UNAVAILABLE}\n`);
    return EXIT.usage;
  }

  let primary: URL;
  try {
    primary = new URL(options.url);
  } catch (error) {
    if (error instanceof TypeError)
      throw usage(
        `"${options.url}" is not a URL. Give a full URL, such as https://example.com or http://localhost:3000.`,
      );
    throw error;
  }
  const policy = localUrlPolicy({ primaryTarget: primary.href });
  const website = admitted('The URL', options.url, policy);
  const surfaces: Surface[] = [
    { id: 'website', kind: 'website', url: website.href },
    ...(options.docs === undefined
      ? []
      : [
          {
            id: 'docs',
            kind: 'docs' as const,
            url: admitted('--docs', options.docs, policy).href,
          },
        ]),
    ...(options.api === undefined
      ? []
      : [
          {
            id: 'app',
            kind: 'app' as const,
            url: admitted('--api', options.api, policy).href,
          },
        ]),
  ];
  const userAgents = options.emulateAgents
    ? emulatedUserAgents
    : honestUserAgents(VERSION);
  // Read before the scan, so a baseline that cannot be used costs no reads.
  const baseline =
    options.baseline === undefined
      ? undefined
      : await baselineFrom(options.baseline);

  if (io.stderr.isTTY)
    io.stderr.write(
      `Checking ${website.href} (HTTP only, ${options.emulateAgents ? 'emulating agents' : `as ${userAgents.scan}`})…\n`,
    );
  const { bundle, coverage } = await collectSite({
    surfaces,
    deadlineAt: Date.now() + options.timeoutSeconds * 1000,
    urlPolicy: policy,
    userAgents,
  });

  const missing = unreachable(bundle.observations, website);
  if (missing !== null) {
    if (missing.startsWith('destination.'))
      throw usage(
        `${website.href} cannot be checked: it resolves to an address the local URL policy refuses (${missing}). A public name that points at a private address is refused; check it by localhost or its IP address instead.`,
      );
    throw new CliError(
      EXIT.unavailable,
      `Could not reach ${website.href} (${missing}). Is the server running, and is the URL right?`,
    );
  }

  const evidence = siteEvidence(bundle);
  const result = scoreScan({
    bundle,
    siteFacts: decideSiteFacts(evidence, {}),
    checkAnswers: null,
    lookups: unansweredLookups(
      { domain: evidence.site, brand: evidence.site },
      'not looked up: agentrail check runs on this machine; registry and search lookups run in Agentrail Cloud',
    ),
  });
  const report = buildReport({
    version: VERSION,
    url: website.href,
    targets: surfaces.map(({ kind, url }) => ({ kind, url })),
    userAgent: userAgents.scan,
    emulateAgents: options.emulateAgents,
    collection: coverage,
    result,
  });
  const prompt = options.fixPrompt
    ? fixPrompt({
        result,
        targets: surfaces,
        emulateAgents: options.emulateAgents,
        shortChecks: new Set(failing(report).map((row) => row.id)),
      })
    : undefined;
  const comparison =
    baseline === undefined ? undefined : compareBaseline(baseline, report);

  const belowThreshold = isBelow(report.score, options.failBelow);
  const regressed = comparison?.regressed === true;
  const exitCode: ExitCode =
    belowThreshold || regressed ? EXIT.refused : EXIT.ok;
  const json = `${JSON.stringify(
    {
      ...report,
      exitCode,
      failBelow: options.failBelow,
      ...(comparison === undefined ? {} : { baseline: comparison }),
      ...(prompt === undefined ? {} : { fixPrompt: prompt }),
    },
    null,
    2,
  )}\n`;
  if (options.jsonFile !== undefined) await writeJson(options.jsonFile, json);

  const extras = { baseline: comparison, fixPrompt: prompt };
  if (options.fixPromptOnly) {
    if (typeof prompt === 'string') io.stdout.write(prompt);
  } else
    switch (options.format) {
      case 'json':
        io.stdout.write(json);
        break;
      case 'markdown':
        io.stdout.write(renderMarkdown(report, extras));
        break;
      case 'table':
        io.stdout.write(
          renderTable(report, options.color ? colors : plain, extras),
        );
        break;
    }
  if (prompt === null)
    io.stderr.write('No counted check fell short: no fix steps to write.\n');

  if (comparison !== undefined && comparison.profileMismatch.length > 0)
    io.stderr.write(
      `The baseline's profile differs: ${terminalSafe(comparison.profileMismatch.join(', '), 200)}; the scores may not compare.\n`,
    );
  if (belowThreshold)
    io.stderr.write(
      `Score ${report.score === null ? 'missing' : String(report.score)} is below --fail-below ${String(options.failBelow)}.\n`,
    );
  if (comparison !== undefined && regressed)
    io.stderr.write(`${regressionMessage(comparison)}\n`);
  return exitCode;
}

/** Writes the JSON report where --json-file says; a path it cannot use is exit 2. */
async function writeJson(path: string, json: string): Promise<void> {
  try {
    await writeFile(path, json);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code === 'ENOENT' ||
      code === 'EACCES' ||
      code === 'EISDIR' ||
      code === 'ENOTDIR' ||
      code === 'EROFS'
    )
      throw usage(`Could not write --json-file ${path} (${code}).`);
    throw error;
  }
}

/**
 * Whether the score is below --fail-below. A scan with no score (the site
 * needs a sign-in) is below any threshold above 0.
 */
function isBelow(score: number | null, failBelow: number): boolean {
  if (score === null) return failBelow > 0;
  return score < failBelow;
}

/** The baseline in `path`; a file that cannot be used is exit 2. */
async function baselineFrom(path: string): Promise<Baseline> {
  try {
    return await readBaseline(path);
  } catch (error) {
    if (error instanceof BaselineError)
      throw usage(`--baseline ${path} cannot be used: ${error.message}.`);
    throw error;
  }
}

/** "Regressed against the baseline: score -2; newly falling short: llms-txt." */
function regressionMessage(comparison: BaselineComparison): string {
  const parts: string[] = [];
  if (comparison.scoreLost)
    parts.push(
      `the baseline scored ${String(comparison.score)} and this run is not scored`,
    );
  else if (comparison.scoreDelta !== null && comparison.scoreDelta < 0)
    parts.push(`score ${signed(comparison.scoreDelta)}`);
  if (comparison.newlyFailing.length > 0)
    parts.push(
      `newly falling short: ${comparison.newlyFailing.map((change) => change.id).join(', ')}`,
    );
  return `Regressed against the baseline: ${parts.join('; ')}.`;
}
