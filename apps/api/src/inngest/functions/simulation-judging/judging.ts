import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { InvariantViolationError } from '../../../errors/index.js';
import {
  RUN_JUDGED,
  RUN_JUDGING_REQUESTED,
  runJudgingRequestedSchema,
} from '../../../modules/simulation-judging/judging-events.js';
import type {
  JudgingRequest,
  SimulationJudgingService,
} from '../../../modules/simulation-judging/judging-service.js';
import {
  JUDGING_FAILED_ON_OUR_SIDE,
  JUDGING_NOT_SET_UP,
  reasonAgainstAfter,
  type AnsweredQuestion,
  type PlannedQuestion,
} from '../../../modules/simulation-judging/questions.js';
import { claimedOutcomeAfter } from '../../../modules/simulation-judging/done-judgement.js';
import {
  SIMULATION_TEST_RUN_SETTLED,
  type SimulationTestRunSettled,
} from '../../../modules/simulation-tests/events.js';
import type { Telemetry } from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';
import { UNLISTED_PRODUCT_CHOSEN } from '../brand-vaults/run-feedback.js';
import {
  noteJudgingFailure,
  type JudgingJob,
} from './provider-failure-report.js';

/**
 * Judges one run: start the pass, read the record and compute its facts,
 * ask each question in a step of its own -- the reason against once the
 * final choice is back, since it waits on it -- then write everything in one
 * transaction. Only after the write commits does it tell others: the Brand
 * Vault, when the final choice is a product the stamped version lacks, and
 * the gates, when the run is a gate run.
 *
 * Each question is its own step, retried alone: a rate limit, a 5xx or a
 * dropped connection throws, and Inngest asks that one question again. A
 * failure no retry can fix comes back as that question's judging failure,
 * logged and reported first.
 *
 * At most four runs at once, one per workspace, as onboarding generation.
 * A run that fails for good -- retries spent, a missing key, a process that
 * died on every attempt -- is reported by the failed-job reporter and reaches
 * `onFailure`, which ends the pass failed in the members' sentence and
 * records every question it meant to ask as judging failed.
 */
