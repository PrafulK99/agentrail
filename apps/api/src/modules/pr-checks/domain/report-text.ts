/**
 * What a PR check writes on GitHub: the check run's title and summary, the summary comment, and a
 * failed entry's diff comment. Pure.
 *
 * Agents are named by harness only: every label here comes from
 * `githubLabels`, never a model or a provider. Nothing estimated is shown:
 * the counts are the engine's, and the run count is the entries' `runs`.
 */
import type {
  PrCheckChanged,
  PrCheckConclusion,
  PrCheckEntryProblem,
  PrCheckEntryResult,
  PrCheckReason,
  PrCheckSurfaceBuilds,
  RecommendationWhatHappened,
} from '@agentrail/contracts';

/** Finds the summary comment among the app's comments. */
export const SUMMARY_MARKER = '<!-- agentrail:pr-check -->';

const short = (sha: string) => sha.slice(0, 7);

export interface CheckFacts {
  readonly repository: string;
  readonly headSha: string;
  readonly baseRef: string;
  readonly baseSha: string;
  readonly builds: readonly PrCheckSurfaceBuilds[];
  readonly changed: PrCheckChanged | null;
  /** The check's page in Agentrail. */
  readonly checkUrl: string;
  /** The drafted check file's page (product doc edge case 1). */
  readonly draftUrl: string;
}

/** One entry of the check file, as GitHub shows it. */
export interface EntryFacts {
  readonly workflow: string;
  /** The file's own agent name, `claude-code`: shown when the entry did not resolve. */
  readonly agent: string;
  /** The harness label; null when the entry did not resolve. */
  readonly label: string | null;
  readonly runs: number;
  readonly problem: PrCheckEntryProblem | null;
  readonly result: PrCheckEntryResult;
  readonly pr: { readonly counted: number; readonly done: number } | null;
  readonly base: { readonly counted: number; readonly done: number } | null;
}

/** The PR's last tested check, which a push check names. */
export interface LastTested {
  readonly headSha: string;
  /** Null while it is still testing. */
  readonly conclusion: PrCheckConclusion | null;
}

export type CheckStage =
  /** Opened; builds not found yet. */
  | { readonly kind: 'finding_builds' }
  /** What changed is known, before any run. */
  | { readonly kind: 'changed' }
  | {
      readonly kind: 'testing';
      readonly entries: readonly EntryFacts[];
      readonly runs: number;
    }
  | {
      readonly kind: 'ended_early';
      readonly conclusion: PrCheckConclusion;
      readonly reason: PrCheckReason | null;
      /** A push check: the last tested check, or null with none. */
      readonly push: { readonly lastTested: LastTested | null } | null;
      /** An invalid check file: what is wrong with it. */
      readonly fileMessage: string | null;
      /** Entries that did not resolve, when none did. */
      readonly entries: readonly EntryFacts[];
    }
  | {
      readonly kind: 'tested';
      readonly conclusion: PrCheckConclusion;
      readonly entries: readonly EntryFacts[];
      /**
       * Each failed entry's comment whose failing place is on no added
       * line: it goes in the summary instead.
       */
      readonly unplaced: readonly string[];
    };

/** Why a check ended early, in one sentence. */
export function reasonSentence(
  facts: CheckFacts,
  reason: PrCheckReason,
): string {
  switch (reason) {
    case 'unmatched':
      return `\`${facts.repository}\` publishes no package or site this workspace's Brand Vault lists.`;
    case 'no_base_build':
      return `No build of \`${facts.baseRef}\` at ${short(facts.baseSha)} to compare against.`;
    case 'no_pr_build':
      return "No preview for this commit. The repository's CI made no preview deployment or preview package for it.";
    case 'preview_needs_sign_in':
      return 'The preview needs a sign-in, so agents cannot reach it.';
    case 'nothing_changed':
      return "Nothing agents reach differs between the base build and this PR's build.";
    case 'no_check_file':
      return `No checks configured. Copy the drafted file from Agentrail: ${facts.draftUrl}`;
    case 'invalid_check_file':
      return '`agentrail.yml` could not be read as a check file.';
    case 'not_tested_on_push':
      return 'Not tested on push. PR checks test when a pull request is opened or marked ready for review, and on Re-run.';
    case 'superseded':
      return 'A newer check replaced this one.';
    case 'pr_closed':
      return 'The pull request was closed.';
    case 'could_not_finish':
      return 'Agentrail could not finish this check.';
  }
}

