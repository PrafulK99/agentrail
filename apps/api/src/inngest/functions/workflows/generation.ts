import {
  parseWorkflowContentV1,
  readWorkflowContent,
  type WorkflowContent,
} from '@agentrail/contracts';
import { NonRetriableError, type GetStepTools, type Inngest } from 'inngest';
import { z } from 'zod';

import { ORGANIZATION_RUNS_STOPPED } from '../../../modules/auth-sync-operations/index.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  ATTEMPTS_SETTLED,
  attemptsSettledSchema,
} from '../../../modules/brand-vaults/attempts/discovery-events.js';
import {
  VERSION_PUBLISHED,
  versionPublishedSchema,
} from '../../../modules/brand-vaults/version-events.js';
import { RecordNotStoredError } from '../../../modules/simulation-judging/record-loading.js';
import type { OnboardingService } from '../../../modules/onboarding/index.js';
import { setupFinishedEvent } from '../../../modules/onboarding/index.js';
import {
  askCheckQuestion,
  askWriterQuestion,
  giveAwayProblem,
  readAskCheckReply,
  readAskWriterReply,
  type AskCheckOutcome,
  type WrittenAsk,
} from '../../../modules/scenarios/scenario-drafting.js';
import type {
  MixLine,
  ScenarioGenerationService,
} from '../../../modules/scenarios/service.js';
import {
  WORKFLOW_MODEL,
  workflowDraftSchema,
} from '../../../prompts/setup-generation/workflows.js';
import {
  GATES_REQUESTED,
  GENERATION_REQUESTED,
  generationRequestedSchema,
  WORKFLOW_VERSION_READY,
} from '../../../modules/workflows/generation-events.js';
import {
  goalWriterQuestion,
  readGoalReply,
  type Goal,
} from '../../../modules/workflows/goal-writing.js';
import {
  docsDraftOnSurface,
  readsDoneByCode,
  readWriterReply,
  surfaceWords,
  withJudgedResult,
  workflowWriterQuestion,
} from '../../../modules/workflows/workflow-writing.js';
import {
  pairKeyOf,
  type PlannedPair,
  type RunPair,
  type WorkflowWritingService,
  type WrittenFromAttempt,
  type WrittenGoal,
} from '../../../modules/workflows/writing-service.js';
import { GOAL_WRITER_MODEL } from '../../../prompts/setup-generation/goal-writer.js';
import { WORKFLOW_WRITER_MODEL } from '../../../prompts/setup-generation/workflow-writer.js';
import type {
  AcceptedWorkflow,
  WorkflowGenerationService,
} from '../../../modules/workflows/service.js';
import { starterChoices } from '../../../modules/workflows/starting-state.js';
import {
  askWithRetries,
  inChunks,
  VALIDATOR_RETRIES,
  readWorkflowReply,
  workflowQuestion,
} from '../../../modules/workflows/workflow-drafting.js';
import { ModelProviderError } from '../../../ports/model-client.js';
import { spendFor, type SpendAttribution } from '../../../ports/model-spend.js';
import type {
  SetupGenerationModel,
  SetupGenerationModels,
  SetupGenerationQuestion,
  SetupGenerationReply,
} from '../../../ports/setup-generation.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * `workflow-generation`:
 * on a published vault version, or onboarding's retry, draft a workflow per
 * capability the version touches, store the drafts that pass the validator,
 * draft scenarios where none exist, ask for each new version's gate, end
 * onboarding's generating step when nothing is left to prove, and send the
 * setup email when a person started the research run. One run per
 * workspace at a time. Every model question is its own `step.ai.wrap`, which
 * reads the vault version inside the call, so the vault never enters run
 * state; every database call is a step.
 */

type Scope = { readonly orgId: string; readonly workspaceId: string };
type GenerationStep = GetStepTools<Inngest.Any>;

/** Why a slot was left empty or an ask was kept unchecked: counted in Sentry. */
interface AskRefusal {
  readonly kind:
    | 'refused_by_check'
    | 'check_words_not_in_ask'
    | 'check_answer_broken'
    | 'slot_left_empty';
  readonly slot: string;
  readonly detail: string;
}

/**
 * One ask the mix wanted and did not get as it should (a slot left empty,
 * an ask the check refused after the retries, a check that could not point
 * at the words or answered broken twice): reported so each is counted. The
 * next generation writes an empty slot again.
 */
export class AskRefusedError extends Error {
  override readonly name = 'AskRefusedError';
  constructor(
    readonly kind: AskRefusal['kind'],
    readonly context: Scope & {
      readonly productKey: string;
      readonly slot: string;
      readonly detail: string;
    },
  ) {
    super(`An ask was ${kind.replace(/_/g, ' ')} (${context.slot}).`);
  }
}

/**
 * The goal writer's draft for one job failed our validator on every retry:
 * none of that job's surfaces gets a workflow from this run. Kept as a value,
 * as asking again in this run cannot help, so it is logged and reported.
 */
export class GoalRefusedError extends Error {
  override readonly name = 'GoalRefusedError';
  constructor(
    readonly context: Scope & {
      readonly productKey: string;
      readonly capabilityKey: string;
      readonly reasons: readonly string[];
    },
  ) {
    super('A goal was refused after its retries.');
  }
}

/**
 * A pair got no workflow from its attempt, or a run judged done moved
 * nothing up: the writer's draft failed our validator on every retry, or
 * there was nothing it could write from. Kept as a value, so it is logged
 * and reported.
 */
export class WorkflowNotWrittenError extends Error {
  override readonly name = 'WorkflowNotWrittenError';
  constructor(
    readonly from: 'attempt' | 'run',
    readonly context: Scope & {
      readonly workflowId?: string;
      readonly runId?: string;
      readonly productKey?: string;
      readonly capabilityKey?: string;
      readonly surface?: string;
      readonly reason: string;
    },
  ) {
    super(
      from === 'attempt'
        ? 'A workflow was not written from its attempt.'
        : 'A workflow was not written from a run judged done.',
    );
  }
}

