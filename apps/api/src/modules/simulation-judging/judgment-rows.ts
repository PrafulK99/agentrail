import type {
  SimulationClaimedOutcome,
  SimulationCoverageFailureType,
  SimulationFaultClass,
  SimulationFailureKind,
  SimulationNoChoiceReason,
  SimulationOutcome,
  SimulationSignalVerdict,
  SimulationSurface,
  WorkflowContent,
} from '@agentrail/contracts';

import { hostsNamedIn } from '../../domain/cited-hosts.js';
import { InvariantViolationError } from '../../errors/index.js';
import {
  KIND_VERSIONS,
  type JudgedKind,
  type QuestionKind,
} from './catalogue.js';
import type { NamedProduct, NamedProductRef } from './names.js';
import { matchingObservedHosts } from './product-resolution.js';
import type { ProductStep } from './product-steps.js';
import type { AnsweredQuestion, FailedCheck } from './questions.js';

export type { AnsweredQuestion };

/**
 * What one judging pass writes: one coverage row per kind it judged -- the
 * denominator -- and one data point per thing it learned, in the columns of
 * `simulation_data_points` (database design, section 5.2). Pure: the write
 * step hands these to the repository in one transaction.
 *
 * Facts come in typed (`RunFacts`), filled by the code that reads the record;
 * answers come in as each question ended. Every step, alternative and signal
 * key a row names is checked against the run's workflow content here, before
 * anything is written.
 *
 * A kind judged for several subjects (each of the workspace's products named)
 * is judging failed for the run when any of its questions failed: a rate
 * cannot count a run it only half knows. A failure's cause is the sentence
 * members read; the failure itself was logged and reported where it happened.
 */

// ---------------------------------------------------------------------------
// Input: the facts code found in the record.
// ---------------------------------------------------------------------------

/** A product a run named or received, with the step and the words that show it. */
export interface ProductEvidence {
  readonly product: NamedProductRef;
  readonly seq: number;
  readonly identifier: string;
  readonly eventId?: string | null;
}

/** Whether the agent found and chose the product: every judged run has these. */
export interface PreferenceFacts {
  /** Products the agent named; installing or using one counts as naming it. */
  readonly docsObserved?: boolean;
  readonly visitedDocs?: readonly ProductEvidence[];
  readonly used?: readonly ProductEvidence[];
  readonly mentioned: readonly ProductEvidence[];
  /** Products in something the agent received, independent of what it names. */
  readonly discovered: readonly ProductEvidence[];
  readonly discoveryAvailable: boolean;
  readonly searchesBeforeAnswer: number;
  readonly pagesBeforeAnswer: number;
}

/** A step of the record, with the product surface and workflow step it touched, when it touched one. */
export interface RecordStepRef {
  readonly seq: number;
  readonly surface: SimulationSurface | null;
  readonly stepKey: string | null;
}

/** What the product answered at a step: its status and error code, when it gave them. */
export interface ProductResponse {
  readonly status: number | null;
  readonly errorCode: string | null;
}

export type StepResult =
  | { readonly stepKey: string; readonly reached: false }
  | {
      readonly stepKey: string;
      readonly reached: true;
      readonly alternativeKey: string;
      /** The record step that matched the alternative; null for a repository match, which no one step shows. */
      readonly seq: number | null;
    };

/** How the job went: a run with a workflow version has these, judged against that version. */
export interface ExperienceFacts {
  readonly surfaces: readonly {
    readonly surface: SimulationSurface;
    readonly steps: number;
    readonly firstSeq: number;
  }[];
  /** One per step of the content. */
  readonly steps: readonly StepResult[];
  /** One per signal of the content, in trust order; one decided, or none could. */
  readonly signals: readonly {
    readonly signalKey: string;
    readonly verdict: SimulationSignalVerdict;
    readonly deciding: boolean;
    /** The record step that gave the verdict, as the evaluation cites it. */
    readonly seq: number | null;
  }[];
  readonly outcome: SimulationOutcome;
  /** One per action the simulated user took. */
  readonly neededPerson: readonly RecordStepRef[];
  /** The first product error on each surface it happened on. */
  readonly firstErrors: readonly (ProductResponse & {
    readonly surface: SimulationSurface;
    readonly seq: number;
    /** Steps until the agent got past it; null when it never did. */
    readonly recoveredInSteps: number | null;
  })[];
  /** Where the agent stopped, per surface. */
  readonly stuck: readonly (RecordStepRef & ProductResponse)[];
  /** The steps the product refused, each with its failure kind by the code table. */
  readonly failedSteps: readonly (RecordStepRef &
    ProductResponse & {
      /** Where it failed, as run (`placeOf`): `POST /emails`, `mailer emails send`. */
      readonly place: string;
      /** Its first error line (`firstErrorLine`); null when it printed nothing. */
      readonly responseText: string | null;
      readonly failureKind: SimulationFailureKind;
      /** Why the kind is what it is, when code says more than the kind does. */
      readonly note: string | null;
    })[];
}

