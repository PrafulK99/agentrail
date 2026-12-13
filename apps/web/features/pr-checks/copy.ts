import type {
  PrCheckConclusion,
  PrCheckEntryProblem,
  PrCheckEntryResult,
  PrCheckReason,
  PrCheckState,
  PrCheckSummary,
  SimulationTestSide,
} from '@agentrail/contracts';

// A commit as GitHub shows it in a pull request: its first seven characters.
export function shortSha(sha: string) {
  return sha.slice(0, 7);
}

// `mailer/mailer-mcp` as the product doc names it in a sentence: `mailer-mcp`.
function repositoryName(repository: string) {
  return repository.slice(repository.indexOf('/') + 1);
}

// Why a check ended neutral or skipped without a compared result.
const reasonSentences: Record<
  PrCheckReason,
  (check: PrCheckSummary) => string
> = {
  unmatched: (check) =>
    `${repositoryName(check.repository)} publishes no package or site this workspace's Brand Vault lists`,
  no_base_build: (check) =>
    `No build of ${check.baseRef} at ${shortSha(check.baseSha)} to compare against`,
  no_pr_build: (check) =>
    `No preview for ${shortSha(check.headSha)}. The repository's CI made no preview deployment or preview package for it`,
  preview_needs_sign_in: () =>
    'The preview needs a sign-in, so agents cannot reach it',
  nothing_changed: () =>
    "Nothing agents reach differs between the base build and this PR's build",
  no_check_file: () =>
    'No checks configured. The repository has no agentrail.yml at its root; copy the drafted file to add one',
  invalid_check_file: () => 'agentrail.yml could not be read as a check file',
  not_tested_on_push: () =>
    'Not tested on push. PR checks test when a pull request is opened or marked ready for review, and on Re-run',
  // The newer head commit is not part of the check's record.
  superseded: () => 'Superseded by a newer commit',
  pr_closed: () => 'The pull request was closed',
  could_not_finish: () => 'Agentrail could not finish this check',
};

export function reasonSentence(check: PrCheckSummary) {
  return check.reason === null ? null : reasonSentences[check.reason](check);
}
export const prChecksCopy = {
  navigation: 'PR checks',
  title: 'PR checks',
  description:
    'Agents run against each pull request’s build and its base branch’s build, side by side.',
  loading: 'Loading PR checks',
  unavailable: 'PR checks could not be loaded.',
  refreshFailed: 'PR checks could not be refreshed.',
  empty: 'No PR checks yet',
  emptyHint:
    'A check starts when a pull request is opened or pushed on a repository the Agentrail GitHub app is installed on.',
  noMatches: 'No PR checks match these filters',
  clearFilters: 'Clear filters',
  draftedFiles: 'Drafted check files',
  draftedFile: (repository: string) => `agentrail.yml for ${repository}`,
  chartTitle: 'Checks per day',
  chartWindow: 'last 14 days',
  chartLabel: 'PR checks per day over the last 14 days, by conclusion',
  chartLoading: 'Loading checks per day',
  chartUnavailable: 'Checks per day could not be loaded.',
  filters: 'Filter PR checks',
  all: 'All',
  repositoryColumn: 'Repository',
  pullRequestColumn: 'Pull request',
  headColumn: 'Commit',
  conclusionColumn: 'Result',
  whenColumn: 'When',
  more: 'Load more',
  loadingMore: 'Loading more PR checks',
  pullRequest: (prNumber: number, title: string) =>
    `#${String(prNumber)} ${title}`,
  conclusions: {
    success: 'Success',
    failure: 'Failure',
    neutral: 'Neutral',
    skipped: 'Skipped',
  } satisfies Record<PrCheckConclusion, string>,
  // A check that has not ended has no conclusion yet; it shows where it is.
  states: {
    finding_builds: 'Finding builds',
    testing: 'Testing',
  } satisfies Record<Exclude<PrCheckState, 'ended'>, string>,
} as const;

