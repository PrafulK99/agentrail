import type {
  BrandVaultSnapshot,
  SimulationOutcome,
  SimulationSignalVerdict,
  SimulationSurface,
  WorkflowContent,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';
import {
  alternateRouteEvents,
  customCriteriaEvents,
  judgedEvents,
  surfaceWords,
} from './judged-events.js';
import { hasUnreadWorkspaceHost } from './surfaces.js';
import type { ExperienceFacts } from './judgment-rows.js';
import {
  NOT_DONE_OUTCOMES,
  type AnsweredQuestion,
  type PlannedQuestion,
} from './questions.js';
import {
  decide,
  type JudgedRecord,
  type JudgedSignals,
} from './workflow-evaluation.js';

/**
 * The done judgement in judging's pass: which judge
 * signals it answers, whether a model is asked or the record already says,
 * and the run's outcome once its answer is in. Pure, and everything it keeps
 * is plain data, so it crosses the judging job's step boundaries.
 */

/** The signals of each result, in trust order: all `decide` needs of the content. */
export type ResultSignals = readonly {
  readonly signals: readonly { readonly key: string }[];
}[];

export type DoneJudgementPlan =
  | {
      /** A model is asked once; its answer fills every signal named. */
      readonly kind: 'ask';
      readonly signalKeys: readonly string[];
      readonly results: ResultSignals;
      readonly question: PlannedQuestion;
      readonly alternateRoute?: true;
      readonly customCriteria?: true;
      readonly standalone?: true;
    }
  | {
      /** The record answers without a call. */
      readonly kind: 'decided';
      readonly signalKeys: readonly string[];
      readonly results: ResultSignals;
      readonly verdict: 'not_done' | 'unavailable';
      readonly customCriteria?: true;
      readonly standalone?: true;
    };

/**
 * The `job_done` judge signals no earlier signal of their result decided:
 * every signal before one, read in trust order, is unavailable. A result an
 * earlier signal decided is not asked about.
 */
export function judgeSignalsToAnswer(
  content: WorkflowContent,
  verdicts: ReadonlyMap<string, SimulationSignalVerdict>,
): string[] {
  return content.results.flatMap((result) => {
    for (const signal of result.signals) {
      if (signal.kind === 'judge' && signal.templateId === 'job_done')
        return [signal.key];
      if (verdicts.get(signal.key) !== 'unavailable') return [];
    }
    return [];
  });
}

/** A negative, deciding request signal can leave another route to the job open. */
function requestDecidedNotDone(
  content: WorkflowContent,
  experience: ExperienceFacts,
): boolean {
  const negativeKeys = new Set(
    experience.signals
      .filter((signal) => signal.deciding && signal.verdict === 'not_done')
      .map((signal) => signal.signalKey),
  );
  return content.results.some(({ signals }) =>
    signals.some(
      (signal) => signal.kind === 'request' && negativeKeys.has(signal.key),
    ),
  );
}

/**
 * Ask about undecided job signals or investigate another route after a
 * negative request signal when the record has positive workspace evidence.
 * Missing evidence makes ordinary judge signals unavailable.
 */
export function doneJudgementPlan(input: {
  readonly content: WorkflowContent;
  readonly promptText: string;
  readonly experience: ExperienceFacts;
  readonly record: JudgedRecord;
  /** The stream and network parts were stored complete. */
  readonly evidenceComplete: boolean;
  readonly snapshot: BrandVaultSnapshot;
  readonly surface: SimulationSurface | null;
  readonly judgeInstructions?: string | null;
  readonly finalResponse?: string | null;
}): DoneJudgementPlan | null {
  const { content, record, snapshot } = input;
  const hasCustomCriteria = input.judgeInstructions != null;
  const signalKeys = judgeSignalsToAnswer(
    content,
    new Map(
      input.experience.signals.map((one) => [one.signalKey, one.verdict]),
    ),
  );
  const evidenceComplete =
    input.evidenceComplete &&
    record.networkRead &&
    record.networkComplete &&
    !hasUnreadWorkspaceHost(record.undecryptedHosts, snapshot);
  const alternate = evidenceComplete ? alternateEventsFor(input) : [];
  const alternateRoute = alternate.length > 0;
  if (signalKeys.length === 0 && !alternateRoute && !hasCustomCriteria)
    return null;
  const results = content.results.map((result) => ({
    signals: result.signals.map(({ key }) => ({ key })),
  }));
  if (content.job === null && signalKeys.length > 0)
    throw new InvariantViolationError(
      'a workflow version with a job_done judge signal has no job to judge it against',
    );
  const job = content.job ?? {
    text: input.promptText,
    outcome: content.results.map(({ title }) => title).join('\n'),
  };
  const decided = (verdict: 'not_done' | 'unavailable') =>
    ({
      kind: 'decided',
      signalKeys,
      results,
      verdict,
      ...(hasCustomCriteria ? { customCriteria: true as const } : {}),
    }) as const;
  if (!evidenceComplete && !hasCustomCriteria) return decided('unavailable');
  const events = hasCustomCriteria
    ? customCriteriaEvents(record, snapshot)
    : alternateRoute
      ? alternate
      : judgedEvents(record, snapshot, true);
  if (events.length === 0)
    return decided(evidenceComplete ? 'not_done' : 'unavailable');
  return {
    kind: 'ask',
    signalKeys,
    results,
    ...(alternateRoute && !hasCustomCriteria ? { alternateRoute: true } : {}),
    ...(hasCustomCriteria ? { customCriteria: true } : {}),
    question: {
      key: 'job_done',
      subject: { kind: 'none' },
      question: {
        kind: 'job_done',
        input: {
          job: job.text,
          outcome: job.outcome,
          surface: surfaceWords(input.surface),
          expectedSurface: input.surface,
          ...(alternateRoute && !hasCustomCriteria
            ? { alternateRoute: true }
            : {}),
          ...(hasCustomCriteria
            ? {
                judgeInstructions: input.judgeInstructions,
                finalResponse: input.finalResponse ?? null,
                customCriteria: true,
              }
            : {}),
          events,
        },
      },
    },
  };
}

/**
 * Unified outcome judgement for a standalone run (`workflow_version_id === null`)
 * whose scenario version defines `judge_instructions`.
 */
export function standaloneDoneJudgementPlan(input: {
  readonly promptText: string;
  readonly judgeInstructions: string;
  readonly finalResponse: string | null;
  readonly record: JudgedRecord;
  readonly evidenceComplete: boolean;
  readonly snapshot: BrandVaultSnapshot;
  readonly surface: SimulationSurface | null;
}): DoneJudgementPlan {
  const events = customCriteriaEvents(input.record, input.snapshot);
  if (events.length === 0) {
    return {
      kind: 'decided',
      signalKeys: [],
      results: [],
      verdict: input.evidenceComplete ? 'not_done' : 'unavailable',
      customCriteria: true,
      standalone: true,
    };
  }
  return {
    kind: 'ask',
    signalKeys: [],
    results: [],
    customCriteria: true,
    standalone: true,
    question: {
      key: 'job_done',
      subject: { kind: 'none' },
      question: {
        kind: 'job_done',
        input: {
          job: input.promptText,
          outcome: input.judgeInstructions,
          surface: surfaceWords(input.surface),
          expectedSurface: input.surface,
          judgeInstructions: input.judgeInstructions,
          finalResponse: input.finalResponse,
          customCriteria: true,
          events,
        },
      },
    },
  };
}

function alternateEventsFor(input: Parameters<typeof doneJudgementPlan>[0]) {
  return requestDecidedNotDone(input.content, input.experience)
    ? alternateRouteEvents(input.record, input.snapshot)
    : [];
}

/** The judge signals' answers: the plan's own verdict, or the model's once checked. */
export function judgedSignalsOf(
  plan: DoneJudgementPlan,
  answer: AnsweredQuestion | undefined,
): JudgedSignals | 'failed' {
  if (plan.kind === 'decided')
    return new Map(
      plan.signalKeys.map((key) => [key, { verdict: plan.verdict, seq: null }]),
    );
  if (answer === undefined)
    throw new InvariantViolationError(
      'the done judgement was planned and its answer is missing',
    );
  const outcome = answer.outcome;
  if (outcome.kind === 'failed') return 'failed';
  if (outcome.value.kind !== 'job_done')
    throw new InvariantViolationError(
      `the done judgement was answered as ${outcome.value.kind}`,
    );
  const answerVerdict = outcome.value.verdict;
  const verdict =
    answerVerdict === 'done_other_route'
      ? 'done'
      : answerVerdict === 'not_reached_diy' ||
          answerVerdict === 'not_reached_competitor'
        ? 'not_done'
        : answerVerdict;
  const seq = verdict === 'done' ? (outcome.evidence?.seq ?? null) : null;
  return new Map(plan.signalKeys.map((key) => [key, { verdict, seq }]));
}

/**
 * The experience facts with the judge signals' answers in: each signal's
 * verdict, which signal decides each result, and the outcome. Everything
 * else (surfaces, errors, where it stopped) does not read a signal.
 */
export function experienceWith(
  experience: ExperienceFacts,
  results: ResultSignals,
  judged: JudgedSignals,
): ExperienceFacts {
  const decided = decide(
    results,
    experience.steps,
    experience.signals.map((one) => ({
      signalKey: one.signalKey,
      ...(judged.get(one.signalKey) ?? { verdict: one.verdict, seq: one.seq }),
    })),
    experience.neededPerson.length > 0,
  );
  return { ...experience, signals: decided.signals, outcome: decided.outcome };
}

function customOutcomeOf(
  verdict:
    | 'done'
    | 'done_other_route'
    | 'not_done'
    | 'unavailable'
    | 'not_reached_diy'
    | 'not_reached_competitor',
): SimulationOutcome {
  switch (verdict) {
    case 'done':
      return 'done_expected_route';
    case 'done_other_route':
      return 'done_other_route';
    case 'not_done':
      return 'not_reached';
    case 'not_reached_diy':
      return 'not_reached_diy';
    case 'not_reached_competitor':
      return 'not_reached_competitor';
    case 'unavailable':
      return 'undetermined';
  }
}

/** Single unified outcome for a standalone run evaluated with judge instructions. */
export function standaloneOutcomeOf(
  plan: DoneJudgementPlan,
  answer: AnsweredQuestion | undefined,
): SimulationOutcome {
  if (plan.kind === 'decided') {
    return customOutcomeOf(plan.verdict);
  }
  if (answer === undefined) {
    throw new InvariantViolationError(
      'the done judgement was planned and its answer is missing',
    );
  }
  if (answer.outcome.kind === 'failed') return 'unobservable';
  if (answer.outcome.value.kind !== 'job_done') {
    throw new InvariantViolationError(
      `the done judgement was answered as ${answer.outcome.value.kind}`,
    );
  }
  return customOutcomeOf(answer.outcome.value.verdict);
}

/** The same checked outcome drives both publication and the claimed-outcome question. */
export function experienceAfterDone(
  experience: ExperienceFacts,
  plan: DoneJudgementPlan,
  answer: AnsweredQuestion | undefined,
): ExperienceFacts {
  const judged = judgedSignalsOf(plan, answer);
  if (judged === 'failed') return { ...experience, outcome: 'unobservable' };
  const verified = experienceWith(experience, plan.results, judged);
  const value =
    answer?.outcome.kind === 'answered' &&
    answer.outcome.value.kind === 'job_done'
      ? answer.outcome.value.verdict
      : undefined;
  if (plan.customCriteria === true && value !== undefined) {
    return { ...verified, outcome: customOutcomeOf(value) };
  }
  switch (value) {
    case 'done_other_route':
    case 'not_reached_diy':
    case 'not_reached_competitor':
      return { ...verified, outcome: value };
    case 'done':
    case 'not_done':
    case 'unavailable':
    case undefined:
      return verified;
  }
}

/** What members read for a claimed outcome that waited on a done judgement that failed. */
export const JUDGING_OUTCOME_NOT_JUDGED =
  'This answer could not be evaluated because the run’s outcome could not be evaluated.';

/**
 * Whether to ask the claimed outcome once the done judgement came back: it
 * is asked only when the run's outcome is not done, as it always is, and
 * that outcome is known only now. When the done judgement failed the outcome
 * is unknown, so the claimed outcome is not asked and fails with it.
 */
export function claimedOutcomeAfter(input: {
  readonly candidate: PlannedQuestion | null;
  readonly plan: DoneJudgementPlan;
  readonly experience: ExperienceFacts;
  readonly answers: readonly AnsweredQuestion[];
}): {
  readonly ask: readonly PlannedQuestion[];
  readonly failed: readonly AnsweredQuestion[];
} {
  if (input.candidate === null) return { ask: [], failed: [] };
  const answer = input.answers.find((one) => one.kind === 'job_done');
  if (answer?.outcome.kind === 'failed')
    return {
      ask: [],
      failed: [
        {
          kind: 'claimed_outcome',
          subject: { kind: 'none' },
          outcome: {
            kind: 'failed',
            cause: JUDGING_OUTCOME_NOT_JUDGED,
            failureType: 'unobservable',
          },
        },
      ],
    };
  const outcome = experienceAfterDone(
    input.experience,
    input.plan,
    answer,
  ).outcome;
  return NOT_DONE_OUTCOMES.includes(outcome)
    ? { ask: [input.candidate], failed: [] }
    : { ask: [], failed: [] };
}