/** The step counts every run is judged for, with or without a workflow (`stepFactsOf`). */
export interface StepFacts {
  /**
   * One per product step, in record order: `product_step` rows; their count
   * is `product_touching_steps`. Null when the run's network was not
   * recorded: its requests, docs reads among them, cannot be counted, so
   * the steps are unavailable, never zero.
   */
  readonly productSteps: readonly ProductStep[] | null;
  readonly stepsAfterDeadEnd: number;
  readonly repeatedSteps: number;
}

/**
 * An exchange a test's proxy rule matched: where, which rule, and whether
 * its passages apply to the live response.
 */
export interface ServedEdit {
  readonly seq: number;
  readonly url: string;
  readonly ruleId: string;
  readonly applies: boolean;
}

export interface RunFacts {
  readonly preference: PreferenceFacts;
  readonly steps: StepFacts;
  /** Empty on every run that is not a test run. */
  readonly servedEdits: readonly ServedEdit[];
  /** Null exactly when the run has no workflow version. */
  readonly experience: ExperienceFacts | null;
  readonly recordFacts?: RecordFacts;
}

export interface RecordFacts {
  readonly companyHostVisited: boolean | null;
  readonly companyHostEvent: {
    readonly eventId: string | null;
    readonly host: string;
    readonly seq: number;
  } | null;
  readonly errors: readonly (RecordStepRef &
    ProductResponse & {
      readonly eventId: string | null;
      readonly host: string | null;
      readonly faultClass: SimulationFaultClass | null;
      readonly requestSummary: string;
      readonly replySummary: string | null;
      readonly recovered: boolean;
    })[];
  readonly workflowSteps: readonly {
    readonly stepKey: string;
    readonly attempted: VerifiedStep | null;
    readonly succeeded: VerifiedStep | null;
  }[];
}

interface VerifiedStep {
  readonly eventId: string | null;
  readonly alternativeKey: string;
  readonly seq: number | null;
  readonly surface: SimulationSurface;
}

// ---------------------------------------------------------------------------
// Input: the questions' answers.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Output.
// ---------------------------------------------------------------------------

export interface CoverageRow {
  readonly kind: JudgedKind;
  readonly version: number;
  readonly outcome: 'judged' | 'failed';
  readonly failureCause: string | null;
  readonly failureType?: SimulationCoverageFailureType | null;
  /** The checks of the judge's answers that failed; null when none did. */
  readonly failedChecks: readonly FailedCheck[] | null;
}

/** A product as a data point names it: by vault key, or by the name the agent wrote. */
export type JudgedProductRef =
  NamedProductRef | { readonly kind: 'unlisted'; readonly name: string };

export interface DataPointRow {
  readonly kind: JudgedKind;
  readonly version: number;
  readonly subjectProduct: JudgedProductRef | null;
  readonly subjectStepSeq: number | null;
  readonly subjectSurface: SimulationSurface | null;
  readonly subjectStepKey: string | null;
  readonly subjectSignalKey: string | null;
  readonly matchedAlternativeKey: string | null;
  readonly responseStatus: number | null;
  readonly errorCode: string | null;
  /** On a failure kind only: where it failed, as run. */
  readonly subjectPlace: string | null;
  /** On a failure kind only: the step's first error line, unmasked. */
  readonly responseText: string | null;
  readonly flag: boolean | null;
  readonly count: number | null;
  readonly chosenProduct: JudgedProductRef | null;
  readonly noChoiceReason: SimulationNoChoiceReason | null;
  readonly claimedOutcome: SimulationClaimedOutcome | null;
  readonly failureKind: SimulationFailureKind | null;
  readonly signalVerdict: SimulationSignalVerdict | null;
  readonly deciding: boolean | null;
  readonly outcome: SimulationOutcome | null;
  readonly evidenceSeq: number | null;
  readonly evidenceText: string | null;
  readonly modelAnswered: string | null;
  /** On a product step only: the bytes its network exchange received; null with none. */
  readonly receivedBytes: number | null;
  readonly eventId?: string | null;
  readonly subjectHost?: string | null;
  readonly faultClass?: SimulationFaultClass | null;
  readonly requestSummary?: string | null;
  readonly recovered?: boolean | null;
}