export const prCheckDetailCopy = {
  loading: 'Loading PR check',
  unavailable: 'This PR check could not be loaded.',
  refreshFailed: 'This PR check could not be refreshed.',
  allChecks: 'All PR checks',
  openOnGitHub: 'Open on GitHub',
  checkedLine: (
    repository: string,
    prNumber: number,
    head: string,
    baseRef: string,
  ) => `${repository} #${String(prNumber)} · ${head} into ${baseRef}`,
  baseBuild: 'Base build',
  prBuild: 'PR build',
  liveAt: (sha: string) => `live, at ${sha}`,
  liveBehind: (host: string, live: string, branched: string) =>
    `Live ${host} is at ${live}; this PR branched from ${branched}. Differences from the commits between them may show as this PR's.`,
  changed: 'What this PR changes',
  packageFiles: (name: string, files: number) =>
    `package ${name}: ${String(files)} file${files === 1 ? '' : 's'} differ`,
  added: 'Added',
  removed: 'Removed',
  changedName: 'Changed',
  docsPages: (host: string) => `docs on ${host}`,
  mcpTools: (host: string) => `MCP server ${host}`,
  draftedFile: 'Open the drafted file',
  entriesLabel: 'Checks in agentrail.yml',
  entryName: (name: string, agent: string) => `${name} · ${agent}`,
  thisPr: (head: string) => `this PR (${head})`,
  onBase: (baseRef: string, base: string) => `${baseRef} (${base})`,
  doneOf: (done: number, counted: number) =>
    `done ${String(done)} of ${String(counted)}`,
  // An entry's result.
  results: {
    testing: () => 'Still running',
    passed: () => 'Passed',
    new_in_this_pr: () => 'Failed: new in this PR',
    already_failing: (baseRef: string) => `Already failing on ${baseRef}`,
    not_tested: () => 'Not tested',
    not_tested_on_base: () => 'Not tested on the base',
    unresolved: () => 'Not run',
  } satisfies Record<PrCheckEntryResult, (baseRef: string) => string>,
  // Why a result has no comparison.
  notTested:
    "No run reached the PR build, or every run failed because of a problem on Agentrail's side.",
  notTestedOnBase:
    "No base run reached the base build, or every one failed because of a problem on Agentrail's side.",
  // Why an entry did not resolve (HLD 3.2).
  problems: {
    unknown_workflow: 'No workflow of this workspace has this name.',
    ambiguous_workflow: 'Two workflows of this workspace have this name.',
    needs_attention: 'The workflow has no version to run.',
    no_named_scenario: 'The workflow has no scenario that names the product.',
    unknown_agent: "The workflow's scenario does not run on this agent.",
  } satisfies Record<PrCheckEntryProblem, string>,
  runsLabel: 'Runs',
  sides: { b: 'PR build', a: 'base build' } satisfies Record<
    SimulationTestSide,
    string
  >,
  runNumber: (side: string, index: number) =>
    `Run ${String(index + 1)} on the ${side}`,
  counted: 'counted',
  notCounted: 'not counted',
  done: 'done',
  notDone: 'not done',
  steps: (steps: number) =>
    `${String(steps)} ${steps === 1 ? 'step' : 'steps'}`,
  tokens: (tokens: string) => `${tokens} tokens`,
} as const;

export const prCheckFileCopy = {
  title: 'Drafted check file',
  loading: 'Loading the drafted check file',
  unavailable: 'The drafted check file could not be loaded.',
  refreshFailed: 'The drafted check file could not be refreshed.',
  allChecks: 'All PR checks',
  noRepository: 'No repository named',
  noRepositoryHint:
    'Open the drafted file from a repository on the PR checks page.',
  where: (repository: string) =>
    `Put this at the root of ${repository} as agentrail.yml.`,
  fileLabel: (repository: string) => `agentrail.yml for ${repository}`,
  fileName: 'agentrail.yml',
  copyWord: 'Copy',
  copyLabels: {
    idle: 'Copy agentrail.yml',
    copied: 'agentrail.yml copied',
    failed: 'Could not copy agentrail.yml',
  },
} as const;