/** A request the provider refused for good: no retry of the step helps. */
export class SetupGenerationRefusedError extends NonRetriableError {
  override readonly name = 'SetupGenerationRefusedError';
}

/** Internal signal thrown outside a step when the org or workspace is no longer live. */
class WorkspaceNotLiveStop extends Error {
  override readonly name = 'WorkspaceNotLiveStop';
}

export function createWorkflowGenerationFunction(
  inngest: Inngest,
  input: {
    readonly workflows: WorkflowGenerationService;
    readonly scenarios: ScenarioGenerationService;
    readonly onboarding: Pick<OnboardingService, 'recordStageFailure'>;
    /**
     * The adapters for `WORKFLOW_MODEL`, `SETUP_GENERATION_MODEL` and
     * `SCENARIO_ASK_CHECK_MODEL`, recording their spend against `spend`.
     */
    readonly modelsFor: (spend: SpendAttribution) => SetupGenerationModels;
    /** `SETUP_GENERATION_MODEL`. */
    readonly scenarioModelId: string;
    readonly askCheckModelId: string;
    /** Brand discovery's settings are set: workflow asks wait for its attempts. */
    readonly discoveryRegistered: boolean;
    /**
     * Workflows from attempts, where brand discovery is registered: every
     * job on every surface gets a goal, then the best version its attempt
     * allows. Absent, generation drafts from the docs as before.
     */
    readonly writing?: WorkflowWritingService;
    /**
     * Counts an ask refused or kept unchecked, a goal refused and a workflow
     * not written, in Sentry.
     */
    readonly reportFailure: (error: Error) => void;
  },
) {
  const { workflows, scenarios, onboarding, scenarioModelId } = input;
  /**
   * The workspace's recorded adapters, made once per workspace: generation
   * has no run row of its own, so its spend is the workspace's.
   */
  const recorded = new Map<string, SetupGenerationModels>();
  const modelsOf = (scope: Scope): SetupGenerationModels => {
    const key = `${scope.orgId}:${scope.workspaceId}`;
    const known = recorded.get(key);
    if (known !== undefined) return known;
    const made = input.modelsFor(spendFor.generation(scope));
    recorded.set(key, made);
    return made;
  };

  async function ask(
    model: SetupGenerationModel,
    question: SetupGenerationQuestion,
  ): Promise<SetupGenerationReply> {
    try {
      return await model.ask(question);
    } catch (error: unknown) {
      if (error instanceof ModelProviderError && !error.retriable)
        throw new SetupGenerationRefusedError(
          `Drafting for generation failed: ${error.message}`,
          { cause: error },
        );
      throw error;
    }
  }

  /**
   * One line's asks: the writer is asked for the slots still without an
   * ask, each unnamed ask it wrote is checked, and a slot refused by code or
   * by the check is asked for again with what was wrong, at most
   * `VALIDATOR_RETRIES` more times. What passed is kept between questions.
   */
  function lineWriter(step: GenerationStep, scope: Scope) {
    return async (
      line: MixLine,
      versionId: string,
    ): Promise<{
      productKey: string;
      asks: WrittenAsk[];
      refusals: AskRefusal[];
    }> => {
      const asks: WrittenAsk[] = [];
      const refusals: AskRefusal[] = [];
      let problems: readonly string[] = [];
      for (let n = 0; n <= VALIDATOR_RETRIES; n += 1) {
        const done = new Set(asks.map(({ slotKey }) => slotKey));
        const remaining = line.slots.filter(
          ({ slotKey }) => !done.has(slotKey),
        );
        if (remaining.length === 0) break;
        // eslint-disable-next-line no-await-in-loop -- each question needs the last one's problems
        const written = await step.ai.wrap(
          `asks:${line.productKey}:${n}`,
          async (asked: {
            versionId: string;
            problems: readonly string[];
            slotIds: readonly string[];
          }) => {
            const snapshot = await workflows.snapshot(scope, asked.versionId);
            const wanted = new Set(asked.slotIds);
            const question = {
              ...line.question,
              slots: line.question.slots.filter(({ id }) => wanted.has(id)),
              problems: asked.problems,
            };
            return readAskWriterReply(
              await ask(
                modelsOf(scope).scenario,
                askWriterQuestion(question, scenarioModelId),
              ),
              {
                question,
                slots: line.slots
                  .filter(({ id }) => wanted.has(id))
                  .map((slot) => ({
                    ...slot,
                    content:
                      slot.content === null
                        ? undefined
                        : readWorkflowContent(slot.content),
                  })),
                snapshot,
                productKey: line.productKey,
                wordingSources: new Map(line.wordingSources),
              },
            );
          },
          {
            versionId,
            problems,
            slotIds: remaining.map(({ id }) => id),
          },
        );
        const nextProblems = [...written.problems];
        for (const each of written.asks) {
          const slot = line.slots.find(
            ({ slotKey }) => slotKey === each.slotKey,
          );
          if (slot === undefined) continue;
          if (slot.kind !== 'not_named') {
            asks.push(each);
            continue;
          }
          // eslint-disable-next-line no-await-in-loop -- a check per ask, after its writer's answer
          const checked = await checkAsk(
            step,
            scope,
            line,
            slot.id,
            each.text,
            n,
          );
          if (checked.kind === 'gives_away') {
            nextProblems.push(
              giveAwayProblem(slot.id, each.text, checked.words),
            );
            if (n === VALIDATOR_RETRIES)
              refusals.push({
                kind: 'refused_by_check',
                slot: slot.slotKey,
                detail: checked.words,
              });
            continue;
          }
          if (checked.kind === 'words_not_found')
            refusals.push({
              kind: 'check_words_not_in_ask',
              slot: slot.slotKey,
              detail: checked.words ?? '',
            });
          if (checked.kind === 'broken')
            refusals.push({
              kind: 'check_answer_broken',
              slot: slot.slotKey,
              detail: checked.reasons.join(' '),
            });
          asks.push(each);
        }
        problems = nextProblems;
      }
      // A slot the check refused on the last question is counted once, as that.
      const done = new Set([
        ...asks.map(({ slotKey }) => slotKey),
        ...refusals
          .filter(({ kind }) => kind === 'refused_by_check')
          .map(({ slot }) => slot),
      ]);
      for (const slot of line.slots)
        if (!done.has(slot.slotKey))
          refusals.push({
            kind: 'slot_left_empty',
            slot: slot.slotKey,
            detail: problems
              .filter(
                (problem) =>
                  problem.startsWith(`Slot ${slot.id},`) ||
                  problem.startsWith(`Slot ${slot.id} `),
              )
              .join(' '),
          });
      return { productKey: line.productKey, asks, refusals };
    };
  }

  /** One unnamed ask's check; a broken answer is asked again once, then the ask is kept. */
  async function checkAsk(
    step: GenerationStep,
    scope: Scope,
    line: MixLine,
    slotId: string,
    text: string,
    n: number,
  ): Promise<AskCheckOutcome> {
    const once = (repeat: number) =>
      step.ai.wrap(
        `ask-check:${line.productKey}:${slotId}:${n}:${repeat}`,
        async (asked: { text: string }) =>
          readAskCheckReply(
            await ask(
              modelsOf(scope).askCheck,
              askCheckQuestion(
                { ask: asked.text, ...line.check },
                input.askCheckModelId,
              ),
            ),
            asked.text,
          ),
        { text },
      );
    const first = await once(0);
    return first.kind === 'broken' ? once(1) : first;
  }

  /**
   * Workflows from attempts: each job on each surface of the mix gets a
   * goal when it has no version, then the best version its newest attempt
   * allows, by the one table (`whatToWrite`); then the mix's asks, the gates
   * for versions with steps, and `workflows/version.ready` for versions with
   * none. Each model question is its own step, reading the snapshot and the
   * record inside it, so neither enters run state.
   */
  async function fromAttempts(
    step: GenerationStep,
    writing: WorkflowWritingService,
    run: {
      readonly scope: Scope;
      readonly versionId: string;
      readonly firstFill: boolean;
      readonly settled: boolean;
      readonly personStarted: boolean;
      readonly workflowId?: string;
    },
  ) {
    const { scope, versionId } = run;
    // A generated getting started whose account's line changed moves there
    // first, so the plan finds it and writes no second one.
    const moved = await step.run('move-getting-started', () =>
      withDatabaseErrorTranslation(() =>
        writing.moveGettingStarted(scope, versionId),
      ),
    );
    // A moved one's reworded version with no steps is in use at once; one
    // with steps is gated with this vault version's other gating versions.
    if (moved.notGated.length > 0)
      await step.sendEvent(
        'send-moved-version-ready',
        moved.notGated.map((workflowVersionId) => ({
          id: `version-ready-${workflowVersionId}`,
          name: WORKFLOW_VERSION_READY,
          data: { schemaVersion: 1 as const, ...scope, workflowVersionId },
        })),
      );
    // A generated workflow whose job research no longer lists on its
    // surface is archived with its generated asks before the mix is read,
    // so the places they held go to the vault's current jobs.
    await step.run('archive-jobs-gone', () =>
      withDatabaseErrorTranslation(() =>
        writing.archiveJobsGone(scope, versionId),
      ),
    );
    const plan = await step.run('plan-workflows-from-attempts', () =>
      withDatabaseErrorTranslation(async () => ({
        ...(await writing.plan(scope, versionId, {
          evidence: !run.firstFill,
          ...(run.workflowId === undefined
            ? {}
            : { workflowId: run.workflowId }),
        })),
        starters: starterChoices(await workflows.starters()),
      })),
    );

    // One goal per job, for every surface of it that has no version yet.
    const goals = await inChunks(plan.goals, async (job) => {
      const { outcome, reasons } = await askWithRetries(
        (n, problems) =>
          step.ai.wrap(
            `goal:${job.productKey}:${job.capabilityKey}:${String(n)}`,
            async (asked: { problems: readonly string[] }) => {
              const question = {
                job: job.job,
                ...(job.company === undefined ? {} : { company: job.company }),
                line: job.line,
                ...(job.wants === undefined ? {} : { wants: job.wants }),
                ...(job.needsFirst === undefined
                  ? {}
                  : { needsFirst: job.needsFirst }),
                gettingStarted: job.gettingStarted,
                starters: plan.starters,
                problems: asked.problems,
              };
              return readGoalReply(
                await ask(
                  modelsOf(scope).drafting,
                  goalWriterQuestion(question, GOAL_WRITER_MODEL.id),
                ),
                question,
              );
            },
            { problems },
          ),
        (each) => (each.kind === 'goal' ? [] : each.problems),
      );
      return outcome.kind === 'goal'
        ? { kind: 'goal' as const, job, goal: outcome.goal }
        : { kind: 'refused' as const, job, reasons };
    });
    const goalOf = new Map(
      goals.flatMap((each) =>
        each.kind === 'goal'
          ? [
              [
                `${each.job.productKey}\n${each.job.capabilityKey}`,
                each.goal,
              ] as const,
            ]
          : [],
      ),
    );
    const outcomeOf = (pair: PlannedPair) =>
      pair.outcome ??
      goalOf.get(`${pair.productKey}\n${pair.capabilityKey}`)?.outcome;

    // Each pair whose newest attempt is newer than what it stands on.
    const fromAttempt = await inChunks(
      plan.pairs.filter((pair) => pair.write.kind === 'attempt'),
      async (pair) => {
        const outcome = outcomeOf(pair);
        // The goal's refusal is reported once already: not again per pair.
        if (outcome === undefined)
          return {
            kind: 'skipped' as const,
            pair,
            reason: 'no goal',
            reported: false,
          };
        const { outcome: last, reasons } = await askWithRetries(
          (n, problems) =>
            step.ai.wrap(
              `workflow-from-attempt:${pair.productKey}:${pair.capabilityKey}:${pair.surface}:${String(n)}`,
              async (asked: { problems: readonly string[] }) =>
                writeOne(
                  writing,
                  scope,
                  versionId,
                  pair,
                  outcome,
                  asked.problems,
                ),
              { problems },
            ),
          (each) => (each.kind === 'problems' ? each.problems : []),
        );
        return last.kind === 'written'
          ? { kind: 'written' as const, pair, written: last.written }
          : {
              kind: 'skipped' as const,
              pair,
              reason:
                last.kind === 'problems' ? reasons.join(' ') : last.reason,
              // Only a failure of ours is reported: a draft still refused, or
              // a reason marked ours. What the agent did, and a record never
              // stored (handled by name), are logged only.
              reported: last.kind === 'problems' || last.ours,
            };
      },
    );
    const written: WrittenFromAttempt[] = fromAttempt.flatMap((each) => {
      if (each.kind !== 'written') return [];
      // Read back from step state as JSON: parsed into its type again.
      const content = readWorkflowContent(each.written.content);
      // Nothing moves down: a draft that is not proven never replaces a
      // proven version in use (logged once the store succeeded, below).
      if (each.pair.inUseProven && each.written.basis !== 'proven') return [];
      return [
        {
          productKey: each.pair.productKey,
          capabilityKey: each.pair.capabilityKey,
          surface: each.pair.surface,
          content,
          basis: each.written.basis,
          provenAttemptId: each.written.provenAttemptId,
        },
      ];
    });

    const stored = await step.run('store-workflows-from-attempts', async () => {
      const result = await withDatabaseErrorTranslation(() =>
        writing.store(scope, {
          versionId,
          model: WORKFLOW_WRITER_MODEL.id,
          pairs: plan.pairs,
          goals: goals.flatMap((each): WrittenGoal[] =>
            each.kind === 'goal'
              ? [{ ...each.job, ...goalFields(each.goal) }]
              : [],
          ),
          written,
        }),
      );
      // Logged and reported once the store succeeded, so a retried store
      // reports once.
      for (const each of goals)
        if (each.kind === 'refused') {
          const error = new GoalRefusedError({
            ...scope,
            productKey: each.job.productKey,
            capabilityKey: each.job.capabilityKey,
            reasons: each.reasons,
          });
          inngest.logger.error(
            {
              err: error,
              productKey: each.job.productKey,
              capabilityKey: each.job.capabilityKey,
              reasons: each.reasons,
            },
            'A goal was refused after its retries',
          );
          input.reportFailure(error);
        }
      for (const each of fromAttempt)
        if (
          each.kind === 'written' &&
          each.pair.inUseProven &&
          each.written.basis !== 'proven'
        )
          inngest.logger.warn(
            {
              productKey: each.pair.productKey,
              capabilityKey: each.pair.capabilityKey,
              surface: each.pair.surface,
            },
            'A draft that is not proven was not stored over a proven version',
          );
      for (const each of fromAttempt)
        if (each.kind === 'skipped' && !each.reported)
          inngest.logger.warn(
            {
              productKey: each.pair.productKey,
              capabilityKey: each.pair.capabilityKey,
              surface: each.pair.surface,
              reason: each.reason,
            },
            'A workflow was not written from its attempt',
          );
        else if (each.kind === 'skipped') {
          const error = new WorkflowNotWrittenError('attempt', {
            ...scope,
            productKey: each.pair.productKey,
            capabilityKey: each.pair.capabilityKey,
            surface: each.pair.surface,
            reason: each.reason,
          });
          inngest.logger.error(
            {
              err: error,
              productKey: each.pair.productKey,
              capabilityKey: each.pair.capabilityKey,
              surface: each.pair.surface,
              reason: each.reason,
            },
            'A workflow was not written from its attempt',
          );
          input.reportFailure(error);
        }
      return result;
    });

    // From the docs: the table's docs row, and a pair whose attempt wrote
    // nothing while its version in use has no steps.
    const docsPairs = plan.pairs.filter(
      (pair) =>
        pair.write.kind === 'docs' ||
        (pair.docsFallback &&
          fromAttempt.some(
            (each) =>
              each.kind === 'skipped' &&
              pairKeyOf(each.pair) === pairKeyOf(pair),
          )),
    );
    const drafted = await inChunks(docsPairs, async (pair) => {
      const workflowId = stored.workflows[pairKeyOf(pair)];
      const outcome = outcomeOf(pair);
      if (workflowId === undefined || outcome === undefined) return undefined;
      const { outcome: last } = await askWithRetries(
        (n, problems) =>
          step.ai.wrap(
            `workflow-from-docs:${pair.productKey}:${pair.capabilityKey}:${pair.surface}:${String(n)}`,
            async (asked: { problems: readonly string[] }) => {
              const snapshot = await workflows.snapshot(scope, versionId);
              return readWorkflowReply(
                await ask(
                  modelsOf(scope).drafting,
                  workflowQuestion({
                    snapshot,
                    productKey: pair.productKey,
                    capabilityKey: pair.capabilityKey,
                    starters: plan.starters,
                    problems: asked.problems,
                  }),
                ),
                { snapshot, starters: plan.starters },
              );
            },
            { problems },
          ),
        (each) => (each.kind === 'accepted' ? [] : each.reasons),
      );
      if (last.kind !== 'accepted') return undefined;
      const content = docsDraftOnSurface(
        parseWorkflowContentV1(last.content),
        pair,
        outcome,
      );
      return content === undefined
        ? undefined
        : {
            target: {
              productKey: pair.productKey,
              capabilityKey: pair.capabilityKey,
              workflowId,
              changedFacts: [],
            },
            draft: workflowDraftSchema.parse(last.draft),
            content,
            productStart: last.productStart,
            browserSetup: last.browserSetup,
          };
    });
    const accepted = drafted.filter((each) => each !== undefined);
    const docsStored =
      accepted.length === 0
        ? []
        : await step.run('store-docs-workflows', () =>
            withDatabaseErrorTranslation(() =>
              workflows.store(scope, {
                versionId,
                model: WORKFLOW_MODEL.id,
                accepted,
              }),
            ),
          );

    const mix = await step.run('mix-plan', () =>
      withDatabaseErrorTranslation(async () =>
        scenarios.plan(scope, await workflows.snapshot(scope, versionId), {
          workflowAsks: true,
        }),
      ),
    );
    const writeLine = lineWriter(step, scope);
    const lines = await inChunks(mix.lines, (line) =>
      writeLine(line, versionId),
    );
    await step.run('store-scenarios-mix', async () => {
      const result = await withDatabaseErrorTranslation(async () =>
        scenarios.store(scope, {
          snapshot: await workflows.snapshot(scope, versionId),
          model: scenarioModelId,
          plan: mix,
          asks: lines.flatMap(({ asks }) => asks),
        }),
      );
      for (const { productKey, refusals } of lines)
        for (const refusal of refusals)
          input.reportFailure(
            new AskRefusedError(refusal.kind, {
              ...scope,
              productKey,
              slot: refusal.slot,
              detail: refusal.detail,
            }),
          );
      return result;
    });

    // Gates only for versions with steps; a version with none never asks.
    const gates = [
      ...new Set([
        ...stored.gating,
        ...docsStored.map(({ workflowVersionId }) => workflowVersionId),
        ...(await step.run('awaiting-gates', () =>
          withDatabaseErrorTranslation(() =>
            workflows.awaitingGates(scope, versionId),
          ),
        )),
      ]),
    ];
    if (gates.length > 0)
      await step.sendEvent(
        'send-gates',
        gates.map((workflowVersionId) => ({
          id: `gates-${workflowVersionId}`,
          name: GATES_REQUESTED,
          data: { schemaVersion: 1 as const, ...scope, workflowVersionId },
        })),
      );
    // A version with no steps is in use at once: its asks are due now.
    if (stored.notGated.length > 0)
      await step.sendEvent(
        'send-version-ready',
        stored.notGated.map((workflowVersionId) => ({
          id: `version-ready-${workflowVersionId}`,
          name: WORKFLOW_VERSION_READY,
          data: { schemaVersion: 1 as const, ...scope, workflowVersionId },
        })),
      );

    await step.run('onboarding', () =>
      withDatabaseErrorTranslation(() => workflows.endOnboarding(scope)),
    );
    if (run.personStarted)
      await step.sendEvent(
        'send-setup-finished',
        setupFinishedEvent(scope, { versionId }),
      );
    return {
      kind: 'generated' as const,
      versions:
        stored.gating.length + stored.notGated.length + docsStored.length,
      gates: gates.length,
    };
  }

  /**
   * Moving up: the workflow writer on the record of the
   * first run judged done on a version that is not proven, in recording
   * mode. The version it writes is stored only when code reads its own
   * signals done on that same record, proven by the run; it then takes the
   * gate's proven path. Not proven: nothing is stored, and it is logged.
   */
  async function fromRun(
    step: GenerationStep,
    writing: WorkflowWritingService,
    run: {
      readonly scope: Scope;
      readonly versionId: string;
      readonly workflowId: string;
      readonly runId: string;
    },
  ) {
    const { scope, versionId, runId } = run;
    const planned = await step.run('plan-from-run', () =>
      withDatabaseErrorTranslation(() =>
        writing.runPlan(scope, { workflowId: run.workflowId, runId }),
      ),
    );
    if (planned.kind === 'nothing') return { kind: 'not-written' as const };
    const { pair } = planned;
    const { outcome: last, reasons } = await askWithRetries(
      (n, problems) =>
        step.ai.wrap(
          `workflow-from-run:${runId}:${String(n)}`,
          async (asked: { problems: readonly string[] }) =>
            writeFromRun(
              writing,
              scope,
              versionId,
              pair,
              runId,
              asked.problems,
            ),
          { problems },
        ),
      (each) => (each.kind === 'problems' ? each.problems : []),
    );
    const stored = await step.run('store-from-run', async () => {
      const reason =
        last.kind === 'problems'
          ? reasons.join(' ')
          : last.kind === 'none'
            ? last.reason
            : undefined;
      // What the agent did, and a run that stored no record (handled by
      // name), are logged only, as an attempt's are.
      if (last.kind === 'none' && !last.ours) {
        inngest.logger.warn(
          { workflowId: pair.workflowId, runId, reason: last.reason },
          'A workflow was not written from a run judged done',
        );
        return null;
      }
      if (reason !== undefined) {
        const error = new WorkflowNotWrittenError('run', {
          ...scope,
          workflowId: pair.workflowId,
          runId,
          reason,
        });
        inngest.logger.error(
          { err: error, workflowId: pair.workflowId, runId, reason },
          'A workflow was not written from a run judged done',
        );
        input.reportFailure(error);
        return null;
      }
      if (last.kind !== 'written') return null;
      const outcome = await withDatabaseErrorTranslation(() =>
        writing.storeFromRun(scope, {
          versionId,
          model: WORKFLOW_WRITER_MODEL.id,
          pair,
          runId,
          content: readWorkflowContent(last.content),
        }),
      );
      if (outcome.kind === 'nothing') {
        inngest.logger.info(
          { workflowId: pair.workflowId, runId, reason: outcome.reason },
          'A workflow proven on a run was not stored',
        );
        return null;
      }
      return outcome.versionId;
    });
    if (stored === null) return { kind: 'not-written' as const };
    await step.sendEvent('send-gates', [
      {
        id: `gates-${stored}`,
        name: GATES_REQUESTED,
        data: {
          schemaVersion: 1 as const,
          ...scope,
          workflowVersionId: stored,
        },
      },
    ]);
    return { kind: 'moved-up' as const, workflowVersionId: stored };
  }

  /**
   * One writer question on a run's record. A draft that does not read done
   * by code there is not proven, and is never stored: the version in use
   * already stands on the judge, and moving up exists to replace it with
   * code-read signals.
   */
  async function writeFromRun(
    writing: WorkflowWritingService,
    scope: Scope,
    versionId: string,
    pair: RunPair,
    runId: string,
    problems: readonly string[],
  ): Promise<
    | { readonly kind: 'written'; readonly content: WorkflowContent }
    | { readonly kind: 'problems'; readonly problems: readonly string[] }
    | {
        readonly kind: 'none';
        readonly reason: string;
        /**
         * A failure of ours, reported; not what the agent did (nothing on
         * the surface, no step chosen) or a record never stored, which is
         * handled by name.
         */
        readonly ours: boolean;
      }
  > {
    let evidence;
    try {
      evidence = await writing.runEvidence(scope, versionId, pair, runId);
    } catch (error: unknown) {
      if (error instanceof RecordNotStoredError)
        return { kind: 'none', reason: error.message, ours: false };
      throw error;
    }
    if (evidence.kind === 'none') return evidence;
    const reply = await ask(
      modelsOf(scope).drafting,
      workflowWriterQuestion(
        {
          mode: 'recording',
          job: pair.jobText,
          surface: surfaceWords(pair.surface),
          outcome: pair.outcome,
          events: evidence.events,
          report: [],
          gettingStarted: false,
          problems,
        },
        WORKFLOW_WRITER_MODEL.id,
      ),
    );
    const built = readWriterReply(reply, {
      events: evidence.events,
      surface: pair.surface,
      source: { record: 'run', id: runId },
      writtenFrom: { kind: 'run', runId },
      job: { text: pair.jobText, outcome: pair.outcome },
    });
    if (built.kind === 'problems') return built;
    if (built.kind === 'no_steps')
      return { kind: 'none', reason: 'the writer chose no step', ours: false };
    return readsDoneByCode(evidence.record, built.content)
      ? { kind: 'written', content: built.content }
      : {
          kind: 'none',
          reason:
            "the version written does not read done by code on the run's record",
          ours: true,
        };
  }

  /**
   * One writer question on one attempt: its evidence read inside the step,
   * the answer built by code, then read on the same record.
   */
  async function writeOne(
    writing: WorkflowWritingService,
    scope: Scope,
    versionId: string,
    pair: PlannedPair,
    outcome: string,
    problems: readonly string[],
  ): Promise<
    | {
        readonly kind: 'written';
        readonly written: {
          readonly content: WorkflowContent;
          readonly basis: 'proven' | 'grounded';
          readonly provenAttemptId: string | null;
        };
      }
    | { readonly kind: 'problems'; readonly problems: readonly string[] }
    | {
        readonly kind: 'none';
        readonly reason: string;
        /**
         * A failure of ours, reported; not what the agent did (nothing on
         * the surface, no step chosen) or a record never stored, which is
         * handled by name.
         */
        readonly ours: boolean;
      }
  > {
    if (pair.write.kind !== 'attempt')
      return { kind: 'none', reason: 'not an attempt row', ours: true };
    const attemptId = pair.write.attemptId;
    let evidence;
    try {
      evidence = await writing.evidence(scope, versionId, pair);
    } catch (error: unknown) {
      // The attempt stored no record: nothing to write from, this time.
      if (error instanceof RecordNotStoredError)
        return { kind: 'none', reason: error.message, ours: false };
      throw error;
    }
    if (evidence.kind === 'none') return evidence;
    const reply = await ask(
      modelsOf(scope).drafting,
      workflowWriterQuestion(
        {
          mode: evidence.mode,
          job: pair.jobText,
          surface: surfaceWords(pair.surface),
          outcome,
          events: evidence.events,
          report: evidence.report,
          gettingStarted: pair.gettingStarted,
          problems,
        },
        WORKFLOW_WRITER_MODEL.id,
      ),
    );
    const built = readWriterReply(reply, {
      events: evidence.events,
      surface: pair.surface,
      source: { record: 'attempt', id: attemptId },
      writtenFrom: {
        kind: 'attempt',
        attemptId,
        result: evidence.attemptResult,
      },
      job: { text: pair.jobText, outcome },
    });
    if (built.kind === 'problems') return built;
    if (built.kind === 'no_steps')
      return { kind: 'none', reason: 'the writer chose no step', ours: false };
    const proven =
      evidence.record !== null &&
      readsDoneByCode(evidence.record, built.content);
    return {
      kind: 'written',
      written: proven
        ? {
            content: built.content,
            basis: 'proven',
            provenAttemptId: attemptId,
          }
        : evidence.mode === 'recording'
          ? {
              content: withJudgedResult(built.content),
              basis: 'grounded',
              provenAttemptId: null,
            }
          : {
              content: built.content,
              basis: 'grounded',
              provenAttemptId: null,
            },
    };
  }

  return inngest.createFunction(
    {
      id: 'workflow-generation',
      retries: 4,
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
      triggers: [
        { event: VERSION_PUBLISHED },
        { event: GENERATION_REQUESTED },
        { event: ATTEMPTS_SETTLED },
      ],
      cancelOn: [
        {
          event: ORGANIZATION_RUNS_STOPPED,
          if: 'async.data.orgId == event.data.orgId',
        },
      ],
      onFailure: async ({ event, step }) => {
        const original = event.data.event as { data: unknown };
        const scope = parseScope({ name: '', data: original.data });
        const error = event.data.error as { name?: string };
        // Onboarding shows its retry; a row past generating is left alone.
        await step.run('record-stage-failure', () =>
          withDatabaseErrorTranslation(() =>
            onboarding.recordStageFailure(
              scope,
              'generating',
              error.name === 'SetupGenerationRefusedError'
                ? 'generation_unusable'
                : 'generation_unavailable',
            ),
          ),
        );
      },
    },
    // Every line this run logs is logged inside a step. Inngest calls this
    // handler again for every step it runs, and code between steps runs on
    // each call: a rejected draft logged there was logged up to 33 times for
    // one job (the 2026-11-09 local test). A step's own code runs once.
    async ({ event, step: rawStep }) => {
      const {
        scope,
        versionId: published,
        workflowId,
        workflowVersionId,
        personStarted,
        firstFill,
        settled,
        fromRunId,
      } = parseEvent(event);
      // Every LLM step checks that the organization is still active and the
      // workspace undeleted before spending tokens; an inactive tenant stops
      // cleanly without triggering Inngest retries.
      const step: typeof rawStep = {
        ...rawStep,
        ai: {
          ...rawStep.ai,
          wrap: (async (
            id: string,
            fn: (...args: never[]) => unknown,
            ...args: unknown[]
          ) => {
            const live = await rawStep.run(`live:${id}`, () =>
              withDatabaseErrorTranslation(() => workflows.isLive(scope)),
            );
            if (!live) throw new WorkspaceNotLiveStop();
            return (
              rawStep.ai.wrap as (...callArgs: unknown[]) => Promise<unknown>
            )(id, fn, ...args);
          }) as typeof rawStep.ai.wrap,
        },
      };
      try {
        return await runGeneration();
      } catch (error: unknown) {
        if (error instanceof WorkspaceNotLiveStop) {
          return { kind: 'stopped' as const };
        }
        throw error;
      }

      async function runGeneration() {
        const writeLine = lineWriter(step, scope);
        const versionId =
          published ??
          (await step.run('load', () =>
            withDatabaseErrorTranslation(
              async () => (await workflows.currentVersionId(scope)) ?? null,
            ),
          ));
        // Generation never drafts from an empty vault; the first version starts it.
        if (versionId === null) return { kind: 'no-version' as const };
        // Moving up writes from a run only where workflows are written from
        // records; without discovery nothing reads a run here.
        if (fromRunId !== undefined && workflowId !== undefined)
          return input.writing === undefined
            ? { kind: 'not-written' as const }
            : fromRun(step, input.writing, {
                scope,
                versionId,
                workflowId,
                runId: fromRunId,
              });
        if (input.writing !== undefined)
          return fromAttempts(step, input.writing, {
            scope,
            versionId,
            firstFill,
            settled,
            personStarted,
            ...(workflowId === undefined ? {} : { workflowId }),
          });

        // A step whose saved value changes shape takes a new id: a run in
        // flight across the deploy runs it again rather than replaying a value
        // this code can't read (`plan` held `{ targets, starters }`, and the
        // `draft:` steps a draft with the starter as language and framework).
        const plan = await step.run('plan-workflows', () =>
          withDatabaseErrorTranslation(async () => {
            const planned = await workflows.plan(
              scope,
              versionId,
              workflowId,
              workflowVersionId,
            );
            const starters = starterChoices(await workflows.starters());
            // A top job no draft could name a matchable step for is never
            // asked: each line says which, so what was left undrafted is on
            // record. Logged last, so a retry of a step that failed earlier
            // does not log it twice.
            for (const {
              productKey,
              capabilityKey,
              reason,
            } of planned.undrafted)
              inngest.logger.warn(
                { productKey, capabilityKey, reason },
                'A top job was not drafted',
              );
            return { ...planned, starters };
          }),
        );

        const drafted = await inChunks(
          plan.toDraft,
          async (
            target,
          ): Promise<
            | { kind: 'accepted'; workflow: AcceptedWorkflow }
            | {
                kind: 'rejected';
                capabilityKey: string;
                reasons: readonly string[];
              }
          > => {
            const { outcome, reasons } = await askWithRetries(
              (attempt, problems) =>
                step.ai.wrap(
                  `workflow:${target.productKey}:${target.capabilityKey}:${attempt}`,
                  async (asked: {
                    versionId: string;
                    problems: readonly string[];
                  }) => {
                    const snapshot = await workflows.snapshot(
                      scope,
                      asked.versionId,
                    );
                    return readWorkflowReply(
                      await ask(
                        modelsOf(scope).drafting,
                        workflowQuestion({
                          snapshot,
                          productKey: target.productKey,
                          capabilityKey: target.capabilityKey,
                          starters: plan.starters,
                          problems: asked.problems,
                        }),
                      ),
                      { snapshot, starters: plan.starters },
                    );
                  },
                  { versionId, problems },
                ),
              (each) => (each.kind === 'accepted' ? [] : each.reasons),
            );
            // Read back from step state as JSON: parsed into its types again.
            if (outcome.kind === 'accepted')
              return {
                kind: 'accepted',
                workflow: {
                  target,
                  draft: workflowDraftSchema.parse(outcome.draft),
                  content: parseWorkflowContentV1(outcome.content),
                  productStart: outcome.productStart,
                  browserSetup: outcome.browserSetup,
                },
              };
            return {
              kind: 'rejected',
              capabilityKey: target.capabilityKey,
              reasons,
            };
          },
        );
        const accepted = drafted.flatMap((each) =>
          each.kind === 'accepted' ? [each.workflow] : [],
        );

        const stored = await step.run('store-workflows', async () => {
          const result = await withDatabaseErrorTranslation(() =>
            workflows.store(scope, {
              versionId,
              model: WORKFLOW_MODEL.id,
              accepted,
            }),
          );
          // Not stored: the next generation tries again. Logged
          // once the store succeeded, so a retried store does not log twice.
          for (const each of drafted)
            if (each.kind === 'rejected')
              inngest.logger.warn(
                { capabilityKey: each.capabilityKey, reasons: each.reasons },
                'A workflow draft was rejected after its retries',
              );
          return result;
        });

        // The mix: every created workflow gets scenarios immediately so no
        // workspace is left with 0-scenario "Not tried yet" workflows.
        const mix = await step.run('mix-plan', () =>
          withDatabaseErrorTranslation(async () =>
            scenarios.plan(scope, await workflows.snapshot(scope, versionId), {
              workflowAsks: true,
            }),
          ),
        );
        const lines = await inChunks(mix.lines, (line) =>
          writeLine(line, versionId),
        );

        await step.run('store-scenarios-mix', async () => {
          const result = await withDatabaseErrorTranslation(async () =>
            scenarios.store(scope, {
              snapshot: await workflows.snapshot(scope, versionId),
              model: scenarioModelId,
              plan: mix,
              asks: lines.flatMap(({ asks }) => asks),
            }),
          );
          // Counted once the store succeeded, so a retried store counts once.
          for (const { productKey, refusals } of lines)
            for (const refusal of refusals)
              input.reportFailure(
                new AskRefusedError(refusal.kind, {
                  ...scope,
                  productKey,
                  slot: refusal.slot,
                  detail: refusal.detail,
                }),
              );
          return result;
        });

        // Only once the scenarios are stored: a verdict that makes a version
        // ready sends `workflows/version.ready`, which runs that version's due
        // scenarios, so a gate decided before they exist would run nothing
        // until the schedule's next tick. Every gating version from this vault version
        // is asked for, not only the ones just stored, so a run whose gate send
        // failed for good is made whole by onboarding's retry; the event ids
        // drop a repeat.
        const gates = await step.run('awaiting-gates', () =>
          withDatabaseErrorTranslation(() =>
            workflows.awaitingGates(scope, versionId),
          ),
        );
        if (gates.length > 0)
          await step.sendEvent(
            'send-gates',
            gates.map((workflowVersionId) => ({
              id: `gates-${workflowVersionId}`,
              name: GATES_REQUESTED,
              data: { schemaVersion: 1 as const, ...scope, workflowVersionId },
            })),
          );

        // A finished generation ends onboarding's generating step, whether or
        // not its gates are still running.
        await step.run('onboarding', () =>
          withDatabaseErrorTranslation(() => workflows.endOnboarding(scope)),
        );
        // Last, so a run that fails before here sends nothing and its retry
        // sends once (the user, 2026-11-07).
        if (personStarted)
          await step.sendEvent(
            'send-setup-finished',
            setupFinishedEvent(scope, { versionId }),
          );

        return {
          kind: 'generated' as const,
          versions: stored.length,
          gates: gates.length,
        };
      }
    },
  );
}