function reasonTitle(reason: PrCheckReason): string {
  switch (reason) {
    case 'unmatched':
      return 'Nothing in the Brand Vault matches this repository';
    case 'no_base_build':
      return 'No base build to compare against';
    case 'no_pr_build':
      return 'No preview for this commit';
    case 'preview_needs_sign_in':
      return 'The preview needs a sign-in';
    case 'nothing_changed':
      return 'Nothing agents reach changed';
    case 'no_check_file':
      return 'No checks configured';
    case 'invalid_check_file':
      return 'The check file could not be read';
    case 'not_tested_on_push':
      return 'Not tested on push';
    case 'superseded':
      return 'Superseded';
    case 'pr_closed':
      return 'Pull request closed';
    case 'could_not_finish':
      return 'Agentrail could not finish this check';
  }
}

/** "Superseded by 7b0e2d4". */
export function supersededTitle(newerHead: string): string {
  return `Superseded by ${short(newerHead)}`;
}

function buildLines(facts: CheckFacts): string[] {
  return facts.builds.flatMap((build) => {
    const base =
      build.base.kind === 'live'
        ? `${build.base.host} (live, at ${short(build.base.sha)})`
        : build.base.url;
    const lines = [
      `Base build   ${base}   (${facts.baseRef})`,
      `PR build     ${build.pr.url}`,
    ];
    // The live site is the base build, at whatever commit it deployed.
    if (build.base.kind === 'live' && build.base.sha !== facts.baseSha)
      lines.push(
        `Live ${build.base.host} is at ${short(build.base.sha)}; this PR branched from ${short(facts.baseSha)}; differences from the commits between them may show as this PR's.`,
      );
    return lines;
  });
}

function changedLines(changed: PrCheckChanged): string[] {
  return changed.flatMap((one) => {
    if (one.kind === 'package') {
      const lines = [
        `Changed      package ${one.package}: ${one.files.join(', ')}`,
      ];
      for (const name of one.api?.added ?? [])
        lines.push(`             Added ${name.paths[0] ?? name.name}`);
      for (const name of one.api?.removed ?? [])
        lines.push(`             Removed ${name.paths[0] ?? name.name}`);
      for (const name of one.api?.changed ?? [])
        lines.push(
          `             Changed ${name.paths[0] ?? name.name}: now \`${name.after ?? ''}\` (was \`${name.before ?? ''}\`)`,
        );
      return lines;
    }
    if (one.kind === 'docs')
      return [`Changed      docs on ${one.host}: ${one.pages.join(', ')}`];
    return [
      `Changed      MCP server ${one.host}`,
      ...one.tools.added.map((tool) => `             Added tool ${tool.name}`),
      ...one.tools.removed.map(
        (tool) => `             Removed tool ${tool.name}`,
      ),
      ...one.tools.changed.map(
        (tool) => `             Changed tool ${tool.name}`,
      ),
    ];
  });
}

function problemWord(problem: PrCheckEntryProblem): string {
  switch (problem) {
    case 'unknown_workflow':
      return 'no workflow of this workspace has this name';
    case 'ambiguous_workflow':
      return 'two workflows of this workspace have this name';
    case 'needs_attention':
      return 'the workflow has no version to run';
    case 'no_named_scenario':
      return 'the workflow has no scenario that names the product';
    case 'unknown_agent':
      return "the workflow's scenario does not run on this agent";
  }
}

const done = (side: { counted: number; done: number } | null) =>
  side === null ? '–' : `done ${String(side.done)} of ${String(side.counted)}`;