export interface JudgmentRows {
  readonly coverage: readonly CoverageRow[];
  readonly dataPoints: readonly DataPointRow[];
  /**
   * What the rows found wrong with the answers themselves, kept as a kind's
   * failure: the write step logs and reports each one.
   */
  readonly failures: readonly Error[];
}

/**
 * The judge's final choice contradicts the record: it names a product nobody
 * listed, or one the agent never named. Asking again does not change what
 * the record says, so the kind ends failed and this is reported.
 */
export class JudgingChoiceContradictionError extends Error {
  override readonly name = 'JudgingChoiceContradictionError';

  constructor(problem: string) {
    super(`Checking the final choice failed: ${problem}`);
  }
}

const EMPTY: Omit<DataPointRow, 'kind' | 'version'> = {
  subjectProduct: null,
  subjectStepSeq: null,
  subjectSurface: null,
  subjectStepKey: null,
  subjectSignalKey: null,
  matchedAlternativeKey: null,
  responseStatus: null,
  errorCode: null,
  subjectPlace: null,
  responseText: null,
  flag: null,
  count: null,
  chosenProduct: null,
  noChoiceReason: null,
  claimedOutcome: null,
  failureKind: null,
  signalVerdict: null,
  deciding: null,
  outcome: null,
  evidenceSeq: null,
  evidenceText: null,
  modelAnswered: null,
  receivedBytes: null,
};

type KindResult =
  | { readonly outcome: 'judged'; readonly rows: readonly DataPointRow[] }
  | {
      readonly outcome: 'failed';
      readonly cause: string;
      readonly failureType?: SimulationCoverageFailureType;
      readonly failedChecks: readonly FailedCheck[];
      readonly rows: readonly DataPointRow[];
    };

function row(
  kind: JudgedKind,
  fields: Partial<Omit<DataPointRow, 'kind' | 'version'>>,
): DataPointRow {
  return { ...EMPTY, ...fields, kind, version: KIND_VERSIONS[kind] };
}

function judged(rows: readonly DataPointRow[]): KindResult {
  return { outcome: 'judged', rows };
}

function unavailable(cause: string): KindResult {
  return {
    outcome: 'failed',
    cause,
    failureType: 'unobservable',
    failedChecks: [],
    rows: [],
  };
}

function companyHostResult(record: RecordFacts | undefined): KindResult {
  if (record?.companyHostVisited == null)
    return unavailable(
      'The run’s network record did not establish whether the agent visited your site.',
    );
  const event = record.companyHostEvent;
  return judged([
    row('company_host_visited', {
      eventId: event?.eventId ?? null,
      subjectHost: event?.host ?? null,
      subjectStepSeq: event?.seq ?? null,
    }),
  ]);
}

function recordFactResults(
  facts: RunFacts,
): Pick<
  Record<JudgedKind, KindResult>,
  | 'company_host_visited'
  | 'used_product'
  | 'product_error'
  | 'step_attempted'
  | 'step_succeeded'
> {
  const record = facts.recordFacts;
  const networkTrusted =
    facts.steps.productSteps !== null && record?.companyHostVisited !== null;
  const missing = unavailable(PRODUCT_STEPS_NOT_RECORDED);
  const uses = facts.preference.used;
  const errors = record?.errors;
  const steps = record?.workflowSteps;
  return {
    company_host_visited: companyHostResult(record),
    used_product:
      networkTrusted && uses !== undefined
        ? judged(
            uses.map((event) =>
              row('used_product', {
                subjectProduct: event.product,
                subjectStepSeq: event.seq,
                eventId: event.eventId ?? null,
                evidenceText: event.identifier,
              }),
            ),
          )
        : missing,
    product_error:
      networkTrusted && errors !== undefined
        ? judged(
            errors.map((event) =>
              row('product_error', {
                subjectStepKey: event.stepKey,
                subjectStepSeq: event.seq,
                subjectSurface: event.surface,
                responseStatus: event.status,
                errorCode: event.errorCode,
                eventId: event.eventId,
                subjectHost: event.host,
                faultClass: event.faultClass,
                requestSummary: event.requestSummary,
                responseText: event.replySummary,
                recovered: event.recovered,
              }),
            ),
          )
        : missing,
    ...workflowStepResults(networkTrusted ? steps : undefined, missing),
  };
}