/** Either trigger's scope, read from the failed run's original event. */
const failedScopeSchema = z.object({ orgId: z.uuid(), workspaceId: z.uuid() });

function parseScope(event: { name: string; data: unknown }) {
  const parsed = failedScopeSchema.safeParse(event.data);
  if (!parsed.success)
    throw new EventContractError('Workflow generation contract failed', {
      cause: parsed.error,
    });
  return parsed.data;
}

function parseEvent(event: { name: string; data: unknown }): {
  scope: { orgId: string; workspaceId: string };
  versionId: string | undefined;
  workflowId?: string;
  workflowVersionId?: string;
  /** Moving up: the run judged done whose record the workflow is written from. */
  fromRunId?: string;
  /**
   * A person started the research run this generation finishes: the first
   * fill, an Admin's Research again, or onboarding's retry of the first
   * fill's generation (the request that names no workflow).
   */
  personStarted: boolean;
  /** The first publish of a full research run: goals only, no attempt yet. */
  firstFill: boolean;
  /** Discovery's attempts settled: their workflow asks are due. */
  settled: boolean;
} {
  if (event.name === ATTEMPTS_SETTLED) {
    const parsed = attemptsSettledSchema.safeParse(event.data);
    if (!parsed.success)
      throw new EventContractError('Workflow generation contract failed', {
        cause: parsed.error,
      });
    const { orgId, workspaceId, versionId } = parsed.data;
    return {
      scope: { orgId, workspaceId },
      versionId: versionId ?? undefined,
      personStarted: false,
      firstFill: false,
      settled: true,
    };
  }
  if (event.name === VERSION_PUBLISHED) {
    const parsed = versionPublishedSchema.safeParse(event.data);
    if (!parsed.success)
      throw new EventContractError('Workflow generation contract failed', {
        cause: parsed.error,
      });
    const { orgId, workspaceId, versionId, trigger } = parsed.data;
    return {
      scope: { orgId, workspaceId },
      versionId,
      personStarted: trigger === 'first_fill' || trigger === 'admin',
      firstFill: trigger === 'first_fill',
      settled: false,
    };
  }
  const parsed = generationRequestedSchema.safeParse(event.data);
  if (!parsed.success)
    throw new EventContractError('Workflow generation contract failed', {
      cause: parsed.error,
    });
  const { orgId, workspaceId, workflowId, workflowVersionId, fromRunId } =
    parsed.data;
  return {
    scope: { orgId, workspaceId },
    versionId: undefined,
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(workflowVersionId === undefined ? {} : { workflowVersionId }),
    ...(fromRunId === undefined ? {} : { fromRunId }),
    personStarted: workflowId === undefined,
    firstFill: false,
    settled: false,
  };
}

/** A goal as the store keeps it. */
function goalFields(goal: Goal) {
  return { title: goal.title, outcome: goal.outcome, starter: goal.starter };
}