/** One entry's lines (product doc section 9's examples). */
function entryLines(facts: CheckFacts, entry: EntryFacts): string[] {
  const name = `${entry.workflow} · ${entry.label ?? entry.agent}`;
  switch (entry.result) {
    case 'unresolved':
      return [
        `${name}`,
        `  not run: ${entry.problem === null ? 'unresolved' : problemWord(entry.problem)}`,
      ];
    case 'testing':
      return [
        `${name} · ${String(entry.runs)} runs on ${short(facts.headSha)}`,
        `  running`,
      ];
    case 'passed':
      return [
        `${name} · ${String(entry.runs)} runs on ${short(facts.headSha)}`,
        `  ${done(entry.pr)} — passed`,
      ];
    case 'not_tested':
      return [
        `${name} · ${String(entry.runs)} runs on ${short(facts.headSha)}`,
        "  not tested: no run reached the PR build, or every run ended on Agentrail's side",
      ];
    case 'new_in_this_pr':
    case 'already_failing':
    case 'not_tested_on_base':
      return [
        name,
        `  this PR (${short(facts.headSha)})   ${done(entry.pr)}`,
        `  ${facts.baseRef} (${short(facts.baseSha)})    ${done(entry.base)}`,
        entry.result === 'new_in_this_pr'
          ? '  new in this PR'
          : entry.result === 'already_failing'
            ? `  already failing on ${facts.baseRef}`
            : '  not tested on the base: no base run reached the base build',
      ];
  }
}

function headline(facts: CheckFacts, conclusion: PrCheckConclusion): string {
  switch (conclusion) {
    case 'failure':
      return 'A listed job fails with this PR and passes on the base build.';
    case 'neutral':
      return 'No listed job fails because of this PR; see each entry.';
    case 'success':
      return 'Every listed job passed on this PR.';
    case 'skipped':
      return `Skipped on ${short(facts.headSha)}.`;
  }
}

function lastTestedLine(lastTested: LastTested | null): string {
  if (lastTested === null)
    return 'No commit of this PR was tested yet. Re-run tests this commit.';
  const result =
    lastTested.conclusion === null
      ? 'still testing'
      : CONCLUSION_WORDS[lastTested.conclusion];
  return `Last tested ${short(lastTested.headSha)}: ${result}. Re-run tests this commit.`;
}

const CONCLUSION_WORDS: Readonly<Record<PrCheckConclusion, string>> = {
  success: 'passed',
  failure: 'failed',
  neutral: 'neutral',
  skipped: 'skipped',
};

function body(facts: CheckFacts, stage: CheckStage): string[] {
  const top = [
    ...buildLines(facts),
    ...(facts.changed === null ? [] : changedLines(facts.changed)),
  ];
  const block = (lines: readonly string[]) =>
    lines.length === 0 ? [] : ['```', ...lines, '```'];
  switch (stage.kind) {
    case 'finding_builds':
      return [
        "Looking for the base build and this commit's preview.",
        ...block(top),
      ];
    case 'changed':
      return ['Starting the runs on the PR build.', '', ...block(top)];
    case 'testing':
      return [
        `Agents are running on the PR build: ${String(stage.runs)} runs.`,
        '',
        ...block([
          ...top,
          ...stage.entries.flatMap((entry) => entryLines(facts, entry)),
        ]),
      ];
    case 'ended_early':
      return [
        ...(stage.push === null
          ? []
          : [lastTestedLine(stage.push.lastTested), '']),
        ...(stage.reason === null
          ? [
              'No entry of `agentrail.yml` names a workflow and agent this workspace has.',
            ]
          : [reasonSentence(facts, stage.reason)]),
        ...(stage.fileMessage === null ? [] : ['', quoted(stage.fileMessage)]),
        '',
        ...block([
          ...top,
          ...stage.entries.flatMap((entry) => entryLines(facts, entry)),
        ]),
      ];
    case 'tested':
      return [
        headline(facts, stage.conclusion),
        '',
        ...block([
          ...stage.entries.flatMap((entry) => entryLines(facts, entry)),
          ...top,
        ]),
        ...stage.unplaced.flatMap((comment) => ['', comment]),
      ];
  }
}

