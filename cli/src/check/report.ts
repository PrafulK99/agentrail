import {
  LAYER_WEIGHTS,
  METHOD,
  checkCatalog,
  detailSentence,
  DetailSentenceError,
  gradeOf,
  type CatalogEntry,
} from '@agentrail/agent-readiness';
import type {
  ReadinessCheckResult,
  ReadinessLayer,
  ReadinessResult,
} from '@agentrail/readiness-contracts';

import { signed, type BaselineComparison } from './baseline.js';

/**
 * The couldn't-check reasons the engine leaves out of the score
 * (`UNCOUNTED_REASONS` in packages/agent-readiness/src/domain/score.ts; a test
 * fails if the two lists drift). Every other couldn't-check is a read that
 * failed, and counts at none of its points.
 */
export const UNCOUNTED_REASONS: ReadonlySet<string> = new Set([
  'method.unpublished',
  'method.no_check',
  'collection.not_observed',
  'applicability.fact_undecided',
  'check_answer.not_asked',
  'lookup.not_asked',
  'wallet.mcp_unread',
  'payments.unread',
  'agents.unverified',
]);

/**
 * The checks that judge how a site answers named AI agents. With the honest
 * User-Agent the probe never asks as one, so they have no read and leave the
 * score: `--emulate-agents` asks as the agents.
 */
export const AGENT_USER_AGENT_CHECKS: ReadonlySet<string> = new Set([
  'bot-detection',
  'agent-crawler-reachability',
  'agent-ua-markdown',
]);

/** Why a scored check is not in the score of a local run. */
export const NOT_COUNTED = [
  'notApplicable',
  'needsSiteFacts',
  'cloudOnlyLookup',
  'needsBrowser',
  'needsEmulateAgents',
  'notObserved',
  'notJudged',
] as const;
export type NotCounted = (typeof NOT_COUNTED)[number];

const NOT_COUNTED_WORDS: Readonly<Record<NotCounted, string>> = {
  notApplicable: 'not applicable',
  needsSiteFacts: 'need site facts Agentrail Cloud decides with a model',
  cloudOnlyLookup: 'Cloud-only lookup',
  needsBrowser: 'need a rendered page (Cloud; --browser planned)',
  needsEmulateAgents: 'need --emulate-agents',
  notObserved: 'not observed by this run',
  notJudged: 'not judged by the scoring method',
};

const SHORT_WORDS: Readonly<Record<NotCounted, string>> = {
  notApplicable: 'not applicable',
  needsSiteFacts: 'need Cloud site facts',
  cloudOnlyLookup: 'Cloud-only lookup',
  needsBrowser: 'need a rendered page (Cloud; --browser planned)',
  needsEmulateAgents: 'need --emulate-agents',
  notObserved: 'not observed',
  notJudged: 'not judged',
};

export type CheckState =
  | { readonly counted: true }
  | { readonly counted: false; readonly why: NotCounted };

/** Whether a scored check's result enters the score, and if not, why. */
export function stateOf(check: ReadinessCheckResult): CheckState {
  switch (check.status) {
    case 'passed':
    case 'warning':
    case 'failed':
      return { counted: true };
    case 'not_applicable':
      return AGENT_USER_AGENT_CHECKS.has(check.id) &&
        check.reasonCode === 'agents.unverified'
        ? { counted: false, why: 'needsEmulateAgents' }
        : { counted: false, why: 'notApplicable' };
    case 'couldnt_check':
      if (!UNCOUNTED_REASONS.has(check.reasonCode)) return { counted: true };
      return { counted: false, why: uncountedWhy(check) };
  }
}

function uncountedWhy(check: ReadinessCheckResult): NotCounted {
  if (AGENT_USER_AGENT_CHECKS.has(check.id)) return 'needsEmulateAgents';
  switch (check.reasonCode) {
    case 'lookup.not_asked':
      return 'cloudOnlyLookup';
    case 'applicability.fact_undecided':
    case 'check_answer.not_asked':
      return 'needsSiteFacts';
    case 'method.unpublished':
    case 'method.no_check':
      return 'notJudged';
    case 'collection.not_observed':
      // WebMCP lives only in a rendered page: Chrome's observer reads it.
      return check.id.startsWith('webmcp') ? 'needsBrowser' : 'notObserved';
    default:
      return 'notObserved';
  }
}