export function createSimulationJudgingFunction(
  inngest: Inngest,
  service: SimulationJudgingService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'simulation-judging',
      retries: 4,
      concurrency: [{ limit: 4 }, { limit: 1, key: 'event.data.workspaceId' }],
      triggers: [{ event: RUN_JUDGING_REQUESTED }],
      onFailure: async ({ event, error, step }) => {
        const parsed = runJudgingRequestedSchema.safeParse(
          event.data.event.data,
        );
        if (!parsed.success) {
          throw new EventContractError(
            'Simulation judging failed for an event that names no run',
            {
              cause: parsed.error,
            },
          );
        }
        const testId = await step.run('record-failure', () =>
          withDatabaseErrorTranslation(() =>
            service.fail(
              requestOf(parsed.data),
              failureCauseOf(error),
              error.name === 'ModelProviderError'
                ? 'provider_error'
                : 'internal_error',
            ),
          ),
        );
        // A test run whose judging failed for good counts on neither side;
        // its test is worked out without waiting for it.
        if (testId !== null) {
          const data: SimulationTestRunSettled = {
            schemaVersion: 1,
            orgId: parsed.data.orgId,
            workspaceId: parsed.data.workspaceId,
            runId: parsed.data.runId,
            testId,
          };
          await step.sendEvent('send-test-run-settled', {
            name: SIMULATION_TEST_RUN_SETTLED,
            data,
          });
        }
      },
    },
    async ({ event, step }) => {
      const parsed = runJudgingRequestedSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError('Simulation judging contract failed', {
          cause: parsed.error,
        });
      }
      const request = requestOf(parsed.data);
      const job: JudgingJob = {
        logger: inngest.logger,
        telemetry,
      };

      const sendTestRunSettled = async (testId: string) => {
        const data: SimulationTestRunSettled = {
          schemaVersion: 1,
          orgId: request.orgId,
          workspaceId: request.workspaceId,
          runId: request.runId,
          testId,
        };
        await step.sendEvent('send-test-run-settled', {
          name: SIMULATION_TEST_RUN_SETTLED,
          data,
        });
      };

      const started = await step.run('start', async () => {
        const outcome = await withDatabaseErrorTranslation(() =>
          service.start(request),
        );
        if (outcome.kind !== 'no_record') return outcome;
        noteJudgingFailure(outcome.failure, job);
        return {
          kind: outcome.kind,
          passId: outcome.passId,
          settledTestId: outcome.settledTestId,
        };
      });
      if (started.kind !== 'started') {
        if (started.settledTestId !== null)
          await sendTestRunSettled(started.settledTestId);
        return started;
      }

      const planned = await step.run('facts', async () => {
        const outcome = await withDatabaseErrorTranslation(() =>
          service.plan(request, started.passId),
        );
        if (outcome.kind === 'no_record') {
          noteJudgingFailure(outcome.failure, job);
          return { kind: outcome.kind };
        }
        return { kind: outcome.kind, plan: outcome.plan };
      });
      if (planned.kind === 'no_record') {
        if (started.testId !== null) await sendTestRunSettled(started.testId);
        return planned;
      }
      const plan = planned.plan;

      // A missing key throws `JudgingConfigurationError`, which Inngest does
      // not retry: `onFailure` ends the pass.
      const answerOf = async (
        question: PlannedQuestion,
      ): Promise<AnsweredQuestion> => {
        const outcome = await step.run(`ask:${question.key}`, () =>
          service.ask(
            request,
            question,
            (error) => {
              noteJudgingFailure(error, job);
            },
            started.passId,
          ),
        );
        return {
          kind: question.question.kind,
          subject: question.subject,
          outcome,
        };
      };
      const answers: AnsweredQuestion[] = await Promise.all(
        plan.questions.map(answerOf),
      );
      const after = reasonAgainstAfter(
        plan.reasonAgainst,
        answers.find((one) => one.kind === 'final_choice'),
      );
      answers.push(
        ...after.failed,
        ...(await Promise.all(after.ask.map(answerOf))),
      );
      // The claimed outcome waits on the done judgement: it is asked only
      // when the outcome that answer gives is not done.
      if (plan.doneJudgement !== null && plan.facts.experience !== null) {
        const claimed = claimedOutcomeAfter({
          candidate: plan.claimedAfter,
          plan: plan.doneJudgement,
          experience: plan.facts.experience,
          answers,
        });
        answers.push(
          ...claimed.failed,
          ...(await Promise.all(claimed.ask.map(answerOf))),
        );
      }

      const classify = service.classifyPassPhases;
      const phases =
        classify === undefined
          ? undefined
          : await step.run('classify-phases', async () => {
              try {
                return await withDatabaseErrorTranslation(() =>
                  classify(request, started.passId),
                );
              } catch (error: unknown) {
                // The phase classifier is auxiliary. Report its failure here
                // and let the regular judgment publish the other results.
                noteJudgingFailure(
                  error instanceof Error
                    ? error
                    : new InvariantViolationError(
                        'Phase classification failed',
                        {
                          cause: error,
                        },
                      ),
                  job,
                );
                return {
                  kind: 'failed' as const,
                  cause: 'The phase classifier could not complete.',
                };
              }
            });
      const written = await step.run('write', async () => {
        const outcome = await withDatabaseErrorTranslation(() =>
          service.write(request, plan, answers, phases),
        );
        for (const failure of outcome.failures)
          noteJudgingFailure(failure, job);
        return {
          runJudged: outcome.runJudged,
          unlistedChosen: outcome.unlistedChosen,
        };
      });
      if (written.runJudged === null) return { kind: 'superseded' as const };
      if (written.unlistedChosen !== null) {
        await step.sendEvent('send-unlisted-product-chosen', {
          name: UNLISTED_PRODUCT_CHOSEN,
          data: {
            schemaVersion: 1,
            orgId: request.orgId,
            workspaceId: request.workspaceId,
            runId: request.runId,
            ...written.unlistedChosen,
          },
        });
      }
      await step.sendEvent('send-run-judged', {
        name: RUN_JUDGED,
        data: written.runJudged,
      });
      return { kind: 'judged' as const, questions: answers.length };
    },
  );
}

function requestOf(data: {
  orgId: string;
  workspaceId: string;
  runId: string;
  trigger: JudgingRequest['trigger'];
  kinds?: JudgingRequest['kinds'];
  vaultVersionId?: string | undefined;
}): JudgingRequest {
  return {
    orgId: data.orgId,
    workspaceId: data.workspaceId,
    runId: data.runId,
    trigger: data.trigger,
    ...(data.kinds === undefined ? {} : { kinds: data.kinds }),
    ...(data.vaultVersionId === undefined
      ? {}
      : { vaultVersionId: data.vaultVersionId }),
  };
}

/**
 * The sentence a run's judging failure shows members, from the error that
 * ended the job: a missing key, or anything else -- a provider that kept
 * failing, our own failure. The error's text -- keys, ids, queries -- never
 * leaves our logs and Sentry, where the failed-job reporter sends it whole.
 * By name: the failure handler receives the error serialized.
 */
export function failureCauseOf(error: { readonly name: string }): string {
  return error.name === 'JudgingConfigurationError'
    ? JUDGING_NOT_SET_UP
    : JUDGING_FAILED_ON_OUR_SIDE;
}
