import type {
  SdkSetupPlanSnapshot,
  SdkSetupPrState,
  SdkSetupReport,
  SdkSetupReportOutcome,
  SdkSetupServiceKind,
} from '@agentrail/contracts';

/**
 * What a reviewer reads, ported from #514's
 * `pull-request-body.ts` (`d67be476d`). Written from the attempt's frozen
 * snapshot and the agent's parsed report, so the shape is the API's: the
 * agent supplies facts, and this decides what is said about them and in
 * what order. Variables are named, never given a value: the snapshot and the
 * report have no field that holds one. Pure.
 */

export const SETUP_PULL_REQUEST_TITLE = 'Set up Agentrail journeys';

/** Another repository of the plan, with the pull request it has. */
export interface SiblingPullRequest {
  readonly fullName: string;
  readonly url: string;
  readonly state: SdkSetupPrState;
}

/**
 * GitHub's limit on a description is 65,536 characters; text made inert
 * grows, so the body stops short of it.
 */
const BODY_MAX = 60_000;

const ZERO_WIDTH_SPACE = '\u200B';

/**
 * Model-written text as words and nothing else. A file the agent read can
 * steer what it writes, and GitHub acts on a body before anyone reviews it: an
 * image is fetched from whatever host it names, `Closes #12` closes an issue
 * on merge, `@name` notifies, and an HTML comment hides text from the reader.
 *
 * Checked against what GitHub renders. A space after `://` or `www.` still
 * autolinks, and a URL parser drops it from the host, so it goes inside them.
 *  links like `#12`. `$` opens math, even as a reference, and only a
 * space in front of it stops that. References come last, because their own `#`
 * must not be broken.
 */
export function inert(text: string): string {
  return text
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replaceAll(
      /[@#]|(?<=:)(?=\/\/)|(?<=\bwww)(?=\.)|(?<=\bgh)(?=-\d)|(?=\$)/giu,
      `$&${ZERO_WIDTH_SPACE}`,
    )
    .replaceAll(
      /[\\`*_~[\]()<>!|&]/gu,
      (character) => `&#${String(character.codePointAt(0))};`,
    );
}

/**
 * A commit message the agent wrote, made unable to act on GitHub: a
 * reference closes that issue once the commit reaches
 * the default branch, and `@name` notifies. Unlike a description a message
 * is not Markdown, so only those are broken, with the same zero-width space.
 */
export function inertCommitMessage(message: string): string {
  return message.replaceAll(
    /[@#]|(?<=\bgh)(?=-\d)/giu,
    `$&${ZERO_WIDTH_SPACE}`,
  );
}

/** A Markdown code span would end at a backtick the model wrote. */
function code(text: string): string {
  return `<code>${inert(text)}</code>`;
}

function list(items: readonly string[]): string {
  return items.map((item) => `- ${inert(item)}`).join('\n');
}

const KIND_WORDS: Readonly<Record<SdkSetupServiceKind, string>> = {
  edge: 'edge',
  browser: 'browser site',
  server: 'server',
  cli: 'command-line tool',
};

const OUTCOME_WORDS: Readonly<Record<SdkSetupReportOutcome, string>> = {
  set_up: 'Set up',
  failed: 'Failed',
  skipped: 'Skipped',
  not_verified: 'Set up, not verified',
};

const STATE_WORDS: Readonly<Record<SdkSetupPrState, string>> = {
  open: 'open',
  merged: 'merged',
  closed: 'closed',
};

function servicesSection(
  snapshot: SdkSetupPlanSnapshot,
  report: SdkSetupReport,
): string {
  const lines = snapshot.services.map((service) => {
    const reported = report.services.find(
      (one) => one.appPath === service.appPath && one.kind === service.kind,
    );
    const what = `${code(service.appPath)} (${KIND_WORDS[service.kind]}, ${code(`${service.sdk} ${service.sdkVersion}`)})`;
    return reported === undefined
      ? `- ${what}: the run did not report on it.`
      : `- ${what}: ${OUTCOME_WORDS[reported.outcome]}. ${inert(reported.summary)}`;
  });
  return `## What this sets up\n\n${lines.join('\n')}`;
}

/**
 * Every variable the code reads: the report's, with where the agent says
 * each is set, and any the snapshot's sources name that the report left out.
 */
function variablesSection(
  snapshot: SdkSetupPlanSnapshot,
  report: SdkSetupReport,
): string | null {
  const rows = new Map(
    report.variables.map(({ name, where }) => [name, where]),
  );
  for (const service of snapshot.services)
    for (const name of service.source?.variables ?? [])
      if (!rows.has(name))
        rows.set(
          name,
          "Where this service's other environment variables are set",
        );
  if (rows.size === 0) return null;
  return [
    '## Before this does anything',
    'Nothing changes until these are set, so merging first is safe. `AGENTRAIL_SECRET` and `AGENTRAIL_HASH_KEY` come from the journey source in Agentrail, which shows them once when the source is created; never put either in code.',
    `| Variable | Where |\n| --- | --- |\n${[...rows]
      .map(([name, where]) => `| ${code(name)} | ${inert(where)} |`)
      .join('\n')}`,
  ].join('\n\n');
}

function siblingsSection(
  siblings: readonly SiblingPullRequest[],
): string | null {
  if (siblings.length === 0) return null;
  return `## Part of the same setup\n\n${siblings
    .map(
      ({ fullName, url, state }) =>
        `- ${fullName}: ${url} (${STATE_WORDS[state]})`,
    )
    .join('\n')}`;
}

/** Sections in order, cut at a whole section once GitHub's limit is near. */
function joined(sections: readonly (string | null)[]): string {
  const cut =
    'The rest of this description was cut to fit on GitHub. The setup page in Agentrail shows all of it.';
  let body = '';
  for (const section of sections) {
    if (section === null) continue;
    const next = body === '' ? section : `${body}\n\n${section}`;
    if (next.length > BODY_MAX) return `${body}\n\n${cut}`;
    body = next;
  }
  return body;
}

export function pullRequestBody(input: {
  readonly snapshot: SdkSetupPlanSnapshot;
  readonly report: SdkSetupReport;
  /** The commit the change is built on: the default branch when the run cloned it. */
  readonly baseCommit: string;
  /** The plan's other repositories that have a pull request. */
  readonly siblings: readonly SiblingPullRequest[];
}): string {
  const { snapshot, report } = input;
  return joined([
    `Agentrail set up its SDK in ${snapshot.services.length === 1 ? 'one service' : `${String(snapshot.services.length)} services`} of this repository, so its journeys show what agents and people do here.`,
    servicesSection(snapshot, report),
    variablesSection(snapshot, report),
    snapshot.contracts.length > 0
      ? `## What other services must agree on\n\n${list(snapshot.contracts.map(({ sentence }) => sentence))}`
      : null,
    snapshot.mergeOrder.length > 0
      ? `## Merge order\n\n${list(snapshot.mergeOrder)}`
      : null,
    siblingsSection(input.siblings),
    report.checks.length > 0
      ? `## What was checked\n\n${report.checks
          .map(({ command, result }) => `- ${code(command)}: ${inert(result)}`)
          .join('\n')}`
      : '## What was checked\n\nThe run reported no checks for this change.',
    report.followUps.length > 0
      ? `## For you to do or decide\n\n${list(report.followUps)}`
      : null,
    `Services were found at ${input.snapshot.discoveredCommit.slice(0, 12)}; this change is built on ${input.baseCommit.slice(0, 12)}. Opened by Agentrail. Nothing merges without you.`,
  ]);
}
