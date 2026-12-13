import type { DatabaseRuntime } from '@agentrail/db';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createAskAgentrailAnswerFunction } from '../../../../src/inngest/functions/ask-agentrail/answer.js';
import {
  result,
  type ToolHandler,
} from '../../../../src/modules/agent-tools/tool-kit.js';
import {
  CARD_DECIDED,
  QUESTION_SENT,
  answerRequestSchema,
  createAnswerService,
  createCatalogAccess,
  workspaceAccessSchema,
  type AnswerService,
  type ConversationLive,
} from '../../../../src/modules/ask-agentrail/index.js';
import { NO_SPEND_SHOWN } from '../../../../src/modules/ask-agentrail/answer-service.js';
import type { CardFactsReader } from '../../../../src/modules/ask-agentrail/card-facts.js';
import { principalData } from '../../../../src/modules/ask-agentrail/answer-events.js';
import {
  addConversation,
  addEvent,
  eventsAfter,
} from '../../../../src/modules/ask-agentrail/repository.js';
import type {
  AskAgentrailModel,
  Reply,
} from '../../../../src/ports/ask-agentrail-model.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';
import { agentTools } from '../../../../src/modules/agent-tools/catalog.js';

/**
 * The answer job through Inngest's own test engine, on a leased database:
 * what a run saves, and what the next run reads again, are the database's.
 * The model is a fake that answers as the test scripts it.
 */

const USAGE = {
  input_tokens: 1_000,
  output_tokens: 50,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

/** Northwind Coffee, with Priya as an Admin and a conversation she started. */
async function priyasConversation(
  runtime: DatabaseRuntime,
  options: { autoApprove?: boolean } = {},
) {
  const graph = await insertActiveOrganizationGraph(runtime.db, {
    role: 'admin',
    userExternalAuthId: 'external-priya',
    orgExternalAuthId: 'external-northwind',
  });
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const conversation = await addConversation(
    runtime.db,
    scope,
    graph.user.id,
    'Add a Coffee tag',
  );
  const question = await addEvent(runtime.db, scope, conversation.id, {
    kind: 'question',
    payload: {
      text: 'Add a Coffee tag',
      pageContext: { label: 'Tags', path: '/tags' },
      ...(options.autoApprove === true ? { autoApprove: true } : {}),
    },
  });
  const principal = principalData({
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: 'external-priya' },
    authority: { externalAuthUserId: 'external-priya' },
    externalAuthOrgId: 'external-northwind',
    externalAuthSessionId: 'session-priya',
    tokenId: 'token-priya',
    issuedAt: new Date('2026-10-27T00:00:00.000Z'),
    expiresAt: new Date('2026-10-28T00:00:00.000Z'),
  });
  return {
    graph,
    scope,
    conversationId: conversation.id,
    questionId: question.id,
    data: { ...scope, conversationId: conversation.id, principal },
  };
}

function job(
  runtime: DatabaseRuntime,
  model: AskAgentrailModel,
  handlers: Record<string, ToolHandler>,
  cardFacts: CardFactsReader = () =>
    Promise.resolve({ kind: 'facts', facts: {} }),
) {
  const published: string[] = [];
  const live: ConversationLive = {
    text: (_id, piece) => {
      published.push(piece);
      return Promise.resolve();
    },
    status: () => Promise.resolve(),
    saved: () => Promise.resolve(),
  };
  const answers = createAnswerService({
    database: runtime.db,
    model,
    live,
    catalog: createCatalogAccess({
      tools: () => agentTools,
      handlers: () => handlers,
      cardFacts: () => cardFacts,
      docs: {
        list: () => Promise.resolve({ kind: 'page', text: '' }),
        read: () => Promise.resolve({ kind: 'page', text: '' }),
      },
    }),
  });
  const answer = createAskAgentrailAnswerFunction(
    new Inngest({ id: 'ask-agentrail-test', logger: pino({ enabled: false }) }),
    answers,
  );
  /** One run of the job, for one event: a fresh engine keeps no steps. */
  const run = (event: { name: string; data: Record<string, unknown> }) =>
    new InngestTestEngine({ function: answer }).execute({ events: [event] });
  return { run, published, answers };
}