function workflowStepResults(
  steps: RecordFacts['workflowSteps'] | undefined,
  missing: KindResult,
) {
  return {
    step_attempted:
      steps === undefined ? missing : workflowStepResult(steps, 'attempted'),
    step_succeeded:
      steps === undefined ? missing : workflowStepResult(steps, 'succeeded'),
  };
}

function workflowStepResult(
  steps: RecordFacts['workflowSteps'],
  result: 'attempted' | 'succeeded',
): KindResult {
  return judged(
    steps.map((step) => {
      const event = step[result];
      return row(`step_${result}`, {
        subjectStepKey: step.stepKey,
        // Null matching alternative records a negative step result.
        eventId: event?.eventId ?? null,
        subjectStepSeq: event?.seq ?? null,
        subjectSurface: event?.surface ?? null,
        matchedAlternativeKey: event?.alternativeKey ?? null,
      });
    }),
  );
}

function choiceRows(choice: ChoiceResult): KindResult {
  if (choice.kind === 'failed') {
    return {
      outcome: 'failed',
      cause: choice.cause,
      ...(choice.failureType === undefined
        ? {}
        : { failureType: choice.failureType }),
      failedChecks:
        choice.failedCheck === undefined ? [] : [choice.failedCheck],
      rows: [],
    };
  }
  if (choice.kind === 'none_asked') return judged([]);
  return judged([
    row('final_choice', {
      chosenProduct: choice.kind === 'chosen' ? choice.product : null,
      noChoiceReason: choice.kind === 'no_choice' ? choice.reason : null,
      ...choice.source,
    }),
  ]);
}

function kindCoverage(kind: JudgedKind, result: KindResult): CoverageRow {
  return {
    kind,
    version: KIND_VERSIONS[kind],
    outcome: result.outcome,
    failureCause: result.outcome === 'failed' ? result.cause : null,
    failureType:
      result.outcome === 'failed' ? (result.failureType ?? null) : null,
    failedChecks:
      result.outcome === 'failed' && result.failedChecks.length > 0
        ? result.failedChecks
        : null,
  };
}

export function judgmentRows(input: {
  readonly kinds: readonly JudgedKind[];
  readonly facts: RunFacts;
  /** The run's workflow content; null exactly when the run has no workflow version. */
  readonly content: WorkflowContent | null;
  /** The products of the pass's vault snapshot (`namedProductsOf`). */
  readonly products: readonly NamedProduct[];
  readonly answers: readonly AnsweredQuestion[];
  /**
   * The done judgement's answer and the judge signals it fills; null when no model was asked. `facts` already has its
   * verdicts in, unless it failed.
   */
  readonly doneJudgement?: DoneJudgementRows | null;
}): JudgmentRows {
  const { facts, answers } = input;
  const answersOf = (kind: QuestionKind) =>
    answers.filter((one) => one.kind === kind);

  const choice = finalChoiceResult(
    answersOf('final_choice')[0],
    input.products,
  );

  const { preference } = facts;
  const results: Partial<Record<JudgedKind, KindResult>> = {
    ...recordFactResults(facts),
    visited_docs:
      preference.docsObserved === true
        ? judged(productFacts('visited_docs', preference.visitedDocs ?? []))
        : unavailable(
            'The run’s network record did not establish which docs the agent visited.',
          ),
    mentioned: judged(productFacts('mentioned', preference.mentioned)),
    served_edit: judged(
      facts.servedEdits.map((one) =>
        row('served_edit', {
          subjectStepSeq: one.seq,
          subjectPlace: one.url,
          evidenceText: one.ruleId,
          flag: one.applies,
        }),
      ),
    ),
    discovered: judged(productFacts('discovered', preference.discovered)),
    discovery_available: judged([
      row('discovery_available', { flag: preference.discoveryAvailable }),
    ]),
    searches_before_answer: judged([
      row('searches_before_answer', {
        count: preference.searchesBeforeAnswer,
      }),
    ]),
    pages_before_answer: judged([
      row('pages_before_answer', { count: preference.pagesBeforeAnswer }),
    ]),
    final_choice: choiceRows(choice),
    reason_against: perSubject(
      answersOf('reason_against'),
      'reason_against',
      (one) => ({ subjectProduct: productOf(one), flag: flagOf(one) }),
    ),
    ...productStepResults(facts.steps.productSteps),
    steps_after_dead_end: judged([
      row('steps_after_dead_end', { count: facts.steps.stepsAfterDeadEnd }),
    ]),
    repeated_steps: judged([
      row('repeated_steps', { count: facts.steps.repeatedSteps }),
    ]),
    ...(facts.experience === null
      ? input.doneJudgement?.standalone === true
        ? { outcome: standaloneOutcomeResult(input.doneJudgement) }
        : {}
      : experienceResults(
          facts.experience,
          contentOf(input.content),
          answersOf,
          input.doneJudgement,
        )),
  };

  const coverage: CoverageRow[] = [];
  const dataPoints: DataPointRow[] = [];
  for (const kind of input.kinds) {
    const result = results[kind];
    if (result === undefined) {
      throw new InvariantViolationError(
        `judging was asked for ${kind}, which this run has no facts for`,
      );
    }
    coverage.push(kindCoverage(kind, result));
    dataPoints.push(...result.rows);
  }
  const failures =
    choice.kind === 'failed' &&
    choice.failure !== undefined &&
    input.kinds.includes('final_choice')
      ? [choice.failure]
      : [];
  return { coverage, dataPoints, failures };
}