export interface ReportProfile {
  readonly kind: 'local';
  readonly browser: false;
  readonly userAgent: string;
  readonly emulateAgents: boolean;
  readonly siteFacts: 'decided by code; model facts undecided';
  readonly lookups: 'not asked (Agentrail Cloud only)';
  readonly method: number;
}

export interface LayerRow {
  readonly id: ReadinessLayer;
  readonly weight: number;
  /** The layer's own score out of 100; null when nothing in it counted. */
  readonly score: number | null;
  readonly passed: number;
  readonly counted: number;
  readonly notCounted: Readonly<Partial<Record<NotCounted, number>>>;
}

export interface CheckRow {
  readonly id: string;
  readonly name: string;
  readonly layer: ReadinessLayer;
  readonly scored: boolean;
  readonly status: ReadinessCheckResult['status'];
  readonly counted: boolean;
  readonly notCounted: NotCounted | null;
  readonly reasonCode: string;
  readonly detail: string;
  readonly earned: number;
  readonly points: number;
  readonly fixGain: number | null;
}

export interface Report {
  readonly tool: { readonly name: 'agentrail-cli'; readonly version: string };
  readonly url: string;
  readonly targets: readonly { readonly kind: string; readonly url: string }[];
  readonly score: number | null;
  readonly grade: string | null;
  readonly unscored: string | null;
  readonly comparable: false;
  readonly collection: 'done' | 'stopped' | 'budget_ran_out';
  readonly profile: ReportProfile;
  readonly coverage: {
    readonly catalog: number;
    readonly scored: number;
    readonly emerging: number;
    readonly counted: number;
    readonly notCounted: Readonly<Record<NotCounted, number>>;
    readonly emergingPassed: number;
  };
  readonly layers: readonly LayerRow[];
  readonly checks: readonly CheckRow[];
}

const byId: ReadonlyMap<string, CatalogEntry> = new Map(
  checkCatalog.map((entry) => [entry.id, entry]),
);

function entryOf(id: string): CatalogEntry {
  const entry = byId.get(id);
  if (entry === undefined)
    throw new ReportError(
      `The engine returned check ${id}, not in its catalog`,
    );
  return entry;
}

/** A result the report cannot describe: the engine and catalog disagree. */
export class ReportError extends Error {
  override readonly name = 'ReportError';
}

/** The sentence a check's reason and details make, or its reason code. */
function detailOf(check: ReadinessCheckResult): string {
  try {
    return detailSentence(check.reasonCode, check.details, METHOD);
  } catch (error) {
    // A reason with no sentence yet is shown by its code.
    if (error instanceof DetailSentenceError) return check.reasonCode;
    throw error;
  }
}

const zeroCounts = (): Record<NotCounted, number> => ({
  notApplicable: 0,
  needsSiteFacts: 0,
  cloudOnlyLookup: 0,
  needsBrowser: 0,
  needsEmulateAgents: 0,
  notObserved: 0,
  notJudged: 0,
});

