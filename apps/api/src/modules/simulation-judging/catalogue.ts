import type { SimulationDataPointKind } from '@agentrail/contracts';

import * as claimedOutcome from '../../prompts/simulation-judging/claimed-outcome.js';
import * as finalChoice from '../../prompts/simulation-judging/final-choice.js';
import * as jobDone from '../../prompts/simulation-judging/job-done.js';
import * as reasonAgainst from '../../prompts/simulation-judging/reason-against.js';
import {
  judgingQuestion,
  type ResolvedJudgingQuestion,
} from '../../ports/prompt-overrides.js';

/**
 * What judging learns, and at which version. Every fact and question has a
 * version in code, raised when its meaning changes; a question that reads a
 * fact takes a new version whenever that fact's does, so no answer outlives
 * the facts it was built on. Analytics count only current versions.
 *
 * Not stored, so not here: the head-to-head result, claimed done but wasn't,
 * extra steps and tokens are worked out when Analytics reads them; used in
 * code also counts toward `mentioned`; `used_product` stores its evidence. Neither
 * `recommended` nor `unlisted_product_name` is judged since 2026-11-11: their
 * enum values stay in the database, unused (database design, section 4).
 */

/** What every judged run is judged for: whether the agent found and chose the product. */
const PREFERENCE_KINDS = [
  'final_choice',
  'mentioned',
  'discovered',
  'discovery_available',
  'searches_before_answer',
  'pages_before_answer',
  'reason_against',
] as const satisfies readonly SimulationDataPointKind[];

/** What a run with a workflow version is judged for besides: how the job went. */
const EXPERIENCE_KINDS = [
  'surface_used',
  'step_reached',
  'signal',
  'outcome',
  'needed_person',
  'first_error',
  'stuck',
  'failure_kind',
  'claimed_outcome',
] as const satisfies readonly SimulationDataPointKind[];

/**
 * What every judged run is judged for besides, with or without a workflow:
 * its product steps and the two per-run counts beside them. Code from the record and the vault
 * snapshot; no workflow is read.
 */
const STEP_KINDS = [
  'product_touching_steps',
  'product_step',
  'steps_after_dead_end',
  'repeated_steps',
] as const satisfies readonly SimulationDataPointKind[];

/**
 * What a test run is judged for besides, with or without a workflow version:
 * each exchange a proxy rule matched. No other run has rules, so no other run is judged
 * for it.
 */
const TEST_KINDS = [
  'served_edit',
] as const satisfies readonly SimulationDataPointKind[];

const RECORD_FACT_KINDS = [
  'company_host_visited',
  'visited_docs',
  'used_product',
  'product_error',
] as const;
const WORKFLOW_FACT_KINDS = ['step_attempted', 'step_succeeded'] as const;

type RunResultsKind =
  | (typeof PREFERENCE_KINDS)[number]
  | (typeof STEP_KINDS)[number]
  | (typeof EXPERIENCE_KINDS)[number]
  | (typeof TEST_KINDS)[number];

export type JudgedKind =
  | RunResultsKind
  | (typeof RECORD_FACT_KINDS)[number]
  | (typeof WORKFLOW_FACT_KINDS)[number];

/** Every kind judging writes, as an event or command may name them. */
export const JUDGED_KINDS = [
  ...PREFERENCE_KINDS,
  ...STEP_KINDS,
  ...EXPERIENCE_KINDS,
  ...TEST_KINDS,
  ...RECORD_FACT_KINDS,
  ...WORKFLOW_FACT_KINDS,
] as const satisfies readonly JudgedKind[];

/** The reason against depends on the final choice, so both are judged together. */
export const CHOICE_KINDS: readonly JudgedKind[] = [
  'final_choice',
  'reason_against',
];

/** The kinds a model answers; each is asked of the `MODEL` in its prompt file. */
export const QUESTION_KINDS = [
  'final_choice',
  'reason_against',
  'claimed_outcome',
] as const satisfies readonly JudgedKind[];

export type QuestionKind = (typeof QUESTION_KINDS)[number];

export function isQuestionKind(kind: JudgedKind): kind is QuestionKind {
  return QUESTION_KINDS.some((one) => one === kind);
}

