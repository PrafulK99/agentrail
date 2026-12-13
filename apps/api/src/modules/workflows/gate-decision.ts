import type { WorkflowContent } from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { evaluateWorkflow } from '../simulation-judging/workflow-evaluation.js';
import type { GateCheck, GateCheckResult } from './gate-checks.js';
import type {
  GateRunJudgment,
  GateVerdict,
  StoppedAt,
} from './gate-service.js';

/**
 * The gate's decisions, as pure functions over what the gate read; `workflow-gates` keeps
 * only the steps and waits.
 */

export type NextAfterJudgments =
  /** A run has no judgment yet: the version stays gating. */
  | { readonly kind: 'pending' }
  /** A known-good repeat didn't do the job: read where it stopped. */
  | { readonly kind: 'known_good_failed'; readonly runId: string }
  /** The do-nothing run read done: the gate fails without checks. */
  | { readonly kind: 'verdict'; readonly verdict: GateVerdict }
  /** Every repeat did the job: check the one with the fewest steps. */
  | {
      readonly kind: 'check';
      readonly shortest: { readonly runId: string; readonly steps: number };
    };

export function nextAfterJudgments(input: {
  readonly knownGood: readonly {
    readonly runId: string;
    readonly judgment: GateRunJudgment;
  }[];
  readonly doNothing: GateRunJudgment;
}): NextAfterJudgments {
  const judged: { runId: string; done: boolean; steps: number | null }[] = [];
  for (const { runId, judgment } of input.knownGood) {
    if (judgment.kind === 'pending') return { kind: 'pending' };
    judged.push({
      runId,
      done: judgment.done,
      steps: judgment.productTouchingSteps,
    });
  }
  if (input.doNothing.kind === 'pending') return { kind: 'pending' };

  const failed = judged.find(({ done }) => !done);
  if (failed !== undefined)
    return { kind: 'known_good_failed', runId: failed.runId };
  if (input.doNothing.done)
    return { kind: 'verdict', verdict: DO_NOTHING_DONE };

  let shortest: { runId: string; steps: number } | undefined;
  for (const run of judged) {
    if (run.steps === null) continue;
    if (shortest === undefined || run.steps < shortest.steps)
      shortest = { runId: run.runId, steps: run.steps };
  }
  if (shortest === undefined)
    throw new InvariantViolationError(
      'Gating a workflow failed: no known-good run has a step count',
    );
  return { kind: 'check', shortest };
}

export type NextAfterRecord =
  /** The do-nothing run has no judgment yet: the version stays gating. */
  | { readonly kind: 'pending' }
  /** The do-nothing run read done: the gate fails without checks. */
  | { readonly kind: 'verdict'; readonly verdict: GateVerdict }
  /** Check the proof's own record. */
  | { readonly kind: 'check' };

/**
 * A proven version's gate: the attempt or run that proved it is the
 * known-good, so only the do-nothing run is read. There is no
 * known-good-failed here: the steps were accepted as proven because they
 * read done by code on that very record.
 */
export function nextAfterRecord(input: {
  readonly doNothing: GateRunJudgment;
}): NextAfterRecord {
  if (input.doNothing.kind === 'pending') return { kind: 'pending' };
  if (input.doNothing.done)
    return { kind: 'verdict', verdict: DO_NOTHING_DONE };
  return { kind: 'check' };
}

const DO_NOTHING_DONE: GateVerdict = {
  kind: 'needs_attention',
  reason: 'gate_failed',
  statusReason:
    'The do-nothing run read done: the workflow can’t tell the work from nothing done.',
};

/** The verdict for a known-good repeat that didn't do the job. */
export function knownGoodFailedVerdict(
  stoppedAt: StoppedAt | null,
): GateVerdict {
  return {
    kind: 'needs_attention',
    reason: 'known_good_failed',
    statusReason: knownGoodFailedReason(stoppedAt),
  };
}

function knownGoodFailedReason(stoppedAt: StoppedAt | null): string {
  if (stoppedAt === null)
    return 'The known-good run reached every step, but the job was not done.';
  const { attempt } = stoppedAt;
  const response =
    attempt === null
      ? '.'
      : attempt.status === null
        ? `: \`${attempt.operation}\` failed.`
        : `: ${attempt.operation} answered ${String(attempt.status)}.`;
  return `Known-good run stopped at step ${String(stoppedAt.position)} "${stoppedAt.title}"${response}`;
}