/** The check run's output. */
export function checkRunText(
  facts: CheckFacts,
  stage: CheckStage,
): { readonly title: string; readonly summary: string } {
  const title =
    stage.kind === 'finding_builds'
      ? 'Finding the builds'
      : stage.kind === 'changed'
        ? 'Comparing the builds'
        : stage.kind === 'testing'
          ? `Testing: ${String(stage.runs)} runs`
          : stage.kind === 'ended_early'
            ? stage.reason === null
              ? 'No entry could run'
              : reasonTitle(stage.reason)
            : headline(facts, stage.conclusion).replace(/\.$/u, '');
  const summary = [
    ...body(facts, stage),
    '',
    `[See the check in Agentrail](${facts.checkUrl})`,
  ].join('\n');
  return { title, summary };
}

/** The summary comment, found again by its marker. */
export function commentText(facts: CheckFacts, stage: CheckStage): string {
  return [
    SUMMARY_MARKER,
    '## Agentrail — agents on this PR',
    '',
    ...body(facts, stage),
    '',
    `[See the check in Agentrail](${facts.checkUrl}) — checked \`${short(facts.headSha)}\``,
  ].join('\n');
}

export function whatHappenedWord(
  whatHappened: RecommendationWhatHappened,
): string {
  switch (whatHappened) {
    case 'blocked':
      return 'Blocked';
    case 'recovered':
      return 'Recovered';
    case 'finished_with_extra_steps':
      return 'Finished with extra steps';
    case 'picked_a_competitor':
      return 'Picked a competitor';
  }
}

/** A Markdown quote of text from a run, its lines kept. */
function quoted(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/**
 * A failed entry's comment on its line: the harness and the
 * counts, what the agent did and what the build answered, from the first
 * counted PR-build run that did not do the job, with links to that run and
 * a base run that did.
 */
export function diffCommentText(input: {
  readonly facts: CheckFacts;
  readonly entry: EntryFacts;
  readonly evidence: {
    readonly whatHappened: RecommendationWhatHappened | null;
    readonly place: string | null;
    readonly request: string | null;
    readonly reply: {
      readonly status: number | null;
      readonly text: string | null;
    } | null;
    readonly quote: string | null;
  } | null;
  readonly prRunId: string;
  readonly baseRunId: string | null;
  readonly runUrl: (runId: string) => string;
}): string {
  const { facts, entry, evidence } = input;
  const label = entry.label ?? entry.agent;
  const answered =
    evidence?.reply == null
      ? null
      : [
          evidence.reply.status === null ? null : String(evidence.reply.status),
          evidence.reply.text,
        ]
          .filter((part) => part !== null)
          .join(' ');
  const links = [
    `[PR-build run](${input.runUrl(input.prRunId)})`,
    input.baseRunId === null
      ? null
      : `[base run](${input.runUrl(input.baseRunId)})`,
  ].filter((link) => link !== null);
  return [
    `**Agentrail · new in this PR** — "${entry.workflow}", ${label}`,
    '',
    `With this PR, ${label} ${done(entry.pr)} runs; on ${facts.baseRef} (${short(facts.baseSha)}), ${done(entry.base)}.`,
    ...(evidence?.whatHappened == null || evidence.place === null
      ? []
      : [
          '',
          `${whatHappenedWord(evidence.whatHappened)} at \`${evidence.place}\`.`,
        ]),
    ...(evidence?.request == null
      ? []
      : ['', 'What the agent did:', quoted(evidence.request)]),
    ...(answered === null || answered === ''
      ? []
      : ['', 'What the build answered:', quoted(answered)]),
    ...(evidence?.quote == null
      ? []
      : ['', 'What the agent said:', quoted(evidence.quote)]),
    '',
    links.join(' · '),
  ].join('\n');
}