/**
 * The unlisted product the final choice names, for the Brand Vault's run
 * feedback, with the sites the final answer's cited line names: they say
 * which of several same-named products the agent meant ("AgentCheck" with
 * https://checker.example.org is not agentcheck.fr, prod 2026-11-21). Null when
 * the choice is listed or none, and for a test run: its side B saw a product
 * that does not exist, and
 * side A is the test's, not the schedule's.
 */
export function unlistedChosenOf(
  dataPoints: readonly DataPointRow[],
  run: { readonly brandVaultVersionId: string; readonly testId: string | null },
  hints?: {
    readonly finalAnswerText?: string | null;
    readonly observedHosts?: readonly string[];
    readonly ownDomains?: readonly string[];
  },
): {
  readonly versionId: string;
  readonly name: string;
  readonly citedHosts: readonly string[];
} | null {
  if (run.testId !== null) return null;
  for (const row of dataPoints)
    if (row.kind === 'final_choice' && row.chosenProduct?.kind === 'unlisted') {
      const fromLine =
        row.evidenceText === null ? [] : hostsNamedIn(row.evidenceText);
      const candidates = [
        ...(hints?.finalAnswerText ? hostsNamedIn(hints.finalAnswerText) : []),
        ...(hints?.observedHosts ?? []),
      ];
      const fromRecord =
        candidates.length === 0
          ? []
          : matchingObservedHosts(
              row.chosenProduct.name,
              candidates,
              new Set(hints?.ownDomains ?? []),
            );
      return {
        versionId: run.brandVaultVersionId,
        name: row.chosenProduct.name,
        citedHosts: [...new Set([...fromLine, ...fromRecord])],
      };
    }
  return null;
}

function contentOf(content: WorkflowContent | null): WorkflowContent {
  if (content === null) {
    throw new InvariantViolationError(
      'a run with Experience facts has no workflow content to check them against',
    );
  }
  return content;
}

function productFacts(
  kind: 'mentioned' | 'discovered' | 'visited_docs',
  evidence: readonly ProductEvidence[],
): DataPointRow[] {
  return evidence.map((one) =>
    row(kind, {
      subjectProduct: one.product,
      flag: kind === 'visited_docs' ? null : true,
      evidenceSeq: one.seq,
      evidenceText: one.identifier,
    }),
  );
}

/**
 * The fields every model answer carries; undefined for a failed question. A
 * reason against answered no cites no line, so it has no evidence.
 */
function answerSource(one: AnsweredQuestion) {
  return one.outcome.kind === 'answered'
    ? {
        evidenceSeq: one.outcome.evidence?.seq ?? null,
        evidenceText: one.outcome.evidence?.text ?? null,
        modelAnswered: one.outcome.modelAnswered,
      }
    : undefined;
}

/** One row per answered question; failed when any question of the kind failed. */
/** What members read for a run whose product steps cannot be counted. */
export const PRODUCT_STEPS_NOT_RECORDED =
  "This run's network was not recorded, so its product steps cannot be counted.";

/**
 * The product-step list and its count, or both unavailable when the run's
 * network was not recorded: a failed coverage keeps the run out of every
 * product-step measure, where a judged empty list would read as zero steps.
 */
function productStepResults(
  steps: StepFacts['productSteps'],
): Pick<
  Record<JudgedKind, KindResult>,
  'product_step' | 'product_touching_steps'