/**
 * Every question a model answers in judging's job: the kinds above, each
 * stored as its own data point, and the done judgement, whose answer fills
 * the `job_done` judge signal's slot on the `signal` row and so decides the
 * run's `outcome`. It has no data point kind of its own.
 */
export type AskedKind = QuestionKind | 'job_done';

/**
 * The kinds the done judgement's answer is stored as: when it fails, their
 * coverage fails with it, so a run never reads "cannot tell" for a failure
 * of ours.
 */
export const JOB_DONE_KINDS = [
  'signal',
  'outcome',
] as const satisfies readonly JudgedKind[];

const BASELINES: Readonly<
  Record<AskedKind, Pick<ResolvedJudgingQuestion, 'model' | 'version'>>
> = {
  final_choice: { model: finalChoice.MODEL, version: finalChoice.VERSION },
  reason_against: {
    model: reasonAgainst.MODEL,
    version: reasonAgainst.VERSION,
  },
  claimed_outcome: {
    model: claimedOutcome.MODEL,
    version: claimedOutcome.VERSION,
  },
  job_done: { model: jobDone.MODEL, version: jobDone.VERSION },
};

/**
 * A model-answered question's model, prompt version and wording, as this
 * process asks it: its prompt file's, or the deployment's override
 * (`ports/prompt-overrides.ts`). Every reader of a question's model or
 * version goes through here, so rendering, routing, stored results,
 * coverage, analytics and backfills agree on one tuple.
 */
export function askedQuestion(kind: AskedKind): ResolvedJudgingQuestion {
  return judgingQuestion(kind, BASELINES[kind]);
}

/** The versions decided by code, which no deployment overrides. */
const CODE_VERSIONS = {
  // 3: decided by code from what the product answered;
  //    a model answered it until 2026-11-11.
  // 4: a page address the agent made up, answered 404 or 410, is not a
  //    problem (`madeUpAddress`), with why in its evidence.
  // 5: includes the host in a failed request’s place.
  // 6: aligns failure_kind with product_error deterministic fault classes.
  // 7: excludes background telemetry/GET subresource noise and drops HTML
  //    documents from responseText.
  failure_kind: 7,
  // 2: names match ignoring case, and a www. domain owns its bare site.
  // 3: punctuation beside a name no longer hides it ("Postmark/Mailer").
  // 4: names come from the vault snapshot; an ambiguous alias counts only
  //    with a second identifier of its product in the run.
  // 5: a page under the company's domain is every workspace product's second
  //    identifier, as the vault often lists no host fact.
  mentioned: 6,
  // 5: the company's domain, as for mentioned.
  // 6: Codex's search and page results read from its session file.
  discovered: 7,
  // 2: Codex's searches have their results (its session file), so they
  //    no longer read unavailable.
  discovery_available: 2,
  searches_before_answer: 1,
  pages_before_answer: 1,
  surface_used: 2,
  // 2: counts browser page loads and web fetches to workspace hosts, and
  //    never drops a verified visit on final-answer seq ordering.
  company_host_visited: 2,
  used_product: 1,
  visited_docs: 1,
  // 2: deterministic fault classification for guessed paths, auth gates,
  //    MCP tool errors, and missing-id 400s.
  // 3: drops HTML documents from replySummary.
  product_error: 3,
  step_attempted: 1,
  step_succeeded: 1,
  step_reached: 1,
  // 2: a consent reply can be attributed to the preceding browser action.
  needed_person: 2,
  // 3: excludes background telemetry and GET subresource noise via classifiedFailure.
  first_error: 3,
  stuck: 3,
  // 2: the length of the product-step list:
  //    the browser's non-page-load requests left out, registry downloads of
  //    the workspace's packages and provider-side page reads added.
  product_touching_steps: 2,
  product_step: 1,
  // 3: excludes background telemetry and GET subresource noise via classifiedFailure.
  steps_after_dead_end: 3,
  repeated_steps: 1,
  served_edit: 1,
} as const satisfies Readonly<
  Record<
    Exclude<
      JudgedKind,
      | 'final_choice'
      | 'reason_against'
      | 'claimed_outcome'
      | 'signal'
      | 'outcome'
    >,
    number
  >
