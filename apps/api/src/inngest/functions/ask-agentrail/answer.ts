import type { Inngest } from 'inngest';

import type { AgentrailDocsUnreachableError } from '../../../adapters/agentrail-docs/docs-adapter.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  CARD_DECIDED,
  QUESTION_SENT,
  answerRequestSchema,
  workspaceAccessSchema,
  type AnswerService,
} from '../../../modules/ask-agentrail/index.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * Docs the answer could not read. The chat answers without them, and asking
 * again within the answer cannot help, so each one is logged and reported.
 */
export function reportUnreachableDocs(inngest: Inngest, telemetry: Telemetry) {
  return (error: AgentrailDocsUnreachableError) => {
    inngest.logger.error(
      { err: error },
      'Ask Agentrail could not read the docs',
    );
    reportException(telemetry, error);
  };
}

/**
 * Writes one answer: load, check the person's access again, then
 * model call and tool round in turn, each its own step, until the model
 * answers without asking for a tool. A change ends the run at its card; the
 * decision starts the next run, which reads the role again.
 *
 * One run at a time per conversation, so two runs never write at once; the
 * ask route refuses a new question while an answer is written, so a question
 * never lands among an answer's events. Retries cover a task that dies mid-step; a
 * model failure its adapter's own retries did not fix is `AnswerReplyFailedError`,
 * which Inngest does not retry. A run that fails for good is reported by the
 * failed-job reporter, and `onFailure` ends the answer failed, with Retry.
 */
export function createAskAgentrailAnswerFunction(
  inngest: Inngest,
  answers: AnswerService,
) {
  return inngest.createFunction(
    {
      id: 'ask-agentrail-answer',
      retries: 2,
      concurrency: [{ limit: 1, key: 'event.data.conversationId' }],
      triggers: [{ event: QUESTION_SENT }, { event: CARD_DECIDED }],
      onFailure: async ({ event, step }) => {
        const parsed = answerRequestSchema.safeParse(event.data.event);
        if (!parsed.success) {
          throw new EventContractError(
            'An Ask Agentrail answer failed for an event that names no question',
            { cause: parsed.error },
          );
        }
        await step.run('record-failure', () =>
          withDatabaseErrorTranslation(() => answers.fail(parsed.data)),
        );
      },
    },
    async ({ event, step }) => {
      const parsed = answerRequestSchema.safeParse({
        name: event.name,
        data: event.data,
      });
      if (!parsed.success) {
        throw new EventContractError('Ask Agentrail answer contract failed', {
          cause: parsed.error,
        });
      }
      const request = parsed.data;
      const run = <T>(id: string, work: () => Promise<T>) =>
        step.run(id, () => withDatabaseErrorTranslation(work));

      const scope = await run('load', () => answers.load(request));
      // A step's result is stored as JSON; the access is read back typed.
      const context = workspaceAccessSchema.parse(
        await run('access', () => answers.accessAs(request)),
      );
      if (request.name === CARD_DECIDED)
        await run('decided-card', () => answers.runDecidedCard(scope, context));
      if (await run('compact?', () => answers.needsCompaction(scope))) {
        if (await run('stopped-compact', () => answers.stopRequested(scope)))
          return run('end', () => answers.end(scope, 'stopped'));
        await run('compact', () => answers.compact(scope, context));
      }
      for (let call = 1; ; call += 1) {
        if (
          await run(`stopped-${String(call)}`, () =>
            answers.stopRequested(scope),
          )
        )
          return run('end', () => answers.end(scope, 'stopped'));
        const reply = await run(`model-${String(call)}`, () =>
          answers.modelCall(scope, context),
        );
        if (reply.stopped)
          return run('end', () => answers.end(scope, 'stopped'));
        if (reply.stopReason !== 'tool_use')
          return run('end', () => answers.end(scope, 'completed'));
        const outcome = await run(`tools-${String(call)}`, () =>
          answers.runTools(scope, context, reply),
        );
        // The decision starts a new run.
        if (outcome.kind === 'card') return;
        if (outcome.kind === 'exhausted')
          return run('end', () => answers.end(scope, 'completed'));
      }
    },
  );
}