/** The scope and access a step reads, as the job's own steps read them. */
async function stepsOf(
  answers: AnswerService,
  event: { name: string; data: Record<string, unknown> },
) {
  const request = answerRequestSchema.parse(event);
  return {
    scope: await answers.load(request),
    context: workspaceAccessSchema.parse(await answers.accessAs(request)),
  };
}

/** The model every scripted reply is priced as. */
const PRICED_AS = { provider: 'anthropic', model: 'claude-haiku-5-5' } as const;

/** A model that gives each reply in turn. */
function scripted(replies: Reply[]): AskAgentrailModel {
  return {
    ...PRICED_AS,
    streamReply: () => {
      const reply = replies.shift();
      if (!reply) throw new Error('the model was asked once too often');
      return Promise.resolve(reply);
    },
    compact: () => Promise.reject(new Error('no compaction in this test')),
  };
}

describe('the Ask Agentrail answer job', () => {
  // Fails if someone caches the person's access across runs: the run the
  // decision starts would make the change with the role Priya had when she
  // asked, not the one she has now.
  it('ends at a card, and reads the role again when the card is decided', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      const created: unknown[] = [];
      const { run } = job(
        runtime,
        scripted([
          {
            stopped: false,
            content: [
              {
                type: 'tool_use',
                id: 'toolu_create_tag',
                name: 'run_operation',
                input: { name: 'tags_create', input: { name: 'Coffee' } },
              },
            ],
            stopReason: 'tool_use',
            usage: USAGE,
          },
          {
            stopped: false,
            content: [{ type: 'text', text: 'Only an Admin can add tags.' }],
            stopReason: 'end_turn',
            usage: USAGE,
          },
        ]),
        {
          tags_create: (_context, input) => {
            created.push(input);
            return Promise.resolve(result('Created the tag.', input));
          },
        },
      );

      const first = await run({
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: asked.questionId },
      });
      expect(first.error).toBeUndefined();
      const afterFirst = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        asked.questionId,
      );
      expect(afterFirst.map((event) => event.kind)).toEqual([
        'model_reply',
        'approval_card',
      ]);
      const card = afterFirst[1];
      if (card?.kind !== 'approval_card') throw new Error('no card was saved');

      // Priya is made a Member while the card waits, then approves it.
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('id', '=', asked.graph.membership.id)
        .execute();
      const decision = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        { kind: 'decision', payload: { cardId: card.id, approved: true } },
      );

      const second = await run({
        name: CARD_DECIDED,
        data: { ...asked.data, decisionId: decision.id },
      });
      expect(second.error).toBeUndefined();
      expect(created).toEqual([]);
      const afterDecision = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        decision.id,
      );
      expect(afterDecision.map((event) => event.kind)).toEqual([
        'tool_result',
        'model_reply',
        'answer_ended',
        'cost',
      ]);
      expect(afterDecision[0]?.payload).toEqual({
        toolUseId: 'toolu_create_tag',
        ok: false,
        content: 'No operation is named tags_create.',
      });
    });
  });

  // Fails if someone ends the model call's step without saving what had
  // streamed: the person would lose the text they already read.
  it('keeps the text written before Stop', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const asked = await priyasConversation(runtime);
        const written = 'Your last run quit because';
        const model: AskAgentrailModel = {
          ...PRICED_AS,
          async streamReply(_request, { onText, signal }) {
            await onText(written);
            // Sam presses Stop while the reply is still being written.
            await addEvent(runtime.db, asked.scope, asked.conversationId, {
              kind: 'stop',
              payload: { questionId: asked.questionId },
            });
            await new Promise((resolve) => {
              signal.addEventListener('abort', resolve);
            });
            return {
              stopped: true,
              content: [{ type: 'text', text: written }],
              stopReason: null,
              usage: null,
            };
          },
          compact: () =>
            Promise.reject(new Error('no compaction in this test')),
        };
        const { run, published } = job(runtime, model, {});

        const stopped = await run({
          name: QUESTION_SENT,
          data: { ...asked.data, questionId: asked.questionId },
        });

        expect(stopped.error).toBeUndefined();
        expect(published).toEqual([written]);
        const saved = await eventsAfter(
          runtime.db,
          asked.scope,
          asked.conversationId,
          asked.questionId,
        );
        expect(
          saved.map((event) =>
            event.kind === 'model_reply' || event.kind === 'answer_ended'
              ? { kind: event.kind, payload: event.payload }
              : { kind: event.kind },
          ),
        ).toEqual([
          { kind: 'stop' },
          {
            kind: 'model_reply',
            payload: {
              content: [{ type: 'text', text: written }],
              stopReason: null,
              usage: null,
              model: { provider: 'anthropic', name: 'claude-haiku-5-5' },
            },
          },
          {
            kind: 'answer_ended',
            payload: { questionId: asked.questionId, outcome: 'stopped' },
          },
          { kind: 'cost' },
        ]);
      },
      { maxConnections: 2 },
    );
  });
  // Fails if someone deletes the answered-calls guard in runDecidedCard: a
  // retried decided-card step would make the approved change twice.
  it('makes an approved change once when its step is retried', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      const created: unknown[] = [];
      const { answers } = job(runtime, scripted([]), {
        tags_create: (_context, input) => {
          created.push(input);
          return Promise.resolve(result('Created the tag.', input));
        },
      });
      await addEvent(runtime.db, asked.scope, asked.conversationId, {
        kind: 'model_reply',
        payload: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_create_tag',
              name: 'run_operation',
              input: { name: 'tags_create', input: { name: 'Coffee' } },
            },
          ],
          stopReason: 'tool_use',
          usage: USAGE,
        },
      });
      const card = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        {
          kind: 'approval_card',
          payload: {
            toolUseId: 'toolu_create_tag',
            tool: 'tags_create',
            input: { name: 'Coffee' },
          },
        },
      );
      const decision = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        { kind: 'decision', payload: { cardId: card.id, approved: true } },
      );
      const { scope, context } = await stepsOf(answers, {
        name: CARD_DECIDED,
        data: { ...asked.data, decisionId: decision.id },
      });

      await answers.runDecidedCard(scope, context);
      await answers.runDecidedCard(scope, context);

      expect(created).toEqual([{ name: 'Coffee' }]);
      const saved = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        decision.id,
      );
      expect(saved.map((event) => event.kind)).toEqual(['tool_result']);
    });
  });

  const NOT_OFFERED =
    'This scenario does not run on the agent model you named, or that agent model can no longer be launched. Choose one of the agent models it runs on.';
  const SPEND = {
    days: 30,
    pairs: [
      {
        agent: 'codex',
        model: 'gpt-6.1-sol',
        runs: 1,
        pricedRuns: 140,
        perRunUsd: '0.190000',
      },
    ],
  };

  // Fails if someone drops a check on Approve: an Admin taking Codex off the
  // scenario while the card waits would leave the launch to refuse it or
  // start a run Priya no longer expects, and a card that never showed what
  // its run spends would start a paid run.
  it.each([
    { why: 'can no longer start', spend: SPEND, refusal: NOT_OFFERED },
    { why: 'showed no spend', spend: undefined, refusal: NO_SPEND_SHOWN },
  ])(
    'runs nothing, and says why, when an approved run $why',
    async ({ spend, refusal }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const asked = await priyasConversation(runtime);
        const launched: unknown[] = [];
        const { answers } = job(
          runtime,
          scripted([]),
          {
            simulations_run_scenario: (_context, input) => {
              launched.push(input);
              return Promise.resolve(result('Started.', {}));
            },
          },
          () => Promise.resolve({ kind: 'refused', message: NOT_OFFERED }),
        );
        const input = {
          scenarioId: '01900000-0000-7000-8000-0000000000aa',
          agentModelId: '01900000-0000-7000-8000-0000000000cc',
        };
        await addEvent(runtime.db, asked.scope, asked.conversationId, {
          kind: 'model_reply',
          payload: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_run',
                name: 'run_operation',
                input: { name: 'simulations_run_scenario', input },
              },
            ],
            stopReason: 'tool_use',
            usage: USAGE,
          },
        });
        const card = await addEvent(
          runtime.db,
          asked.scope,
          asked.conversationId,
          {
            kind: 'approval_card',
            payload: {
              toolUseId: 'toolu_run',
              tool: 'simulations_run_scenario',
              input,
              ...(spend === undefined ? {} : { spend }),
            },
          },
        );
        const decision = await addEvent(
          runtime.db,
          asked.scope,
          asked.conversationId,
          { kind: 'decision', payload: { cardId: card.id, approved: true } },
        );
        const { scope, context } = await stepsOf(answers, {
          name: CARD_DECIDED,
          data: { ...asked.data, decisionId: decision.id },
        });

        await answers.runDecidedCard(scope, context);

        expect(launched).toEqual([]);
        const saved = await eventsAfter(
          runtime.db,
          asked.scope,
          asked.conversationId,
          decision.id,
        );
        expect(
          saved.map((event) =>
            event.kind === 'tool_result'
              ? [event.payload.ok, event.payload.content]
              : event.kind,
          ),
        ).toEqual([[false, refusal]]);
      });
    },
  );

  // Fails if someone deletes the answered-calls guard in runTools: a retried
  // tools step would run each call again and save a second result for it.
  it('runs each call of a reply once when its step is retried', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      let listed = 0;
      const { answers } = job(runtime, scripted([]), {
        tags_list: () => {
          listed += 1;
          return Promise.resolve(result('No tags yet.', { items: [] }));
        },
      });
      const call = (id: string) => ({
        type: 'tool_use',
        id,
        name: 'run_operation',
        input: { name: 'tags_list', input: {} },
      });
      const reply = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        {
          kind: 'model_reply',
          payload: {
            content: [call('toolu_first'), call('toolu_second')],
            stopReason: 'tool_use',
            usage: USAGE,
          },
        },
      );
      const { scope, context } = await stepsOf(answers, {
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: asked.questionId },
      });
      const saved = {
        replyId: reply.id,
        stopped: false,
        stopReason: 'tool_use',
      };

      await answers.runTools(scope, context, saved);
      await answers.runTools(scope, context, saved);

      expect(listed).toBe(2);
      const results = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        reply.id,
      );
      expect(
        results.map((event) =>
          event.kind === 'tool_result' ? event.payload.toolUseId : event.kind,
        ),
      ).toEqual(['toolu_first', 'toolu_second']);
    });
  });

  // Fails if someone reads a chart's numbers from the whole conversation
  // instead of this answer: a number from an earlier answer, perhaps out of
  // date, would be charted. Also shows a result earlier in the same reply
  // counts.
  it("charts only numbers this answer's results returned", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      const { answers } = job(runtime, scripted([]), {
        tags_list: () =>
          Promise.resolve(
            result('3 statuses.', {
              finished: 181,
              couldnt_start: 49,
              failed: 6,
            }),
          ),
      });
      // The earlier answer read 236 runs.
      await addEvent(runtime.db, asked.scope, asked.conversationId, {
        kind: 'tool_result',
        payload: {
          toolUseId: 'toolu_earlier',
          ok: true,
          summary: '236 simulation runs.',
          content: '236 simulation runs.\n\n{"runs":236}',
        },
      });
      await addEvent(runtime.db, asked.scope, asked.conversationId, {
        kind: 'answer_ended',
        payload: { questionId: asked.questionId, outcome: 'completed' },
      });
      const question = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        {
          kind: 'question',
          payload: {
            text: 'Chart them',
            pageContext: { label: 'Home', path: '/home' },
          },
        },
      );
      const chart = (id: string, values: number[]) => ({
        type: 'tool_use',
        id,
        name: 'show_chart',
        input: {
          kind: 'bar',
          title: 'Runs',
          scope: 'September 2026',
          unit: 'count',
          categories: values.map((_, index) => `Part ${String(index)}`),
          series: [{ label: 'Runs', values }],
        },
      });
      const reply = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        {
          kind: 'model_reply',
          payload: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_read',
                name: 'run_operation',
                input: { name: 'tags_list', input: {} },
              },
              chart('toolu_this_answer', [181, 49, 6]),
              chart('toolu_earlier_answer', [236, 49]),
            ],
            stopReason: 'tool_use',
            usage: USAGE,
          },
        },
      );
      const { scope, context } = await stepsOf(answers, {
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: question.id },
      });

      await answers.runTools(scope, context, {
        replyId: reply.id,
        stopped: false,
        stopReason: 'tool_use',
      });

      const results = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        reply.id,
      );
      expect(
        results.map((event) =>
          event.kind === 'tool_result'
            ? [event.payload.toolUseId, event.payload.ok]
            : event.kind,
        ),
      ).toEqual([
        ['toolu_read', true],
        ['toolu_this_answer', true],
        ['toolu_earlier_answer', false],
      ]);
    });
  });

  // Fails if someone drops the restore of a saved card from runTools: a
  // retried tools step whose card was saved before the task died would send
  // the job on to the model instead of waiting for the person's decision.
  it('still waits at a card saved before its tools step was retried', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      const { answers } = job(runtime, scripted([]), {});
      const reply = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        {
          kind: 'model_reply',
          payload: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_create_tag',
                name: 'run_operation',
                input: { name: 'tags_create', input: { name: 'Coffee' } },
              },
            ],
            stopReason: 'tool_use',
            usage: USAGE,
          },
        },
      );
      // The first attempt saved the card, then died before returning.
      await addEvent(runtime.db, asked.scope, asked.conversationId, {
        kind: 'approval_card',
        payload: {
          toolUseId: 'toolu_create_tag',
          tool: 'tags_create',
          input: { name: 'Coffee' },
        },
      });
      const { scope, context } = await stepsOf(answers, {
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: asked.questionId },
      });

      const outcome = await answers.runTools(scope, context, {
        replyId: reply.id,
        stopped: false,
        stopReason: 'tool_use',
      });

      expect(outcome).toEqual({ kind: 'card' });
      const saved = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        reply.id,
      );
      expect(saved.map((event) => event.kind)).toEqual(['approval_card']);
    });
  });

  // Fails if someone lets auto-approve start a launch with no card, or stops
  // applying it to changes that only save.
  it('with auto-approve on, saves a change at once and still waits at a launch card', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime, { autoApprove: true });
      const created: unknown[] = [];
      const { answers } = job(runtime, scripted([]), {
        tags_create: (_context, input) => {
          created.push(input);
          return Promise.resolve(result('Added tag.', { id: 'tag-1' }));
        },
      });
      const reply = await addEvent(
        runtime.db,
        asked.scope,
        asked.conversationId,
        {
          kind: 'model_reply',
          payload: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_tag',
                name: 'run_operation',
                input: { name: 'tags_create', input: { name: 'Coffee' } },
              },
              {
                type: 'tool_use',
                id: 'toolu_run',
                name: 'run_operation',
                input: {
                  name: 'simulations_run_scenario',
                  input: {
                    scenarioId: '01900000-0000-7000-8000-0000000000aa',
                    agentModelId: '01900000-0000-7000-8000-0000000000cc',
                  },
                },
              },
            ],
            stopReason: 'tool_use',
            usage: USAGE,
          },
        },
      );
      const { scope, context } = await stepsOf(answers, {
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: asked.questionId },
      });

      const outcome = await answers.runTools(scope, context, {
        replyId: reply.id,
        stopped: false,
        stopReason: 'tool_use',
      });

      expect(outcome).toEqual({ kind: 'card' });
      expect(created).toEqual([{ name: 'Coffee' }]);
      const saved = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        reply.id,
      );
      expect(
        saved.map((event) =>
          event.kind === 'tool_result'
            ? [event.kind, event.payload.change?.tool]
            : event.kind === 'approval_card'
              ? [event.kind, event.payload.tool]
              : [event.kind],
        ),
      ).toEqual([
        ['tool_result', 'tags_create'],
        ['approval_card', 'simulations_run_scenario'],
      ]);
    });
  });

  // Fails if someone removes the stop check from runTools: a Stop pressed
  // after the reply was saved would still run every call the reply asked for.
  it('runs no call of a reply after Stop', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      let listed = 0;
      const { run } = job(
        runtime,
        {
          ...PRICED_AS,
          streamReply: async () => {
            const reply: Reply = {
              stopped: false,
              content: [
                {
                  type: 'tool_use',
                  id: 'toolu_list',
                  name: 'run_operation',
                  input: { name: 'tags_list', input: {} },
                },
              ],
              stopReason: 'tool_use',
              usage: USAGE,
            };
            // Priya presses Stop as the reply finishes: it is saved whole.
            await addEvent(runtime.db, asked.scope, asked.conversationId, {
              kind: 'stop',
              payload: { questionId: asked.questionId },
            });
            return reply;
          },
          compact: () =>
            Promise.reject(new Error('no compaction in this test')),
        },
        {
          tags_list: () => {
            listed += 1;
            return Promise.resolve(result('No tags yet.', { items: [] }));
          },
        },
      );

      const stopped = await run({
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: asked.questionId },
      });

      expect(stopped.error).toBeUndefined();
      expect(listed).toBe(0);
      const saved = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        asked.questionId,
      );
      expect(
        saved.map((event) =>
          event.kind === 'answer_ended'
            ? { kind: event.kind, outcome: event.payload.outcome }
            : { kind: event.kind },
        ),
      ).toEqual([
        { kind: 'stop' },
        { kind: 'model_reply' },
        { kind: 'answer_ended', outcome: 'stopped' },
        { kind: 'cost' },
      ]);
    });
  });

  // Fails if someone drops the cost from fail: a failed answer's model calls
  // were paid for, and nothing else would record them.
  it('records the cost of an answer that failed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      const { answers } = job(runtime, scripted([]), {});
      await addEvent(runtime.db, asked.scope, asked.conversationId, {
        kind: 'model_reply',
        payload: {
          content: [{ type: 'text', text: 'Looking.' }],
          stopReason: 'tool_use',
          usage: USAGE,
        },
      });

      await answers.fail(
        answerRequestSchema.parse({
          name: QUESTION_SENT,
          data: { ...asked.data, questionId: asked.questionId },
        }),
      );

      const saved = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        asked.questionId,
      );
      expect(saved.map((event) => event.kind)).toEqual([
        'model_reply',
        'answer_ended',
        'cost',
      ]);
      expect(saved[2]?.payload).toMatchObject({
        questionId: asked.questionId,
        inputTokens: 1_000,
        outputTokens: 50,
      });
    });
  });

  // Fails if someone removes the ended-already check from end: a retried
  // end step would end the answer twice and count its cost twice.
  it('ends an answer once when its end step is retried', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = await priyasConversation(runtime);
      const { answers } = job(runtime, scripted([]), {});
      await addEvent(runtime.db, asked.scope, asked.conversationId, {
        kind: 'model_reply',
        payload: {
          content: [{ type: 'text', text: 'Added.' }],
          stopReason: 'end_turn',
          usage: USAGE,
        },
      });
      const { scope } = await stepsOf(answers, {
        name: QUESTION_SENT,
        data: { ...asked.data, questionId: asked.questionId },
      });

      await answers.end(scope, 'completed');
      await answers.end(scope, 'completed');

      const saved = await eventsAfter(
        runtime.db,
        asked.scope,
        asked.conversationId,
        asked.questionId,
      );
      expect(saved.map((event) => event.kind)).toEqual([
        'model_reply',
        'answer_ended',
        'cost',
      ]);
    });
  });
});