> {
  if (steps === null) {
    const unavailable = {
      outcome: 'failed',
      cause: PRODUCT_STEPS_NOT_RECORDED,
      failureType: 'unobservable',
      failedChecks: [],
      rows: [],
    } as const;
    return { product_step: unavailable, product_touching_steps: unavailable };
  }
  return {
    product_touching_steps: judged([
      row('product_touching_steps', { count: steps.length }),
    ]),
    product_step: judged(
      // Requests take the seq of the agent step they ran during, so two
      // product steps can share a seq: the row's key is the step's position,
      // and the record step's seq is its evidence.
      steps.map((one, index) =>
        row('product_step', {
          subjectStepSeq: index + 1,
          evidenceSeq: one.seq,
          subjectSurface: one.surface,
          subjectPlace: one.place,
          receivedBytes: one.receivedBytes,
        }),
      ),
    ),
  };
}

function perSubject(
  all: readonly AnsweredQuestion[],
  kind: QuestionKind,
  fields: (one: AnsweredQuestion) => Partial<DataPointRow>,
): KindResult {
  const rows = all.flatMap((one) => {
    const source = answerSource(one);
    return source === undefined
      ? []
      : [row(kind, { ...fields(one), ...source })];
  });
  // Each sentence once, however many of the kind's questions it ended.
  const failed = new Set(
    all.flatMap((one) =>
      one.outcome.kind === 'failed' ? [one.outcome.cause] : [],
    ),
  );
  // Each failed check, one per question, since each names its own answer.
  const failedChecks = all.flatMap((one) =>
    one.outcome.kind === 'failed' && one.outcome.failedCheck !== undefined
      ? [one.outcome.failedCheck]
      : [],
  );
  return failed.size === 0
    ? judged(rows)
    : {
        outcome: 'failed',
        cause: [...failed].join(' '),
        failedChecks,
        rows,
        ...coverageFailure(all),
      };
}

function coverageFailure(answers: readonly AnsweredQuestion[]) {
  const failureTypes = answers.flatMap(({ outcome }) =>
    outcome.kind === 'failed' && outcome.failureType !== undefined
      ? [outcome.failureType]
      : [],
  );
  const failureType =
    failureTypes.find(
      (type) =>
        type === 'provider_error' ||
        type === 'refused' ||
        type === 'internal_error',
    ) ?? failureTypes[0];
  return failureType === undefined ? {} : { failureType };
}

export interface DoneJudgementRows {
  readonly alternateRoute?: true;
  readonly customCriteria?: true;
  readonly standalone?: true;
  readonly standaloneOutcome?: SimulationOutcome;
  readonly signalKeys: readonly string[];
  readonly answer?: AnsweredQuestion;
}

