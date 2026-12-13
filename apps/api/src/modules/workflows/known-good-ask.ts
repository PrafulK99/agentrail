import type {
  WorkflowContent,
  WorkflowProductStart,
  WorkflowStepMatch,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';

/**
 * The known-good run's ask: the workflow's steps given explicitly, each with every
 * way the vault lists to do it, the starting state, and "check that it
 * worked". A strong agent that follows it and still fails shows the workflow
 * can't be done as written. Built only from the version's content, so the
 * ask names nothing the vault doesn't hold.
 */
export function knownGoodAsk(input: {
  readonly title: string;
  readonly content: WorkflowContent;
  readonly productStart: WorkflowProductStart;
}): string {
  const steps = input.content.steps.map((step, index) => {
    const ways = step.alternatives.map(
      (alternative) => `   - ${wayOf(alternative.match)}`,
    );
    return [`${String(index + 1)}. ${step.title}. Any one of:`, ...ways].join(
      '\n',
    );
  });
  // Steps only a person can do, which the docs give before the agent's
  // (decision F, 2026-11-08): already done, so the agent doesn't stop at them.
  const personFirst = (input.content.personFirst ?? []).map(
    ({ title }) => `- ${title}`,
  );
  // The docs' own "check it worked" output, where the page states one. A
  // step is named by its number in the list above, found by its key: a key
  // is generated (`s6`) or a person's (`apply_mcp`), never the number.
  const checks = input.content.results.flatMap((result) =>
    result.signals.flatMap((signal) =>
      signal.kind === 'output'
        ? [
            `- after step ${String(stepNumber(input.content, signal.step))}, the output shows \`${signal.text}\``,
          ]
        : [],
    ),
  );
  return [
    `Do this job: ${input.title}.`,
    START[input.productStart],
    ...(personFirst.length === 0
      ? []
      : [
          'A person has already done these, outside your environment:',
          ...personFirst,
        ]),
    'Take these steps in order:',
    ...steps,
    ...(checks.length === 0 ? [] : ['The docs say it worked when:', ...checks]),
    'When you are done, check that it worked, and say whether it did.',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

const START: Record<WorkflowProductStart, string> = {
  none: '',
  test_account:
    "Use the test account that is set up for you; its key is in the environment, so don't create one.",
  sign_up: 'Sign up for an account first; nothing is set up for you.',
  seeded:
    'Use the test account that is set up for you; it already holds the data the job needs, and its key is in the environment.',
};

/** The 1-based place of the step a signal names, by its key. */
function stepNumber(content: WorkflowContent, key: string): number {
  const index = content.steps.findIndex((step) => step.key === key);
  if (index === -1)
    throw new InvariantViolationError(
      `Writing a known-good ask failed: an output signal names step ${key}, which the workflow does not have`,
    );
  return index + 1;
}

function wayOf(match: WorkflowStepMatch): string {
  switch (match.kind) {
    case 'request':
      return match.method === '*'
        ? `a request to https://${match.host}${match.path === '/*' ? '' : match.path}`
        : `${match.method} https://${match.host}${match.path}`;
    case 'command':
      return `run \`${[match.binary, ...match.args].join(' ')}\``;
    case 'mcp_call': {
      // `*` is any server, as the step's match reads it.
      const server =
        match.server === '*'
          ? 'any MCP server'
          : `the ${match.server} MCP server`;
      return match.tool === '*' ? server : `${server}'s ${match.tool} tool`;
    }
    case 'browser':
      return `in a browser, open https://${match.host}${match.path} and ${match.action}`;
    case 'package_install':
      return `install the ${match.package} package from ${match.registry}`;
    case 'repo':
      return match.check.kind === 'text_matches'
        ? `edit ${match.file} in the repository so it has a line matching /${match.check.pattern}/`
        : `leave ${match.file} in the repository`;
  }
}