export function buildReport(input: {
  readonly version: string;
  readonly url: string;
  readonly targets: readonly { readonly kind: string; readonly url: string }[];
  readonly userAgent: string;
  readonly emulateAgents: boolean;
  readonly collection: Report['collection'];
  readonly result: ReadinessResult;
}): Report {
  const { result } = input;
  const checks: CheckRow[] = result.checks.map((check) => {
    const entry = entryOf(check.id);
    const scored = entry.label === null;
    const state = stateOf(check);
    return {
      id: check.id,
      name: entry.name,
      layer: entry.layer,
      scored,
      status: check.status,
      counted: scored && state.counted,
      notCounted: scored && !state.counted ? state.why : null,
      reasonCode: check.reasonCode,
      detail: detailOf(check),
      earned: check.earned,
      points: check.points,
      fixGain: check.fixGain,
    };
  });
  const scoredChecks = checks.filter((check) => check.scored);
  const notCounted = zeroCounts();
  for (const check of scoredChecks)
    if (check.notCounted !== null) notCounted[check.notCounted] += 1;

  const layers: LayerRow[] = (
    Object.keys(LAYER_WEIGHTS) as ReadinessLayer[]
  ).map((id) => {
    const inLayer = scoredChecks.filter((check) => check.layer === id);
    const counted = inLayer.filter((check) => check.counted);
    const layer = result.layers.find((each) => each.id === id);
    const breakdown: Partial<Record<NotCounted, number>> = {};
    for (const check of inLayer)
      if (check.notCounted !== null)
        breakdown[check.notCounted] = (breakdown[check.notCounted] ?? 0) + 1;
    return {
      id,
      weight: LAYER_WEIGHTS[id],
      score:
        layer === undefined || layer.possible === 0
          ? null
          : Math.round((layer.earned / layer.possible) * 100),
      passed: counted.filter((check) => check.status === 'passed').length,
      counted: counted.length,
      notCounted: breakdown,
    };
  });

  const emerging = checks.filter((check) => !check.scored);
  return {
    tool: { name: 'agentrail-cli', version: input.version },
    url: input.url,
    targets: input.targets,
    score: result.score,
    grade: result.score === null ? null : gradeOf(result.score),
    unscored: result.unscored,
    comparable: false,
    collection: input.collection,
    profile: {
      kind: 'local',
      browser: false,
      userAgent: input.userAgent,
      emulateAgents: input.emulateAgents,
      siteFacts: 'decided by code; model facts undecided',
      lookups: 'not asked (Agentrail Cloud only)',
      method: result.method,
    },
    coverage: {
      catalog: checks.length,
      scored: scoredChecks.length,
      emerging: emerging.length,
      counted: scoredChecks.filter((check) => check.counted).length,
      notCounted,
      emergingPassed: emerging.filter((check) => check.status === 'passed')
        .length,
    },
    layers,
    checks,
  };
}

/** The counted checks that fell short, the largest score gain first. */
export function failing(report: Report): CheckRow[] {
  return report.checks
    .filter((check) => check.counted && check.status !== 'passed')
    .sort(
      (a, b) =>
        (b.fixGain ?? 0) - (a.fixGain ?? 0) ||
        b.points - a.points ||
        (a.id < b.id ? -1 : 1),
    );
}

/** "53 need Cloud site facts · 3 Cloud-only lookups", largest first. */
function breakdownWords(
  counts: Readonly<Partial<Record<NotCounted, number>>>,
  words: Readonly<Record<NotCounted, string>>,
): string {
  return NOT_COUNTED.filter((why) => (counts[why] ?? 0) > 0)
    .map((why) => {
      const count = counts[why] ?? 0;
      const word =
        why === 'cloudOnlyLookup' && count > 1 ? `${words[why]}s` : words[why];
      return `${String(count)} ${word}`;
    })
    .join(' · ');
}

export interface Style {
  readonly bold: (text: string) => string;
  readonly dim: (text: string) => string;
  readonly red: (text: string) => string;
  readonly yellow: (text: string) => string;
  readonly green: (text: string) => string;
}

export const plain: Style = {
  bold: (text) => text,
  dim: (text) => text,
  red: (text) => text,
  yellow: (text) => text,
  green: (text) => text,
};

const ansi = (open: number, close: number) => (text: string) =>
  `\u001b[${String(open)}m${text}\u001b[${String(close)}m`;

export const colors: Style = {
  bold: ansi(1, 22),
  dim: ansi(2, 22),
  red: ansi(31, 39),
  yellow: ansi(33, 39),
  green: ansi(32, 39),
};

/**
 * One line of text a site may have written: control characters (an ANSI
 * escape that could rewrite the terminal) removed, and cut to `max`.
 */