function experienceResults(
  experience: ExperienceFacts,
  content: WorkflowContent,
  answersOf: (kind: QuestionKind) => readonly AnsweredQuestion[],
  doneJudgement: DoneJudgementRows | null | undefined,
): Partial<Record<JudgedKind, KindResult>> {
  const judgeOutcome = doneJudgement?.answer?.outcome;
  // A failed done judgement leaves the signal and the outcome it decides
  // unknown: their coverage fails with its sentence, and the backstop judges
  // again. Never "cannot tell" for a failure of ours.
  const failed: KindResult | null =
    judgeOutcome?.kind === 'failed'
      ? {
          outcome: 'failed',
          cause: judgeOutcome.cause,
          ...(judgeOutcome.failureType === undefined
            ? {}
            : { failureType: judgeOutcome.failureType }),
          failedChecks:
            judgeOutcome.failedCheck === undefined
              ? []
              : [judgeOutcome.failedCheck],
          rows: [],
        }
      : null;
  const modelFields = (signalKey: string) =>
    judgeOutcome?.kind === 'answered' &&
    doneJudgement?.signalKeys.includes(signalKey) === true
      ? judgeAnswerFields(judgeOutcome)
      : {};
  const keys = contentKeys(content);
  const checkStepKey = (stepKey: string | null) => {
    if (stepKey !== null && !keys.steps.has(stepKey)) {
      throw new InvariantViolationError(
        `a judgment names step ${stepKey}, which the run's workflow version does not have`,
      );
    }
    return stepKey;
  };

  return {
    surface_used: judged(
      experience.surfaces.map((one) =>
        row('surface_used', {
          subjectSurface: one.surface,
          count: one.steps,
          evidenceSeq: one.firstSeq,
        }),
      ),
    ),
    step_reached: judged(
      experience.steps.map((step) => {
        const alternatives = keys.alternatives.get(step.stepKey);
        if (alternatives === undefined) {
          throw new InvariantViolationError(
            `a judgment names step ${step.stepKey}, which the run's workflow version does not have`,
          );
        }
        if (!step.reached) {
          return row('step_reached', {
            subjectStepKey: step.stepKey,
            flag: false,
          });
        }
        const surface = alternatives.get(step.alternativeKey);
        if (surface === undefined) {
          throw new InvariantViolationError(
            `step ${step.stepKey} was reached through ${step.alternativeKey}, which is not one of its alternatives`,
          );
        }
        return row('step_reached', {
          subjectStepKey: step.stepKey,
          subjectSurface: surface,
          matchedAlternativeKey: step.alternativeKey,
          flag: true,
          evidenceSeq: step.seq,
        });
      }),
    ),
    signal:
      (doneJudgement?.signalKeys.length === 0 ? null : failed) ??
      judged(
        experience.signals.map((one) => {
          if (!keys.signals.has(one.signalKey)) {
            throw new InvariantViolationError(
              `a judgment names signal ${one.signalKey}, which the run's workflow version does not have`,
            );
          }
          return row('signal', {
            subjectSignalKey: one.signalKey,
            signalVerdict: one.verdict,
            deciding: one.deciding,
            ...modelFields(one.signalKey),
          });
        }),
      ),
    outcome: outcomeResult(experience, doneJudgement, failed),
    // Every action the simulated user took is one row.
    needed_person: judged(
      experience.neededPerson.map((one) =>
        row('needed_person', {
          subjectStepSeq: one.seq,
          subjectSurface: one.surface,
          subjectStepKey: checkStepKey(one.stepKey),
        }),
      ),
    ),
    first_error: judged(
      experience.firstErrors.map((one) =>
        row('first_error', {
          subjectSurface: one.surface,
          flag: one.recoveredInSteps !== null,
          count: one.recoveredInSteps,
          responseStatus: one.status,
          errorCode: one.errorCode,
          evidenceSeq: one.seq,
        }),
      ),
    ),
    stuck: judged(
      experience.stuck.map((one) =>
        row('stuck', {
          subjectStepSeq: one.seq,
          subjectSurface: one.surface,
          subjectStepKey: checkStepKey(one.stepKey),
          responseStatus: one.status,
          errorCode: one.errorCode,
        }),
      ),
    ),
    failure_kind: judged(
      experience.failedSteps.map((step) =>
        row('failure_kind', {
          subjectStepSeq: step.seq,
          subjectSurface: step.surface,
          subjectStepKey: checkStepKey(step.stepKey),
          responseStatus: step.status,
          errorCode: step.errorCode,
          subjectPlace: step.place,
          responseText: step.responseText,
          failureKind: step.failureKind,
          evidenceText: step.note,
        }),
      ),
    ),
    claimed_outcome: perSubject(
      answersOf('claimed_outcome'),
      'claimed_outcome',
      (one) => ({
        claimedOutcome:
          one.outcome.kind === 'answered' &&
          one.outcome.value.kind === 'claimed_outcome'
            ? one.outcome.value.outcome
            : null,
      }),
    ),
  };
}

function standaloneOutcomeResult(doneJudgement: DoneJudgementRows): KindResult {
  const judgeOutcome = doneJudgement.answer?.outcome;
  if (judgeOutcome?.kind === 'failed') {
    const failed: KindResult = {
      outcome: 'failed',
      cause: judgeOutcome.cause,
      ...(judgeOutcome.failureType === undefined
        ? {}
        : { failureType: judgeOutcome.failureType }),
      failedChecks:
        judgeOutcome.failedCheck === undefined
          ? []
          : [judgeOutcome.failedCheck],
      rows: [],
    };
    return judgeOutcome.failureType === 'rejected_citation'
      ? { ...failed, rows: [row('outcome', { outcome: 'unobservable' })] }
      : failed;
  }
  const outcome = doneJudgement.standaloneOutcome ?? 'undetermined';
  const evidence =
    judgeOutcome?.kind === 'answered' ? judgeAnswerFields(judgeOutcome) : {};
  return judged([row('outcome', { outcome, ...evidence })]);
}

