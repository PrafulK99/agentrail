import { findPhaseBackfillPasses } from './backfill-repository.js';
import { classifyPhases, type PhaseResult } from './judged-phases.js';
import { BlobNotFoundError, type BlobStore } from '@agentrail/blob-storage';
import {
  readWorkflowContent,
  type WorkflowContent,
  type SimulationAskType,
  type SimulationCoverageFailureType,
  type SimulationRecordObservability,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type { ModelRouter } from '../../adapters/models/router.js';
import { ownedDomainsOf } from '../../domain/product-hosts.js';
import { InvariantViolationError } from '../../errors/index.js';
import { spendFor } from '../../ports/model-spend.js';
import type { FinalChoiceRecordContext } from '../../prompts/simulation-judging/final-choice.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { storedPartsSchema } from '../simulations/record-parts.js';
import {
  observedExternalHostsOf,
  recordContextOf,
} from './product-resolution.js';
import {
  CHOICE_KINDS,
  isQuestionKind,
  JOB_DONE_KINDS,
  KIND_VERSIONS,
  pipelineKindsFor,
  type JudgedKind,
} from './catalogue.js';
import {
  doneJudgementPlan,
  experienceAfterDone,
  experienceWith,
  judgedSignalsOf,
  standaloneDoneJudgementPlan,
  standaloneOutcomeOf,
  type DoneJudgementPlan,
} from './done-judgement.js';
import type { JudgingTrigger, RunJudged } from './judging-events.js';
import {
  currentPassConclusion,
  endPass,
  findAttemptRecord,
  findOpenPasses,
  findPassAttempt,
  findPassesOfRun,
  findRunToJudge,
  isWorkspaceLive,
  lockRunToJudge,
  findWorkflowContent,
  findWorkflowSurface,
  findWorkspaceName,
  insertCoverage,
  insertPass,
  insertLlmCall,
  markJudgingStarted,
  retireCurrentCoverage,
  publishPass,
  writePhaseResult,
  type RunScope,
  type WorkspaceScope,
} from './judging-repository.js';
import { askTypeOf, runValidityOf, skipReasonOf } from './validity.js';
import { summaryKindOf } from './conclusion.js';
import { reconcileJudgment } from './consistency.js';
import { writeJudgment } from './judging-write.js';
import {
  judgmentRows,
  unlistedChosenOf,
  type AnsweredQuestion,
  type DoneJudgementRows,
  type ExperienceFacts,
  type RunFacts,
} from './judgment-rows.js';
import {
  namedProductsOf,
  preferenceOf,
  type NamedProduct,
  type PreferenceRead,
} from './names.js';
import {
  askQuestion,
  claimedOutcomeQuestion,
  finalChoiceQuestion,
  JudgingConfigurationError,
  QUESTION_MODELS,
  reasonAgainstCandidates,
  routeOf,
  type KeptQuestionFailure,
  type PlannedQuestion,
  type QuestionOutcome,
} from './questions.js';
import { readRecordParts, RecordNotStoredError } from './record-loading.js';
import {
  recordFromParts,
  rowsWithWebResults,
  type RecordParts,
} from './record-steps.js';
import {
  experienceFactsOf,
  recordFactsOf,
  servedEditsOf,
  stepFactsOf,
} from './run-facts.js';
import { evaluateWorkflow } from './workflow-evaluation.js';

/**
 * One judging pass over one run, in the steps the judging job runs: start the pass, read the record and compute its facts, ask each
 * question, and write everything learned in one transaction. Nothing here
 * holds a transaction across a provider call: the questions are asked between
 * the transactions.
 */

export interface JudgingRequest extends RunScope {
  readonly trigger: JudgingTrigger;
  /** The kinds to judge; absent, every kind the run has. */
  readonly kinds?: readonly JudgedKind[] | undefined;
  /** A `vault` re-judge's vault version; absent, the version the run stamped. */
  readonly vaultVersionId?: string | undefined;
}

/**
 * `settledTestId`: the test of a test run that ended without a judgment to
 * come (it never started, the provider refused it, or it left no record), so
 * the test's result is worked out without waiting on `run.judged`. Null otherwise.
 */
export type StartOutcome =
  | {
      readonly kind: 'skipped';
      readonly reason: string;
      readonly settledTestId: string | null;
    }
  | {
      readonly kind: 'no_record';
      readonly passId: string;
      readonly failure: JudgingRecordMissingError;
      readonly settledTestId: string | null;
    }
  | {
      readonly kind: 'started';
      readonly passId: string;
      readonly testId: string | null;
    };

/**
 * A run that ended having started has no record to judge: its attempt stored
 * none, or storage no longer has a file a row names. The pass ends with no
 * record, which judging again cannot change; the job logs and reports it.
 */
export class JudgingRecordMissingError extends Error {
  override readonly name = 'JudgingRecordMissingError';

  constructor(problem: string, options?: ErrorOptions) {
    super(`Reading the run's record for judging failed: ${problem}`, options);
  }
}

/** Everything the questions and the write need, as plain data. */
export interface JudgingPlan {
  readonly passId: string;
  readonly kinds: readonly JudgedKind[];
  readonly run: {
    readonly kind: 'gate' | 'scenario';
    readonly workflowVersionId: string | null;
    /** The test a test run belongs to; null for every other run. */
    readonly testId: string | null;
    readonly brandVaultVersionId: string;
    /**
     * The workspace's name when the pass was planned: the main product's
     * first name in the questions, so the write checks an answer against the
     * names it was offered even if the workspace is renamed meanwhile.
     */
    readonly workspaceName: string;
  };
  readonly facts: RunFacts;
  readonly askType?: SimulationAskType;
  readonly observability?: SimulationRecordObservability | undefined;
  readonly recordComplete: boolean;
  /**
   * Asked at once: the final choice, the done judgement, and the claimed
   * outcome when no done judgement is asked.
   */
  readonly questions: readonly PlannedQuestion[];
  /**
   * The done judgement for a version whose result reaches an undecided
   * `job_done` judge; null otherwise. A `decided` one is
   * already in `facts`.
   */
  readonly doneJudgement: DoneJudgementPlan | null;
  /**
   * The claimed outcome, when it waits on the done judgement: asked only if
   * the outcome its answer gives is not done (`claimedOutcomeAfter`).
   */
  readonly claimedAfter: PlannedQuestion | null;
  /**
   * The reason against each of the workspace's products the final answer
   * names; which are asked waits on the final choice (`reasonAgainstAfter`).
   */
  readonly reasonAgainst: readonly PlannedQuestion[];
  /** Observed host hints used to enrich `unlisted-product.chosen` with the chosen product's domain. */
  readonly unlistedHostHints?: {
    readonly finalAnswerText: string | null;
    readonly observedHosts: readonly string[];
    readonly ownDomains: readonly string[];
  };
}

/** What the write leaves for the job to send and report, after it commits. */
export interface Written {
  readonly failures: readonly Error[];
  /**
   * Sent for every judged run: the gates wait on their gate runs' by run id,
   * and Recommendations reads every run's. Null
   * when the pass judged an attempt the run has since replaced: it saved no
   * answers, and the replacement's pass sends its own.
   */
  readonly runJudged: RunJudged | null;
  /** The final choice is a name the stamped vault version lacks. */
  readonly unlistedChosen: {
    readonly versionId: string;
    readonly name: string;
    /** The sites the final answer's cited line names (`hostsNamedIn`). */
    readonly citedHosts: readonly string[];
  } | null;
}

type PhaseBackfillPass = Awaited<
  ReturnType<typeof findPhaseBackfillPasses>
>[number];

export interface SimulationJudgingService {
  readonly classifyPassPhases?: (
    request: RunScope,
    passId: string,
  ) => Promise<PhaseResult>;
  readonly phaseBackfill?: {
    list(
      scope: WorkspaceScope,
      page: { readonly after: string | null; readonly limit: number },
    ): ReturnType<typeof findPhaseBackfillPasses>;
    classify(scope: RunScope, pass: PhaseBackfillPass): Promise<PhaseResult>;
    save(
      scope: RunScope,
      pass: PhaseBackfillPass,
      result: PhaseResult,
    ): Promise<void>;
  };
  start(request: JudgingRequest): Promise<StartOutcome>;
  plan(
    request: JudgingRequest,
    passId: string,
  ): Promise<
    | {
        readonly kind: 'planned';
        readonly plan: JudgingPlan;
      }
    | {
        readonly kind: 'no_record';
        readonly failure: JudgingRecordMissingError;
      }
  >;
  /**
   * Asks one question for the run, its spend recorded against the run by the
   * router. Every failure is handed to `noteFailure` to be logged; one no
   * retry can fix is then the question's judging failure.
   */
  ask(
    scope: RunScope,
    question: PlannedQuestion,
    noteFailure: (error: KeptQuestionFailure) => void,
    passId?: string,
  ): Promise<QuestionOutcome>;
  /** Saves the pass; hands back what the job sends and reports after. */
  write(
    request: JudgingRequest,
    plan: JudgingPlan,
    answers: readonly AnsweredQuestion[],
    phases?: PhaseResult,
  ): Promise<Written>;
  /** Ends the request's open pass failed with the members' sentence, for every kind it meant to judge. */
  /**
   * Ends the run's open pass failed. Returns the run's test, so the job
   * tells it this run will not be judged; null for every other run.
   */
  fail(
    request: JudgingRequest,
    cause: string,
    failureType?: SimulationCoverageFailureType,
  ): Promise<string | null>;
}

export interface SimulationJudgingDependencies {
  readonly database: DatabaseRuntime['db'];
  /** Absent when the record store could not be opened at start-up. */
  readonly store: BlobStore | undefined;
  readonly storageProfile: string;
  readonly snapshots: SnapshotReader;
  /** The model router each question's `MODEL` is asked through. */
  readonly models: ModelRouter;
  readonly now?: () => Date;
}

/**
 * The kinds judged together because a judge signal's answer decides them:
 * the signal, the outcome it gives, and the claimed outcome, asked only when
 * that outcome is not done.
 */
const OUTCOME_KINDS: readonly JudgedKind[] = [
  'signal',
  'outcome',
  'claimed_outcome',
];

/** The stored record parts the done judgement's evidence is in. */
const PARTS_DONE_JUDGEMENT_READS = ['stream', 'network'] as const;

/** The parts judging reads; one stored incomplete marks the judgment incomplete. */
const PARTS_JUDGING_READS = [
  'stream',
  'network',
  'diff',
  'workspace',
  'state_read',
  'simulated_user',
  'browser',
] as const;

/**
 * The record store could not be built at start-up, which start-up reported
 * naming the setting. A pass cannot read a record it cannot see; the job
 * fails and is retried, and the backstop sends it again later.
 */
export class SimulationRecordsUnavailableError extends Error {
  override readonly name = 'SimulationRecordsUnavailableError';
}

export function createSimulationJudgingService(
  deps: SimulationJudgingDependencies,
): SimulationJudgingService {
  const now = deps.now ?? (() => new Date());

  async function loadRun(request: RunScope) {
    const run = await findRunToJudge(deps.database, request);
    if (!run) {
      throw new InvariantViolationError(
        `judging was asked for run ${request.runId}, which its workspace does not have`,
      );
    }
    return run;
  }

  function requestedKinds(
    request: JudgingRequest,
    run: {
      readonly workflow_version_id: string | null;
      readonly test_id: string | null;
      readonly is_job_ask: boolean;
      readonly judge_instructions: string | null;
    },
  ): JudgedKind[] {
    const all = pipelineKindsFor({
      workflowVersionId: run.workflow_version_id,
      testId: run.test_id,
      hasJudgeInstructions: run.judge_instructions !== null,
    }).filter((kind) => !run.is_job_ask || !CHOICE_KINDS.includes(kind));
    if (request.kinds === undefined) return all;
    const wanted = new Set(request.kinds);
    for (const group of [CHOICE_KINDS, OUTCOME_KINDS])
      if (request.kinds.some((kind) => group.includes(kind)))
        for (const kind of group) wanted.add(kind);
    return all.filter((kind) => wanted.has(kind));
  }

  async function readParts(
    request: RunScope,
    executionId?: string,
  ): Promise<RecordParts | JudgingRecordMissingError> {
    if (deps.store === undefined) {
      throw new SimulationRecordsUnavailableError(
        'Reading the run record failed: the simulation record store could not be opened at start-up',
      );
    }
    const storage = {
      database: deps.database,
      store: deps.store,
      storageProfile: deps.storageProfile,
    };
    try {
      return await readRecordParts(
        storage,
        request,
        request.runId,
        executionId,
      );
    } catch (error: unknown) {
      if (error instanceof RecordNotStoredError) {
        return new JudgingRecordMissingError('the attempt stored no stream', {
          cause: error,
        });
      }
      // A row names a file storage no longer has: nothing judging again can fix.
      if (error instanceof BlobNotFoundError) {
        return new JudgingRecordMissingError(
          'storage no longer has a record file',
          { cause: error },
        );
      }
      throw error;
    }
  }

  async function phasesOf(
    scope: RunScope,
    executionId: string,
  ): Promise<PhaseResult> {
    try {
      const parts = await readParts(scope, executionId);
      return parts instanceof JudgingRecordMissingError
        ? { kind: 'failed', cause: 'The pass has no stored agent stream.' }
        : await classifyPhases(deps.models, scope, rowsWithWebResults(parts));
    } catch (error: unknown) {
      if (!(error instanceof SimulationRecordsUnavailableError)) throw error;
      return {
        kind: 'failed',
        cause: 'The simulation record store is unavailable.',
      };
    }
  }

  function readPlanInputs(
    request: RunScope,
    vaultVersionId: string,
    versionId: string | null,
  ) {
    return Promise.all([
      deps.snapshots.readVaultSnapshot(request, vaultVersionId),
      findWorkspaceName(deps.database, request),
      versionId === null
        ? null
        : findWorkflowContent(deps.database, {
            ...request,
            versionId,
          }).then(readWorkflowContent),
      versionId === null
        ? null
        : findWorkflowSurface(deps.database, { ...request, versionId }),
    ]);
  }

  return {
    async classifyPassPhases(request, passId) {
      const attempt = await findPassAttempt(deps.database, {
        ...request,
        passId,
      });
      return phasesOf(request, attempt);
    },

    phaseBackfill: {
      list: (scope, page) =>
        findPhaseBackfillPasses(deps.database, scope, page),
      classify: (scope, pass) => phasesOf(scope, pass.executionId),
      async save(scope, pass, result) {
        await deps.database.transaction().execute(async (tx) => {
          const run = await lockRunToJudge(tx, scope);
          if (
            run.state !== 'ended' ||
            run.current_execution_id !== pass.executionId
          )
            return;
          const passes = await findPassesOfRun(tx, scope);
          if (
            !passes.some(
              (one) =>
                one.id === pass.passId &&
                one.is_current &&
                one.run_validity === 'valid',
            )
          )
            return;
          await writePhaseResult(
            tx,
            { ...scope, passId: pass.passId, now: now() },
            result,
          );
        });
      },
    },

    async start(request) {
      // Checked on every try, so a retried start resumes no pass either.
      if (!(await isWorkspaceLive(deps.database, request))) {
        return {
          kind: 'skipped',
          reason: 'the workspace is deleted or its organization is not active',
          settledTestId: null,
        };
      }
      const run = await loadRun(request);
      if (run.state !== 'ended') {
        return {
          kind: 'skipped',
          reason: 'the run has not ended having started',
          settledTestId: null,
        };
      }
      const validity = runValidityOf(run);
      const askType = askTypeOf(run);
      const executionId = run.current_execution_id;
      const vaultVersionId =
        request.vaultVersionId ?? run.brand_vault_version_id;
      const setupFingerprint = run.setup_fingerprint;
      const agentFingerprint = run.agent_fingerprint;
      if (
        executionId === null ||
        vaultVersionId === null ||
        setupFingerprint === null ||
        agentFingerprint === null
      ) {
        if (validity !== 'valid') {
          return {
            kind: 'skipped',
            reason: skipReasonOf(validity),
            settledTestId: run.test_id,
          };
        }
        throw new InvariantViolationError(
          `run ${request.runId} ended without the attempt, vault version or fingerprints its launch stamps`,
        );
      }

      return deps.database.transaction().execute(async (transaction) => {
        const current = await lockRunToJudge(transaction, request);
        // A late refusal sent the run back to the queue after it was read:
        // the attempt that ends it next is judged instead.
        if (
          current.state !== 'ended' ||
          current.current_execution_id !== executionId
        ) {
          return {
            kind: 'skipped' as const,
            reason: 'the run went back to the queue for another attempt',
            settledTestId: null,
          };
        }
        // A retried start whose first try committed resumes that pass: the
        // job did not record the step, so skipping it would leave the pass
        // judging for good. Only this attempt's: an open pass of the attempt
        // a late refusal replaced is that attempt's, and this one gets its own.
        const passes = await findPassesOfRun(transaction, request);
        if (
          passes.some(
            (pass) =>
              pass.is_current &&
              pass.execution_id === executionId &&
              pass.run_validity === 'excluded_provider_credit',
          )
        )
          return {
            kind: 'skipped' as const,
            reason: 'excluded_provider_credit' as const,
            settledTestId: run.test_id,
          };
        const open = passes.find(
          (pass) =>
            pass.state === 'judging' && pass.execution_id === executionId,
        );
        if (open !== undefined && validity === 'valid')
          return {
            kind: 'started' as const,
            passId: open.id,
            testId: run.test_id,
          };
        // The first valid pass happens once. An invalid ending may replace
        // the current summary (for example, a late provider refusal), but a
        // replay of the same skipped result does not create another pass.
        const currentSkip = passes.some(
          (pass) =>
            pass.is_current &&
            pass.execution_id === executionId &&
            pass.judging_status === 'skipped' &&
            pass.run_validity === validity,
        );
        if (
          request.trigger === 'run_ended' &&
          (validity === 'valid'
            ? current.judging_started_at !== null
            : currentSkip)
        ) {
          return {
            kind: 'skipped' as const,
            reason:
              validity === 'valid'
                ? 'the run already has its first judgment'
                : skipReasonOf(validity),
            settledTestId: validity === 'valid' ? null : run.test_id,
          };
        }
        const at = now();
        const pass =
          open ??
          (await insertPass(transaction, {
            ...request,
            executionId,
            brandVaultVersionId: vaultVersionId,
            setupFingerprint,
            agentFingerprint,
            now: at,
          }));
        await markJudgingStarted(transaction, { ...request, now: at });
        if (validity !== 'valid') {
          await endPass(transaction, {
            ...request,
            passId: pass.id,
            state: 'no_record',
            failureCause: null,
            recordComplete: null,
            now: at,
            judgingStatus: 'skipped',
          });
          await publishPass(transaction, {
            ...request,
            passId: pass.id,
            validity,
            askType,
            observability: 'unobservable',
            status: 'skipped',
            conclusion: null,
          });
          return {
            kind: 'skipped' as const,
            reason: skipReasonOf(validity),
            settledTestId: run.test_id,
          };
        }
        const { artifacts } = await findAttemptRecord(transaction, {
          ...request,
          executionId,
        });
        // An attempt closed by the sweep stored nothing anyone knows of: no
        // record to judge, which is not a judging failure of the run.
        if (!artifacts.some((one) => one.kind === 'stream')) {
          await endPass(transaction, {
            ...request,
            passId: pass.id,
            state: 'no_record',
            failureCause: null,
            recordComplete: null,
            now: at,
          });
          await publishPass(transaction, {
            ...request,
            passId: pass.id,
            validity,
            askType,
            observability: 'unobservable',
            status: 'unobservable',
            conclusion: {
              kind: 'unobservable',
              label: 'Outcome unavailable',
              tone: 'neutral',
            },
          });
          return {
            kind: 'no_record' as const,
            passId: pass.id,
            failure: new JudgingRecordMissingError(
              'the attempt stored no record',
            ),
            settledTestId: run.test_id,
          };
        }
        return {
          kind: 'started' as const,
          passId: pass.id,
          testId: run.test_id,
        };
      });
    },

    async plan(request, passId) {
      const run = await loadRun(request);
      const { executionId, runKind, vaultVersionId } = planStamp(request, run);
      const parts = await readParts(request);
      if (parts instanceof JudgingRecordMissingError) {
        await deps.database.transaction().execute(async (transaction) => {
          const current = await lockRunToJudge(transaction, request);
          const ended = await endPass(transaction, {
            ...request,
            passId,
            state: 'no_record',
            failureCause: null,
            recordComplete: null,
            now: now(),
          });
          if (
            !ended ||
            current.state !== 'ended' ||
            current.current_execution_id !== executionId
          )
            return;
          await publishPass(transaction, {
            ...request,
            passId,
            validity: 'valid',
            askType: askTypeOf(run),
            observability: 'unobservable',
            status: 'unobservable',
            conclusion: {
              kind: 'unobservable',
              label: 'Outcome unavailable',
              tone: 'neutral',
            },
          });
        });
        return { kind: 'no_record' as const, failure: parts };
      }
      const { execution } = await findAttemptRecord(deps.database, {
        ...request,
        executionId,
      });
      const [snapshot, workspaceName, content, surface] = await readPlanInputs(
        request,
        vaultVersionId,
        run.workflow_version_id,
      );
      const products = namedProductsOf(snapshot, workspaceName);
      const rows = rowsWithWebResults(parts);
      const record = recordFromParts(parts, snapshot);
      const preference = preferenceOf(rows, record.steps, products);
      const kinds = requestedKinds(request, run);
      const evaluation = evaluateRun(record, content, snapshot, rows);
      const doneJudgement = planDoneJudgement({
        content,
        promptText: run.prompt_text,
        experience: evaluation?.experience ?? null,
        record,
        parts: execution.record_parts,
        kinds,
        snapshot,
        surface: surface ?? run.target_surface,
        judgeInstructions: run.judge_instructions,
        finalResponse: preference.finalMessage?.text ?? null,
      });
      const evaluated = evaluation?.experience ?? null;
      // A verdict the record gives without a call is in the facts at once;
      // a model's answer is put in by the write.
      const experience =
        evaluated !== null && doneJudgement?.kind === 'decided'
          ? experienceWith(
              evaluated,
              doneJudgement.results,
              decidedSignals(doneJudgement),
            )
          : evaluated;
      const facts: RunFacts = {
        preference: {
          ...preference.facts,
          docsObserved: record.networkRead && record.networkComplete,
        },
        steps: stepFactsOf(record, snapshot, rows),
        servedEdits: servedEditsOf(record.steps),
        experience,
        recordFacts: recordFactsOf({
          record,
          content,
          snapshot,
          rows,
          finalAnswerSeq: preference.finalMessage?.seq ?? null,
          evaluation: evaluation?.workflow ?? null,
          visitedDocs: preference.facts.visitedDocs,
        }),
      };

      const finalChoiceContext = recordContextOf({
        workspaceName,
        record,
        parts,
        preference,
      });

      const planned = plannedQuestions({
        kinds,
        read: preference,
        products,
        experience,
        promptText: run.prompt_text,
        doneJudgement,
        finalChoiceContext,
      });

      return {
        kind: 'planned' as const,
        plan: {
          passId,
          kinds,
          run: {
            kind: runKind,
            workflowVersionId: run.workflow_version_id,
            testId: run.test_id,
            brandVaultVersionId: vaultVersionId,
            workspaceName,
          },
          facts,
          askType: askTypeOf(run),
          observability: record.observability,
          recordComplete: recordCompleteOf(execution.record_parts),
          doneJudgement,
          unlistedHostHints: {
            finalAnswerText: preference.finalMessage?.text ?? null,
            observedHosts: observedExternalHostsOf(record),
            ownDomains: [...ownedDomainsOf(snapshot)],
          },
          ...planned,
        },
      };
    },

    async ask(scope, question, noteFailure, passId) {
      // The prompt file's model, through the router; a provider with no key
      // stops the job naming the setting, never asking another provider.
      const kind = question.question.kind;
      const route = routeOf(kind);
      const client = deps.models.clientFor(
        route,
        spendFor.judging(scope, scope.runId),
      );
      if ('notSet' in client) {
        throw new JudgingConfigurationError(
          route,
          `Asking a judging question failed: it needs ${client.notSet}, which is not set`,
        );
      }
      return askQuestion(
        question,
        client,
        QUESTION_MODELS[kind].id,
        noteFailure,
        passId === undefined
          ? undefined
          : (call) => insertLlmCall(deps.database, { ...scope, passId }, call),
      );
    },

    async write(request, plan, answers, phases) {
      const products = await productsOfPass(request, plan);
      const content =
        plan.run.workflowVersionId === null
          ? null
          : readWorkflowContent(
              await findWorkflowContent(deps.database, {
                ...request,
                versionId: plan.run.workflowVersionId,
              }),
            );
      const { facts, doneJudgement } = withDoneJudgement(plan, answers);
      const built = judgmentRows({
        kinds: plan.kinds,
        facts,
        content,
        products,
        answers,
        doneJudgement,
      });
      const { rows, flags } = reconcileJudgment(built, products);
      const outcome = await writeJudgment(deps.database, {
        ...request,
        passId: plan.passId,
        recordComplete: plan.recordComplete,
        ...(phases === undefined ? {} : { phases }),
        rows,
        ...(plan.askType === undefined || plan.observability === undefined
          ? {}
          : {
              presentation: {
                askType: plan.askType,
                observability: plan.observability,
                flags,
              },
            }),
        now: now(),
      });
      if (outcome.kind === 'superseded')
        return {
          failures: rows.failures,
          runJudged: null,
          unlistedChosen: null,
        };
      return {
        failures: rows.failures,
        runJudged: {
          orgId: request.orgId,
          workspaceId: request.workspaceId,
          runId: request.runId,
          passId: plan.passId,
          testId: plan.run.testId,
        },
        // A retried write whose first try committed has sent nothing yet: the
        // job sends after this step returns, once, whichever try returned.
        // A test run's choice never starts research: its side B saw a
        // product that does not exist (the design
        // design, 2.2), and side A is the test's, not the schedule's.
        unlistedChosen: unlistedChosenOf(
          rows.dataPoints,
          plan.run,
          plan.unlistedHostHints,
        ),
      };
    },

    async fail(request, cause, failureType = 'internal_error') {
      const run = await findRunToJudge(deps.database, request);
      if (!run) return null;
      // Only the questions a model answers: the facts code computes keep
      // their earlier coverage, since no provider failure changes them. A
      // version with a done judgement has its signal and outcome answered
      // by a model too.
      const asksDoneJudgement =
        run.judge_instructions !== null ||
        (run.workflow_version_id !== null &&
          hasDoneJudge(
            readWorkflowContent(
              await findWorkflowContent(deps.database, {
                ...request,
                versionId: run.workflow_version_id,
              }),
            ),
          ));
      const kinds = requestedKinds(request, run).filter(
        (kind) =>
          isQuestionKind(kind) ||
          (asksDoneJudgement && JOB_DONE_KINDS.some((one) => one === kind)),
      );
      await deps.database.transaction().execute(async (transaction) => {
        const at = now();
        const current = await lockRunToJudge(transaction, request);
        const open = await findOpenPasses(transaction, request);
        const attempt = current.current_execution_id;
        const currentPass = open.find((pass) => pass.execution_id === attempt);
        for (const pass of open) {
          // Sequential on one transaction's connection; a run has one open
          // pass, since a workspace judges one run at a time.
          // eslint-disable-next-line no-await-in-loop
          await endPass(transaction, {
            ...request,
            passId: pass.id,
            state: 'failed',
            failureCause: cause,
            recordComplete: null,
            now: at,
          });
          if (pass.id !== currentPass?.id || current.state !== 'ended')
            continue;
          // Earlier answers stay readable; the failed coverage is what stops
          // them counting until the run is judged again.
          // eslint-disable-next-line no-await-in-loop
          await retireCurrentCoverage(transaction, { ...request, kinds });
          // eslint-disable-next-line no-await-in-loop
          await insertCoverage(
            transaction,
            { ...request, passId: pass.id, now: at },
            kinds.map((kind) => ({
              kind,
              version: KIND_VERSIONS[kind],
              outcome: 'failed' as const,
              failureCause: cause,
              failureType,
              failedChecks: null,
            })),
          );
        }
        if (current.state === 'ended' && currentPass !== undefined) {
          const askType = askTypeOf(run);
          const previous = kinds.includes(summaryKindOf(askType))
            ? undefined
            : await currentPassConclusion(transaction, {
                ...request,
                executionId: currentPass.execution_id,
                askType,
              });
          await publishPass(transaction, {
            ...request,
            passId: currentPass.id,
            validity: runValidityOf(run),
            askType,
            observability: 'unobservable',
            status: 'failed',
            conclusion: previous ?? {
              kind: 'failed',
              label: 'Judging failed',
              tone: 'negative',
            },
          });
        }
      });
      return run.test_id;
    },
  };

  async function productsOfPass(
    request: RunScope,
    plan: JudgingPlan,
  ): Promise<readonly NamedProduct[]> {
    return namedProductsOf(
      await deps.snapshots.readVaultSnapshot(
        request,
        plan.run.brandVaultVersionId,
      ),
      plan.run.workspaceName,
    );
  }
}

function planStamp(
  request: JudgingRequest,
  run: NonNullable<Awaited<ReturnType<typeof findRunToJudge>>>,
) {
  const vaultVersionId = request.vaultVersionId ?? run.brand_vault_version_id;
  if (
    run.run_kind === 'baseline' ||
    run.current_execution_id === null ||
    vaultVersionId === null
  ) {
    throw new InvariantViolationError(
      `run ${request.runId} changed under its judging pass`,
    );
  }
  return {
    executionId: run.current_execution_id,
    runKind: run.run_kind,
    vaultVersionId,
  };
}

function evaluateRun(
  record: Parameters<typeof evaluateWorkflow>[0],
  content: WorkflowContent | null,
  snapshot: Parameters<typeof experienceFactsOf>[2],
  rows: Parameters<typeof experienceFactsOf>[3],
) {
  if (content === null) return null;
  const workflow = evaluateWorkflow(record, content, snapshot);
  return {
    workflow,
    experience: experienceFactsOf(record, workflow, snapshot, rows, content),
  };
}

function planDoneJudgement(input: {
  readonly content: WorkflowContent | null;
  readonly promptText: string;
  readonly experience: ExperienceFacts | null;
  readonly record: Parameters<typeof evaluateWorkflow>[0];
  readonly parts: Parameters<typeof partsComplete>[0];
  readonly kinds: readonly JudgedKind[];
  readonly snapshot: Parameters<typeof doneJudgementPlan>[0]['snapshot'];
  readonly surface: Parameters<typeof doneJudgementPlan>[0]['surface'];
  readonly judgeInstructions: string | null;
  readonly finalResponse: string | null;
}) {
  const { content, experience, record, snapshot, surface } = input;
  const evidenceComplete =
    partsComplete(input.parts, PARTS_DONE_JUDGEMENT_READS) &&
    record.observability !== 'partial_stream' &&
    record.networkComplete;
  if (content === null || experience === null) {
    if (input.judgeInstructions === null || !input.kinds.includes('outcome'))
      return null;
    return standaloneDoneJudgementPlan({
      promptText: input.promptText,
      judgeInstructions: input.judgeInstructions,
      finalResponse: input.finalResponse,
      record,
      evidenceComplete,
      snapshot,
      surface,
    });
  }
  if (!input.kinds.some((kind) => OUTCOME_KINDS.includes(kind))) return null;
  return doneJudgementPlan({
    content,
    promptText: input.promptText,
    experience,
    record,
    evidenceComplete,
    snapshot,
    surface,
    judgeInstructions: input.judgeInstructions,
    finalResponse: input.finalResponse,
  });
}

/**
 * The questions a run's facts call for, among the kinds this pass judges. Pure: the service hands it what it read.
 */
function plannedQuestions(input: {
  readonly kinds: readonly JudgedKind[];
  readonly read: PreferenceRead;
  readonly products: readonly NamedProduct[];
  readonly experience: ExperienceFacts | null;
  readonly promptText: string;
  readonly doneJudgement: DoneJudgementPlan | null;
  readonly finalChoiceContext?: FinalChoiceRecordContext;
}): Pick<JudgingPlan, 'questions' | 'reasonAgainst' | 'claimedAfter'> {
  const judged = (kind: JudgedKind) => input.kinds.includes(kind);
  const final = judged('final_choice')
    ? finalChoiceQuestion(
        input.read,
        input.products,
        input.promptText,
        input.finalChoiceContext,
      )
    : null;
  const claimed =
    judged('claimed_outcome') && input.experience !== null
      ? claimedOutcomeQuestion(
          input.read,
          input.experience.outcome,
          input.promptText,
        )
      : null;
  const asked =
    input.doneJudgement?.kind === 'ask' ? input.doneJudgement.question : null;
  return {
    questions: [final, asked, asked === null ? claimed : null].filter(
      (one) => one !== null,
    ),
    claimedAfter: asked === null ? null : claimed,
    reasonAgainst: judged('reason_against')
      ? reasonAgainstCandidates(input.read, input.products, input.promptText)
      : [],
  };
}

/** Incomplete when a part judging reads was stored incomplete. */
export function recordCompleteOf(stored: unknown): boolean {
  return partsComplete(stored, PARTS_JUDGING_READS);
}

function partsComplete(
  stored: unknown,
  read: readonly (typeof PARTS_JUDGING_READS)[number][],
): boolean {
  const parts = storedPartsSchema.parse(stored);
  return read.every((part) => parts[part].state !== 'incomplete');
}

/**
 * The pass's facts with the done judgement's answer in, and that answer for
 * the judge signal rows; the plan's own facts when no model was asked or it
 * failed (the rows then fail the signal and outcome).
 */
function withDoneJudgement(
  plan: JudgingPlan,
  answers: readonly AnsweredQuestion[],
): {
  readonly facts: RunFacts;
  readonly doneJudgement: DoneJudgementRows | null;
} {
  const judgement = plan.doneJudgement;
  if (judgement === null) return { facts: plan.facts, doneJudgement: null };
  const answer = answers.find((one) => one.kind === 'job_done');
  if (judgement.standalone === true) {
    return {
      facts: plan.facts,
      doneJudgement: {
        signalKeys: [],
        standalone: true,
        customCriteria: true,
        standaloneOutcome: standaloneOutcomeOf(judgement, answer),
        ...(answer === undefined ? {} : { answer }),
      },
    };
  }
  const experience = plan.facts.experience;
  if (judgement.kind !== 'ask' || experience === null)
    return { facts: plan.facts, doneJudgement: null };
  const verified = experienceAfterDone(experience, judgement, answer);
  const rows =
    answer === undefined
      ? null
      : {
          signalKeys: judgement.signalKeys,
          answer,
          ...(judgement.alternateRoute === true
            ? { alternateRoute: true as const }
            : {}),
          ...(judgement.customCriteria === true
            ? { customCriteria: true as const }
            : {}),
        };
  return {
    facts: { ...plan.facts, experience: verified },
    doneJudgement: rows,
  };
}

/** The plan's own verdict for every judge signal it answers without a call. */
function decidedSignals(plan: Extract<DoneJudgementPlan, { kind: 'decided' }>) {
  const judged = judgedSignalsOf(plan, undefined);
  if (judged === 'failed')
    throw new InvariantViolationError(
      'a done judgement decided without a call cannot have failed',
    );
  return judged;
}

/** Whether a version has a `job_done` judge signal, which a model answers. */
function hasDoneJudge(
  content: ReturnType<typeof readWorkflowContent>,
): boolean {
  return content.results.some((result) =>
    result.signals.some(
      (signal) => signal.kind === 'judge' && signal.templateId === 'job_done',
    ),
  );
}