export function terminalSafe(text: string, max = 160): string {
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const FAILING_SHOWN = 5;

/**
 * Where the scores this run leaves out are counted. Static text: printing it
 * contacts nothing.
 */
export const CLOUD_URL = 'https://www.agentrail.co/agent-readiness';
export const DOCS_URL = 'https://www.agentrail.co/docs/guides/agent-readiness';
export const REPOSITORY_URL = 'https://github.com/agentrail-co/agentrail';

/** What the table and the Markdown add beside a report. */
export interface Extras {
  /** The comparison with --baseline, when one was given. */
  readonly baseline?: BaselineComparison | undefined;
  /** The --fix-prompt text; null when nothing fell short. */
  readonly fixPrompt?: string | null | undefined;
}

/** "72 → 75 (+3)", "72 → not scored", "not scored → 75". */
function scoreChange(comparison: BaselineComparison, now: number | null) {
  const word = (score: number | null) =>
    score === null ? 'not scored' : String(score);
  return `${word(comparison.score)} → ${word(now)}${comparison.scoreDelta === null ? '' : ` (${signed(comparison.scoreDelta)})`}`;
}

function baselineTable(
  comparison: BaselineComparison,
  report: Report,
  style: Style,
): string[] {
  const counts = [
    `${String(comparison.newlyFailing.length)} newly falling short`,
    `${String(comparison.newlyFixed.length)} newly fixed`,
  ].join(' · ');
  const lines = [
    `  Baseline  ${(comparison.regressed ? style.red : style.green)(scoreChange(comparison, report.score))} · ${counts} · against ${terminalSafe(comparison.url, 200)}`,
  ];
  const changes = [
    ...comparison.newlyFailing.map((change) => ({
      change,
      mark: style.red('✗'),
    })),
    ...comparison.newlyFixed.map((change) => ({
      change,
      mark: style.green('✓'),
    })),
  ];
  const width = Math.max(0, ...changes.map(({ change }) => change.id.length));
  for (const { change, mark } of changes)
    lines.push(
      `    ${mark} ${change.id.padEnd(width)}  ${STATUS_WORD[change.from]} → ${STATUS_WORD[change.to]}`,
    );
  if (comparison.profileMismatch.length > 0)
    lines.push(
      style.yellow(
        `  The baseline's profile differs: ${terminalSafe(comparison.profileMismatch.join(', '), 200)}; the scores may not compare.`,
      ),
    );
  return lines;
}

export function renderTable(
  report: Report,
  style: Style,
  extras: Extras = {},
): string {
  const { coverage } = report;
  const lines: string[] = [];
  lines.push(
    '',
    `  ${style.bold(`Agentrail Readiness ${report.tool.version}`)}   ${terminalSafe(report.url, 200)}`,
    `  Profile   local · HTTP only · User-Agent ${terminalSafe(report.profile.userAgent, 120)}${report.profile.emulateAgents ? ' · emulating agents' : ''}`,
    `  Catalog   ${String(coverage.catalog)} checks: ${String(coverage.scored)} scored · ${String(coverage.emerging)} emerging (run and shown, never scored)`,
    `  Counted   ${String(coverage.counted)} of ${String(coverage.scored)} scored checks; the rest are listed below and left out of the score`,
    '',
  );
  if (report.score === null) {
    lines.push(
      `  ${style.bold('Not scored')}   ${terminalSafe(report.unscored ?? 'no score')}`,
    );
  } else {
    const paint =
      report.score >= 70
        ? style.green
        : report.score >= 48
          ? style.yellow
          : style.red;
    lines.push(
      `  ${style.bold(`Score ${paint(String(report.score))}/100`)} (${report.grade ?? ''})   local profile; not comparable with Cloud leaderboard scores`,
    );
  }
  if (extras.baseline !== undefined)
    lines.push(...baselineTable(extras.baseline, report, style));
  if (report.collection !== 'done')
    lines.push(
      style.yellow(
        `  The scan ${report.collection === 'stopped' ? 'was stopped' : 'ran out of time'} before it read everything; unread checks are not counted.`,
      ),
    );
  lines.push(
    '',
    `  ${style.dim('Layer      Weight  Score  Passed  Not counted')}`,
  );
  for (const layer of report.layers) {
    lines.push(
      `  ${layer.id.padEnd(10)} ${String(layer.weight).padStart(5)}  ${(layer.score === null ? '—' : String(layer.score)).padStart(5)}  ${`${String(layer.passed)}/${String(layer.counted)}`.padStart(6)}  ${breakdownWords(layer.notCounted, SHORT_WORDS) || '—'}`,
    );
  }
  const short = failing(report);
  lines.push('');
  if (short.length === 0) {
    lines.push(`  ${style.green('No counted check fell short.')}`);
  } else {
    lines.push(
      `  Falling short (${String(short.length)}; top ${String(Math.min(FAILING_SHOWN, short.length))} by score gain)`,
    );
    const width = Math.max(
      ...short.slice(0, FAILING_SHOWN).map((check) => check.id.length),
    );
    for (const check of short.slice(0, FAILING_SHOWN)) {
      const mark =
        check.status === 'warning' ? style.yellow('!') : style.red('✗');
      const gain =
        check.fixGain !== null && check.fixGain > 0
          ? `+${String(check.fixGain)}`
          : '  ';
      lines.push(
        `  ${mark} ${check.id.padEnd(width)}  ${gain.padStart(3)}  ${terminalSafe(check.detail)}`,
      );
    }
  }
  lines.push(
    '',
    `  Not counted   ${breakdownWords(coverage.notCounted, NOT_COUNTED_WORDS) || 'none'}`,
    `  Emerging      ${String(coverage.emergingPassed)} of ${String(coverage.emerging)} passed (not scored)`,
    `  More          --format markdown for the full list · --format json for CI · --fix-prompt for a coding agent`,
    style.dim(
      `  Cloud         Full score (rendered pages, registry lookups, site facts): ${CLOUD_URL}`,
    ),
    '',
  );
  if (typeof extras.fixPrompt === 'string')
    lines.push(
      '----- Fix-steps prompt for a coding agent -----',
      '',
      extras.fixPrompt,
      '',
    );
  return lines.join('\n');
}

/**
 * Text that came from the scanned site (or the URL typed), made safe for a
 * Markdown page such as a GitHub Job Summary: one line, cut short, inside a
 * code span so no HTML, image, link, mention or emphasis renders, with the
 * characters that could close the span or a table cell neutralised.
 */
export function markdownSafe(text: string, max = 200): string {
  const line = terminalSafe(text, max).replace(/`/g, 'ʼ').replace(/\|/g, '\\|');
  return line.length === 0 ? '' : `\`${line}\``;
}

const STATUS_WORD: Readonly<Record<ReadinessCheckResult['status'], string>> = {
  passed: 'passed',
  warning: 'warning',
  failed: 'failed',
  not_applicable: 'not applicable',
  couldnt_check: "couldn't check",
};

function baselineMarkdown(
  comparison: BaselineComparison,
  report: Report,
): string[] {
  const lines = [
    '### Compared with the baseline',
    '',
    `${comparison.regressed ? '**Regressed.**' : 'No regression.'} Score ${scoreChange(comparison, report.score)} against the baseline of ${markdownSafe(comparison.url)}.`,
    '',
  ];
  if (comparison.profileMismatch.length > 0)
    lines.push(
      `The baseline's profile differs: ${markdownSafe(comparison.profileMismatch.join(', '))}. The scores may not compare.`,
      '',
    );
  const changes = [
    ...comparison.newlyFailing.map(
      (change) => ['newly falling short', change] as const,
    ),
    ...comparison.newlyFixed.map((change) => ['newly fixed', change] as const),
  ];
  if (changes.length === 0)
    lines.push('No check moved between passing and falling short.', '');
  else {
    lines.push(
      '| Change | Check | Layer | Baseline | Now |',
      '| :-- | :-- | :-- | :-- | :-- |',
    );
    for (const [word, change] of changes)
      lines.push(
        `| ${word} | \`${change.id}\` | ${change.layer} | ${STATUS_WORD[change.from]} | ${STATUS_WORD[change.to]} |`,
      );
    lines.push('');
  }
  return lines;
}

/** The prompt in a fence no line of it can close, inside a collapsed block. */
function promptMarkdown(prompt: string): string[] {
  return [
    '<details>',
    '<summary>Fix-steps prompt for a coding agent</summary>',
    '',
    '````text',
    prompt.replace(/````/g, '````\u200b'),
    '````',
    '',
    '</details>',
    '',
  ];
}

export function renderMarkdown(report: Report, extras: Extras = {}): string {
  const { coverage } = report;
  const { baseline } = extras;
  const lines: string[] = [];
  lines.push(
    `## Agentrail Readiness: ${report.score === null ? 'not scored' : `${String(report.score)}/100 (${report.grade ?? ''})`}${baseline?.scoreDelta == null ? '' : ` · ${signed(baseline.scoreDelta)} against the baseline`}`,
    '',
    `Target ${markdownSafe(report.url)} · agentrail-cli ${report.tool.version} · local profile, not comparable with Cloud leaderboard scores.`,
    '',
    ...(baseline === undefined ? [] : baselineMarkdown(baseline, report)),
    '| Profile | |',
    '| :-- | :-- |',
    `| Run | local, HTTP only${report.profile.emulateAgents ? ', emulating agents' : ''} |`,
    `| User-Agent | ${markdownSafe(report.profile.userAgent)} |`,
    `| Catalog | ${String(coverage.catalog)} checks: ${String(coverage.scored)} scored, ${String(coverage.emerging)} emerging (shown, never scored) |`,
    `| Counted | ${String(coverage.counted)} of ${String(coverage.scored)} scored checks |`,
    `| Not counted | ${breakdownWords(coverage.notCounted, NOT_COUNTED_WORDS) || 'none'} |`,
    `| Emerging | ${String(coverage.emergingPassed)} of ${String(coverage.emerging)} passed |`,
    '',
  );
  if (report.unscored !== null)
    lines.push(`Not scored: ${markdownSafe(report.unscored)}.`, '');
  if (report.collection !== 'done')
    lines.push(
      `The scan ${report.collection === 'stopped' ? 'was stopped' : 'ran out of time'} before it read everything; unread checks are not counted.`,
      '',
    );
  lines.push(
    '| Layer | Weight | Score | Passed | Not counted |',
    '| :-- | --: | --: | --: | :-- |',
  );
  for (const layer of report.layers)
    lines.push(
      `| ${layer.id} | ${String(layer.weight)} | ${layer.score === null ? '—' : String(layer.score)} | ${String(layer.passed)}/${String(layer.counted)} | ${breakdownWords(layer.notCounted, SHORT_WORDS) || '—'} |`,
    );
  const short = failing(report);
  lines.push('', `### Falling short (${String(short.length)})`, '');
  if (short.length === 0) lines.push('No counted check fell short.', '');
  else {
    lines.push(
      '| Check | Layer | Status | Gain | Detail |',
      '| :-- | :-- | :-- | --: | :-- |',
    );
    for (const check of short)
      lines.push(
        `| \`${check.id}\` | ${check.layer} | ${STATUS_WORD[check.status]} | ${check.fixGain !== null && check.fixGain > 0 ? `+${String(check.fixGain)}` : ''} | ${markdownSafe(check.detail)} |`,
      );
    lines.push('');
  }
  const notCounted = report.checks.filter((check) => check.notCounted !== null);
  lines.push(
    '<details>',
    `<summary>Scored checks not counted in this run (${String(notCounted.length)})</summary>`,
    '',
    '| Check | Layer | Why |',
    '| :-- | :-- | :-- |',
  );
  for (const check of notCounted)
    if (check.notCounted !== null)
      lines.push(
        `| \`${check.id}\` | ${check.layer} | ${NOT_COUNTED_WORDS[check.notCounted]} |`,
      );
  lines.push('', '</details>', '');
  if (typeof extras.fixPrompt === 'string')
    lines.push(...promptMarkdown(extras.fixPrompt));
  lines.push(
    `Generated by [agentrail-cli](${REPOSITORY_URL}) · [what these checks mean](${DOCS_URL})`,
    '',
  );
  return lines.join('\n');
}