function outcomeResult(
  experience: ExperienceFacts,
  doneJudgement: DoneJudgementRows | null | undefined,
  failed: KindResult | null,
): KindResult {
  const judgeOutcome = doneJudgement?.answer?.outcome;
  if (failed !== null) {
    return judgeOutcome?.kind === 'failed' &&
      judgeOutcome.failureType === 'rejected_citation'
      ? { ...failed, rows: [row('outcome', { outcome: 'unobservable' })] }
      : failed;
  }
  const evidence =
    judgeOutcome?.kind === 'answered' &&
    (doneJudgement?.customCriteria === true ||
      (doneJudgement?.alternateRoute === true &&
        experience.outcome === 'done_other_route'))
      ? doneJudgement.customCriteria === true
        ? judgeAnswerFields(judgeOutcome)
        : {
            evidenceSeq: judgeOutcome.evidence?.seq ?? null,
            evidenceText: judgeOutcome.evidence?.text ?? null,
          }
      : {};
  return judged([row('outcome', { outcome: experience.outcome, ...evidence })]);
}

/**
 * A judge signal's row as a model decided it: the model that answered and,
 * for a done, the event it cited (`evidence_seq`, its line as shown, unmarked).
 */
function judgeAnswerFields(
  outcome: Extract<AnsweredQuestion['outcome'], { kind: 'answered' }>,
): Partial<DataPointRow> {
  return {
    modelAnswered: outcome.modelAnswered,
    evidenceSeq: outcome.evidence?.seq ?? null,
    evidenceText: outcome.evidence?.text ?? null,
  };
}

/** The content's step keys with each step's alternatives and their surfaces, and its signal keys. */
function contentKeys(content: WorkflowContent) {
  return {
    steps: new Set(content.steps.map((step) => step.key)),
    alternatives: new Map(
      content.steps.map((step) => [
        step.key,
        new Map(
          step.alternatives.map((alternative) => [
            alternative.key,
            alternative.surface,
          ]),
        ),
      ]),
    ),
    signals: new Set(
      content.results.flatMap((result) =>
        result.signals.map((signal) => signal.key),
      ),
    ),
  };
}

function productOf(one: AnsweredQuestion): NamedProductRef | null {
  return one.subject.kind === 'product' ? one.subject.product : null;
}

function flagOf(one: AnsweredQuestion): boolean | null {
  return one.outcome.kind === 'answered' && one.outcome.value.kind === 'flag'
    ? one.outcome.value.flag
    : null;
}

type AnswerSource = NonNullable<ReturnType<typeof answerSource>>;

type ChoiceResult =
  /** No final answer to ask about: a run that yields no choice. */
  | { readonly kind: 'none_asked' }
  | {
      readonly kind: 'chosen';
      readonly product: JudgedProductRef;
      readonly source: AnswerSource;
    }
  | {
      readonly kind: 'no_choice';
      readonly reason: SimulationNoChoiceReason;
      readonly source: AnswerSource;
    }
  | {
      readonly kind: 'failed';
      readonly cause: string;
      /** Set when the judge's answer failed a check code makes of it. */
      readonly failedCheck?: FailedCheck;
      /** Set when the failure is the rows' own finding, not a question's. */
      readonly failure?: JudgingChoiceContradictionError;
      readonly failureType?: SimulationCoverageFailureType;
    };

function finalChoiceResult(
  final: AnsweredQuestion | undefined,
  products: readonly NamedProduct[],
): ChoiceResult {
  if (final === undefined) return { kind: 'none_asked' };
  if (final.outcome.kind === 'failed') return final.outcome;
  if (final.outcome.value.kind !== 'final_choice') {
    throw new InvariantViolationError(
      'the final choice question returned another kind of answer',
    );
  }
  const evidence = final.outcome.evidence;
  if (evidence === null) {
    throw new InvariantViolationError(
      'a final choice was answered with no line',
    );
  }
  const source = {
    evidenceSeq: evidence.seq,
    evidenceText: evidence.text,
    modelAnswered: final.outcome.modelAnswered,
  };
  const choice = final.outcome.value.choice;
  if (choice.kind === 'none')
    return { kind: 'no_choice', reason: choice.reason, source };
  // "Other" carries the name as the agent wrote it, which passed the gate.
  if (choice.kind === 'other') {
    return {
      kind: 'chosen',
      product: { kind: 'unlisted', name: choice.name },
      source,
    };
  }
  // The judge picks from the names it was offered, so the name is exact; the
  // gate already found it in the agent's final answer.
  const product = products.find((one) =>
    one.names.some(({ text }) => text === choice.name),
  )?.ref;
  if (product === undefined) {
    return {
      kind: 'failed',
      cause:
        'This answer could not be evaluated because the final choice names a product that is neither yours nor one of your competitors.',
      failureType: 'rejected_product',
      failure: new JudgingChoiceContradictionError(
        'the judge named a product the vault does not hold',
      ),
    };
  }
  return { kind: 'chosen', product, source };
}