const CHECK_SENTENCE: Record<GateCheck, string> = {
  cut_before_deciding: 'a run stopped before the work still read done',
  remove_step_event: 'removing a step’s event left it reached',
  error_response: 'an errored response still read done',
  empty_state_read: 'an empty state read still read done',
  revert_file: 'putting the file back still read done',
  output_removed: 'taking the docs’ expected output out still read done',
  step_unreached: 'a step no known-good run reached',
};

/** Ready when every check flipped, else the checks that didn't, in one sentence. */
export function checksVerdict(
  checks: readonly GateCheckResult[],
  /** The known-good with the fewest steps; none for a version an attempt proved. */
  shortest?: { readonly runId: string; readonly steps: number },
): GateVerdict {
  const failed = checks.filter(({ flipped }) => !flipped);
  if (failed.length === 0)
    return shortest === undefined
      ? { kind: 'ready' }
      : { kind: 'ready', shortest };
  const sentences = new Set(failed.map(({ check }) => CHECK_SENTENCE[check]));
  return {
    kind: 'needs_attention',
    reason: 'gate_failed',
    statusReason: `Gate checks failed: ${[...sentences].join('; ')}.`,
  };
}

/**
 * What the Brand Vault is told about a failed known-good: the failed attempt
 * at the step it stopped at, or nulls when it tried nothing that failed there
 * or reached every step without doing the job. Every failed known-good is
 * told, whatever the attempt (the user, 2026-11-09, reversing "only a 404 or
 * 410"): the vault researches the job again, and only after that does
 * Recommendations count the failure.
 */
export function knownGoodFailure(stoppedAt: StoppedAt | null) {
  const attempt = stoppedAt?.attempt;
  if (attempt === undefined || attempt === null)
    return { surface: null, operation: null, status: null };
  const { surface, operation, status } = attempt;
  return { surface, operation, status };
}

type RecordSteps = Parameters<typeof evaluateWorkflow>[0]['steps'];

/**
 * The failed attempt behind an unreached step: the last request answered
 * 4xx or 5xx on a host the step's request alternatives name, the last
 * failed command of a binary its command alternatives name, or the last
 * browser action that errored on a host its browser alternatives name, after
 * the last step reached before it. A failure anywhere else, such as a docs page
 * answering 404, names no attempt, so it never reaches the Brand Vault as a
 * refused operation (G-B, 2026-11-05). Hosts and binaries, not whole
 * matches: a request the step fully matches would have reached it.
 */
export function failedAttempt(
  steps: RecordSteps,
  step: WorkflowContent['steps'][number],
  reachedSeqs: readonly number[],
): StoppedAt['attempt'] {
  const after = reachedSeqs.length === 0 ? -1 : Math.max(...reachedSeqs);
  const hosts = new Set(
    step.alternatives.flatMap(({ match }) =>
      match.kind === 'request' ? [match.host.toLowerCase()] : [],
    ),
  );
  const binaries = new Set(
    step.alternatives.flatMap(({ match }) =>
      match.kind === 'command' ? [match.binary] : [],
    ),
  );
  const pages = new Set(
    step.alternatives.flatMap(({ match }) =>
      match.kind === 'browser' ? [match.host.toLowerCase()] : [],
    ),
  );
  const failed = steps.findLast(
    (each) =>
      each.seq > after &&
      ((each.kind === 'request' &&
        each.status !== null &&
        each.status >= 400 &&
        hosts.has(each.host.toLowerCase())) ||
        (each.kind === 'command' &&
          each.succeeded === false &&
          binaries.has(each.binary)) ||
        (each.kind === 'browser' &&
          each.succeeded === false &&
          pages.has(each.host.toLowerCase()))),
  );
  if (failed?.kind === 'request') {
    const way = step.alternatives.find(
      ({ match }) =>
        match.kind === 'request' &&
        match.host.toLowerCase() === failed.host.toLowerCase(),
    );
    return {
      surface: way?.surface ?? 'api',
      operation: `${failed.method} ${failed.path}`,
      status: failed.status,
    };
  }
  if (failed?.kind === 'command')
    return {
      surface: 'cli',
      operation: [failed.binary, ...failed.args].join(' '),
      status: null,
    };
  if (failed?.kind === 'browser') {
    const way = step.alternatives.find(
      ({ match }) =>
        match.kind === 'browser' &&
        match.host.toLowerCase() === failed.host.toLowerCase(),
    );
    return {
      surface: way?.surface ?? 'web_app',
      operation: `${failed.action} on ${failed.host}${failed.path}`,
      status: null,
    };
  }
  return null;
}