>;

/**
 * Each kind's current version. The model-answered ones are read through
 * `askedQuestion` when first asked for, never at import, so a deployment's
 * override installed at startup is what every reader sees.
 */
export const KIND_VERSIONS: Readonly<Record<JudgedKind, number>> =
  Object.freeze(
    Object.defineProperties(
      { ...CODE_VERSIONS } as Record<JudgedKind, number>,
      {
        final_choice: {
          enumerable: true,
          get: () => askedQuestion('final_choice').version,
        },
        reason_against: {
          enumerable: true,
          get: () => askedQuestion('reason_against').version,
        },
        // The claimed outcome is asked only when the outcome is not done, and
        // the outcome reads the done judgement: it moves with both.
        claimed_outcome: {
          enumerable: true,
          get: () =>
            askedQuestion('claimed_outcome').version +
            askedQuestion('job_done').version -
            1,
        },
        // 1 + the done judgement's version less one: a judge signal's verdict
        // and the outcome it decides are its answer.
        signal: {
          enumerable: true,
          get: () => askedQuestion('job_done').version,
        },
        outcome: {
          enumerable: true,
          get: () => askedQuestion('job_done').version,
        },
      },
    ),
  );

/**
 * Whether a kind's current coverage row stands behind its answers: judged,
 * with the question as it is asked today. A failed rejudge keeps the earlier
 * answers current and an older version's answers are left in place until the
 * backfill reaches the run, so a stored answer alone proves neither.
 */
export function judgedNow(row: {
  readonly kind: JudgedKind;
  readonly outcome: 'judged' | 'failed';
  readonly version: number;
}): boolean {
  return row.outcome === 'judged' && row.version === KIND_VERSIONS[row.kind];
}

/**
 * What a run is judged for. Every run judging reaches gets Preference and its
 * step counts, a gate run included. A run with a workflow version gets
 * Experience too. A standalone run with scenario judge instructions gets
 * `outcome` evaluated directly by the unified done judge. The pipeline skips
 * choice questions for gates and named workflow runs. Coverage records whether
 * each applicable kind was evaluated, including when there was nothing to find.
 * A test run is also judged for the exchanges its proxy rules matched.
 */
export function kindsFor(run: {
  readonly workflowVersionId: string | null;
  readonly testId: string | null;
  readonly hasJudgeInstructions?: boolean;
}): RunResultsKind[] {
  return [
    ...PREFERENCE_KINDS,
    ...STEP_KINDS,
    ...(run.testId === null ? [] : TEST_KINDS),
    ...(run.workflowVersionId === null
      ? run.hasJudgeInstructions === true
        ? (['outcome'] as const)
        : []
      : EXPERIENCE_KINDS),
  ];
}

/** Includes facts stored for downstream consumers outside the Results view. */
export function pipelineKindsFor(
  run: Parameters<typeof kindsFor>[0],
): JudgedKind[] {
  return [
    ...kindsFor(run),
    ...RECORD_FACT_KINDS,
    ...(run.workflowVersionId === null ? [] : WORKFLOW_FACT_KINDS),
  ];
}

const everyRunKinds = pipelineKindsFor({
  workflowVersionId: null,
  testId: null,
});

/**
 * `pipelineKindsFor` in parts a SQL read can add up per run: what every run
 * is judged for, plus the kinds gated on test, workflow, or standalone judge
 * instructions.
 */
export const PIPELINE_KIND_PARTS = {
  everyRun: everyRunKinds,
  testRun: pipelineKindsFor({ workflowVersionId: null, testId: 'test' }).filter(
    (kind) => !everyRunKinds.includes(kind),
  ),
  workflowRun: pipelineKindsFor({
    workflowVersionId: 'workflow-version',
    testId: null,
  }).filter((kind) => !everyRunKinds.includes(kind)),
  standaloneJudge: pipelineKindsFor({
    workflowVersionId: null,
    testId: null,
    hasJudgeInstructions: true,
  }).filter((kind) => !everyRunKinds.includes(kind)),
} as const;
