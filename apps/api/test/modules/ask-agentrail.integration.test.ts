import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import {
  addConversation,
  addEvent,
  eventsAfter,
  questionCounts,
} from '../../src/modules/ask-agentrail/repository.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

/**
 * Ask Agentrail's routes against a real database: the per-person lock and
 * the limit count, the owner filter, and the one decision a card takes are
 * PostgreSQL's to keep. No answer is written: the events the routes send go
 * to a fetch that answers as Inngest does, and nothing runs them.
 */

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
  askAgentrail: {
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    apiKey: 'unused',
  },
};

function configWithoutAnswering(): ApiConfig {
  const withoutAnswering = { ...config };
  delete withoutAnswering.askAgentrail;
  return withoutAnswering;
}

/** A read of a conversation's events, as the test reads it. */
interface EventsPage {
  items: { kind: string; text?: string }[];
  lastEventId: string | null;
  more: boolean;
}

const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const QUESTION = {
  text: 'Why did the last run fail?',
  pageContext: { label: 'Home', path: '/home' },
  timeZone: 'Asia/Kolkata',
};

function principal(person: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: person.externalAuthUserId },
    authority: { externalAuthUserId: person.externalAuthUserId },
    externalAuthOrgId: person.externalAuthOrgId,
    externalAuthSessionId: 'session-ask-agentrail-test',
    tokenId: 'token-ask-agentrail-test',
    issuedAt: new Date('2026-10-27T00:00:00.000Z'),
    expiresAt: new Date('2026-10-28T00:00:00.000Z'),
  };
}

/** Answers an event send and a realtime token as Inngest does. */
const inngestFetch: typeof fetch = (input) => {
  const url = input instanceof Request ? input.url : String(input);
  return Promise.resolve(
    Response.json(
      url.includes('/v1/realtime/token')
        ? { jwt: 'realtime-token' }
        : { ids: ['event'], status: 200 },
    ),
  );
};

/** Northwind Coffee: Priya (Admin) and Sam (Member) in one workspace. */
async function northwind(runtime: DatabaseRuntime, answering = true) {
  const graph = await insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: 'external-priya',
    orgExternalAuthId: 'external-northwind',
  });
  const sam = await userBuilder({ externalAuthId: 'external-sam' }).insert(
    runtime.db,
  );
  await membershipBuilder({
    orgId: graph.organization.id,
    userId: sam.id,
    role: 'member',
  }).insert(runtime.db);
  let current = 'external-priya';
  const app = await buildApp({
    config: answering ? config : configWithoutAnswering(),
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient: new Inngest({
      id: 'argus-api',
      isDev: true,
      fetch: inngestFetch,
    }),
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () =>
          Promise.resolve(
            principal({
              externalAuthUserId: current,
              externalAuthOrgId: 'external-northwind',
            }),
          ),
      },
      externalAuth: createExternalAuthStub(),
    },
  });
  const base = `/v1/workspaces/${graph.workspace.id}/ask-agentrail/conversations`;
  return {
    app,
    base,
    graph,
    scope: { orgId: graph.organization.id, workspaceId: graph.workspace.id },
    as(this: void, person: 'priya' | 'sam') {
      current = person === 'priya' ? 'external-priya' : 'external-sam';
    },
  };
}

describe('Ask Agentrail', () => {
  // Fails if route registration depends on model configuration, ownership is
  // removed, or an unavailable question/card writes an event before refusing.
  it('keeps owned saved conversations readable without an answer runtime and refuses execution before writes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope, graph, as } = await northwind(runtime, false);
      try {
        const conversation = await addConversation(
          runtime.db,
          scope,
          graph.user.id,
          'Northwind saved question',
        );
        const question = await addEvent(runtime.db, scope, conversation.id, {
          kind: 'question',
          payload: { text: QUESTION.text, pageContext: QUESTION.pageContext },
        });
        const savedCard = await addEvent(runtime.db, scope, conversation.id, {
          kind: 'approval_card',
          payload: {
            toolUseId: 'toolu_northwind_tag',
            tool: 'tags_create',
            input: { name: 'Northwind' },
          },
        });
        const before = await eventsAfter(
          runtime.db,
          scope,
          conversation.id,
          undefined,
          100,
        );
        const list = await app.inject({
          method: 'GET',
          url: base,
          headers: AUTHORIZATION,
        });
        expect(list.statusCode).toBe(200);
        expect(list.json()).toMatchObject({
          items: [{ id: conversation.id, title: 'Northwind saved question' }],
          availability: { available: false },
        });
        expect(
          list.json<{ availability: { reason: string } }>().availability.reason,
        ).toContain('saved conversations');
        const read = await app.inject({
          method: 'GET',
          url: `${base}/${conversation.id}/events`,
          headers: AUTHORIZATION,
        });
        expect(read.statusCode).toBe(200);
        expect(read.json<EventsPage>().items).toContainEqual(
          expect.objectContaining({ kind: 'question', text: QUESTION.text }),
        );
        for (const url of [base, `${base}/${conversation.id}/questions`]) {
          const refused = await app.inject({
            method: 'POST',
            url,
            headers: AUTHORIZATION,
            payload: QUESTION,
          });
          expect(refused.statusCode).toBe(503);
          expect(refused.json()).toMatchObject({
            code: 'ASK_AGENTRAIL_UNAVAILABLE',
          });
        }
        const card = await app.inject({
          method: 'POST',
          url: `${base}/${conversation.id}/cards/${savedCard.id}/decision`,
          headers: AUTHORIZATION,
          payload: { approved: true },
        });
        expect(card.statusCode).toBe(503);
        const token = await app.inject({
          method: 'POST',
          url: `${base}/${conversation.id}/realtime-token`,
          headers: AUTHORIZATION,
        });
        expect(token.statusCode).toBe(503);
        expect(
          await eventsAfter(runtime.db, scope, conversation.id, undefined, 100),
        ).toEqual(before);
        as('sam');
        const otherList = await app.inject({
          method: 'GET',
          url: base,
          headers: AUTHORIZATION,
        });
        expect(otherList.json()).toMatchObject({ items: [] });
        const otherRead = await app.inject({
          method: 'GET',
          url: `${base}/${conversation.id}/events`,
          headers: AUTHORIZATION,
        });
        expect(otherRead.statusCode).toBe(404);
        const otherAsk = await app.inject({
          method: 'POST',
          url: `${base}/${conversation.id}/questions`,
          headers: AUTHORIZATION,
          payload: QUESTION,
        });
        expect(otherAsk.statusCode).toBe(404);
        as('priya');
        const stopped = await app.inject({
          method: 'POST',
          url: `${base}/${conversation.id}/stop`,
          headers: AUTHORIZATION,
        });
        expect(stopped.statusCode).toBe(201);
        const ended = await addEvent(runtime.db, scope, conversation.id, {
          kind: 'answer_ended',
          payload: { questionId: question.id, outcome: 'stopped' },
        });
        const rated = await app.inject({
          method: 'POST',
          url: `${base}/${conversation.id}/answers/${ended.id}/rating`,
          headers: AUTHORIZATION,
          payload: { value: 'up' },
        });
        expect(rated.statusCode).toBe(201);
        const deleted = await app.inject({
          method: 'DELETE',
          url: `${base}/${conversation.id}`,
          headers: AUTHORIZATION,
        });
        expect(deleted.statusCode).toBe(200);
        const hidden = await app.inject({
          method: 'GET',
          url: `${base}/${conversation.id}/events`,
          headers: AUTHORIZATION,
        });
        expect(hidden.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone removes the per-person lock (two sends both count four
  // and both save) or counts the wrong window.
  it('takes 5 questions a minute and 30 a day, however many are sent at once', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const { app, base, scope } = await northwind(runtime);

        // Six sent at the same instant: the lock makes them count in turn.
        const sends = await Promise.all(
          Array.from({ length: 6 }, () =>
            app.inject({
              method: 'POST',
              url: base,
              headers: AUTHORIZATION,
              payload: QUESTION,
            }),
          ),
        );
        const statuses = sends.map((send) => send.statusCode).sort();
        expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
        const refused = sends.find((send) => send.statusCode === 429);
        expect(refused?.json()).toMatchObject({
          code: 'ASK_LIMIT_REACHED',
          message: expect.stringMatching(
            /^You've asked 5 questions in the last minute\. You can ask again at \d{1,2}:\d{2} (AM|PM)\.$/,
          ) as unknown,
        });

        // Questions older than a minute count toward the day only.
        const conversationId = sends
          .find((send) => send.statusCode === 201)
          ?.json<{ conversation: { id: string } }>().conversation.id;
        if (conversationId === undefined) throw new Error('nothing was asked');
        await runtime.db
          .updateTable('conversation_events')
          .set({ created_at: new Date(Date.now() - 61_000) })
          .where('conversation_id', '=', conversationId)
          .execute();
        const [first] = await eventsAfter(
          runtime.db,
          scope,
          conversationId,
          undefined,
        );
        if (!first) throw new Error('nothing was saved');
        await addEvent(runtime.db, scope, conversationId, {
          kind: 'answer_ended',
          payload: { questionId: first.id, outcome: 'completed' },
        });
        const afterAMinute = await app.inject({
          method: 'POST',
          url: `${base}/${conversationId}/questions`,
          headers: AUTHORIZATION,
          payload: QUESTION,
        });
        expect(afterAMinute.statusCode, afterAMinute.body).toBe(201);

        // Thirty since 00:00 UTC: refused until the next UTC day, said in
        // the person's own time.
        const now = new Date();
        const dayStart = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
        );
        for (let index = 0; index < 24; index += 1) {
          await addEvent(runtime.db, scope, conversationId, {
            kind: 'question',
            payload: { text: 'Earlier', pageContext: QUESTION.pageContext },
          });
        }
        await runtime.db
          .updateTable('conversation_events')
          .set({ created_at: dayStart })
          .where('conversation_id', '=', conversationId)
          .execute();
        const thirtyFirst = await app.inject({
          method: 'POST',
          url: base,
          headers: AUTHORIZATION,
          payload: QUESTION,
        });
        expect(thirtyFirst.statusCode).toBe(429);
        expect(thirtyFirst.json()).toMatchObject({
          code: 'ASK_LIMIT_REACHED',
          message:
            "You've asked 30 questions today. You can ask again at 5:30 AM.",
        });
        await app.close();
      },
      { maxConnections: 8 },
    );
  });

  // Fails if someone drops the owner filter from a conversation read: Sam
  // would read Priya's conversation, or subscribe to its live answer.
  it("never shows one person's conversation to another, Admins included", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const chat = await northwind(runtime);
      const { app, base } = chat;
      chat.as('priya');
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      expect(asked.statusCode, asked.body).toBe(201);
      const id = asked.json<{ conversation: { id: string } }>().conversation.id;

      const own = await app.inject({
        method: 'GET',
        url: `${base}/${id}/events`,
        headers: AUTHORIZATION,
      });
      expect(own.statusCode, own.body).toBe(200);
      const ownToken = await app.inject({
        method: 'POST',
        url: `${base}/${id}/realtime-token`,
        headers: AUTHORIZATION,
      });
      expect(ownToken.json()).toEqual({ token: 'realtime-token' });

      chat.as('sam');
      for (const request of [
        { method: 'GET', url: `${base}/${id}/events` },
        { method: 'POST', url: `${base}/${id}/realtime-token` },
      ] as const) {
        const read = await app.inject({ ...request, headers: AUTHORIZATION });
        expect(read.statusCode, request.url).toBe(404);
        expect(read.json()).toMatchObject({
          message:
            'This conversation does not exist or you do not have access to it.',
        });
      }
      const list = await app.inject({
        method: 'GET',
        url: base,
        headers: AUTHORIZATION,
      });
      expect(list.json()).toEqual({
        items: [],
        nextCursor: null,
        availability: { available: true },
      });
      await app.close();
    });
  });

  // Fails if someone drops the one-decision-per-card index or its entry in
  // CONSTRAINT_CONFLICTS: a second click would run the change again, or
  // answer as our failure.
  it('decides a card once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const id = asked.json<{ conversation: { id: string } }>().conversation.id;
      const card = await addEvent(runtime.db, scope, id, {
        kind: 'approval_card',
        payload: {
          toolUseId: 'toolu_create_tag',
          tool: 'tags_create',
          input: { name: 'Coffee' },
        },
      });

      const decide = () =>
        app.inject({
          method: 'POST',
          url: `${base}/${id}/cards/${card.id}/decision`,
          headers: AUTHORIZATION,
          payload: { approved: true },
        });
      const first = await decide();
      expect(first.statusCode, first.body).toBe(201);
      const second = await decide();
      expect(second.statusCode, second.body).toBe(409);
      expect(second.json()).toMatchObject({
        code: 'CARD_ALREADY_DECIDED',
        message: 'This card was already decided.',
      });
      await app.close();
    });
  });
  // Fails if someone reads a run-now card's outcome only from a card in the
  // same read: the read after Approve brings the result without the card, so
  // Sam's approved card would never follow its run.
  it('gives an approved run-now card its run on the read after Approve', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const id = asked.json<{ conversation: { id: string } }>().conversation.id;
      const card = await addEvent(runtime.db, scope, id, {
        kind: 'approval_card',
        payload: {
          toolUseId: 'toolu_run',
          tool: 'simulations_run_scenario',
          input: {
            scenarioId: '01900000-0000-7000-8000-0000000000aa',
            agentModelId: '01900000-0000-7000-8000-0000000000cc',
          },
          spend: {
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
          },
        },
      });
      const held = await app.inject({
        method: 'GET',
        url: `${base}/${id}/events`,
        headers: AUTHORIZATION,
      });
      const { lastEventId } = held.json<EventsPage>();
      await addEvent(runtime.db, scope, id, {
        kind: 'decision',
        payload: { cardId: card.id, approved: true },
      });
      const run = '01900000-0000-7000-8000-0000000000dd';
      await addEvent(runtime.db, scope, id, {
        kind: 'tool_result',
        payload: {
          toolUseId: 'toolu_run',
          ok: true,
          content: `Started 1 run. Follow it with simulations_get_run.\n\n${JSON.stringify(
            {
              runs: [
                {
                  id: run,
                  agentModelId: '01900000-0000-7000-8000-0000000000cc',
                  agent: 'codex',
                  model: 'gpt-6.1-sol',
                },
              ],
            },
          )}`,
        },
      });

      const next = await app.inject({
        method: 'GET',
        url: `${base}/${id}/events?after=${String(lastEventId)}`,
        headers: AUTHORIZATION,
      });
      expect(next.statusCode, next.body).toBe(200);
      expect(next.json<EventsPage>().items).toContainEqual({
        kind: 'card_run',
        cardId: card.id,
        run: { kind: 'started', id: run },
      });
      await app.close();
    });
  });

  // Fails if someone removes the answer-in-progress check from the ask
  // route: the second question's events would land among the first answer's,
  // and the model would refuse that history on every later call.
  it('refuses a second question while an answer is written', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const id = asked.json<{ conversation: { id: string } }>().conversation.id;

      const second = await app.inject({
        method: 'POST',
        url: `${base}/${id}/questions`,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });

      expect(second.statusCode, second.body).toBe(409);
      expect(second.json()).toMatchObject({
        code: 'CONFLICT',
        message:
          'An answer is still being written in this conversation. Wait for it, or press Stop.',
      });
      const saved = await eventsAfter(runtime.db, scope, id, undefined);
      expect(saved.map((event) => event.kind)).toEqual(['question']);
      await app.close();
    });
  });

  // Fails if someone drops the cost from the ask route's card rejection: the
  // answer left at the card never runs again, so its paid calls would go
  // unrecorded.
  it('records the cost of an answer left at a card that a new question rejects', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const { conversation, question } = asked.json<{
        conversation: { id: string };
        question: { id: string };
      }>();
      await addEvent(runtime.db, scope, conversation.id, {
        kind: 'model_reply',
        payload: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_tag',
              name: 'run_operation',
              input: { name: 'tags_create', input: { name: 'Coffee' } },
            },
          ],
          stopReason: 'tool_use',
          usage: {
            input_tokens: 1_000,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      });
      await addEvent(runtime.db, scope, conversation.id, {
        kind: 'approval_card',
        payload: {
          toolUseId: 'toolu_tag',
          tool: 'tags_create',
          input: { name: 'Coffee' },
        },
      });

      const next = await app.inject({
        method: 'POST',
        url: `${base}/${conversation.id}/questions`,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });

      expect(next.statusCode, next.body).toBe(201);
      const saved = await eventsAfter(
        runtime.db,
        scope,
        conversation.id,
        undefined,
      );
      expect(saved.map((event) => event.kind)).toEqual([
        'question',
        'model_reply',
        'approval_card',
        'decision',
        'cost',
        'question',
      ]);
      expect(saved[4]?.payload).toMatchObject({
        questionId: question.id,
        inputTokens: 1_000,
        outputTokens: 50,
      });
      await app.close();
    });
  });

  // Fails if someone counts the minute from 00:00 UTC: a question sent just
  // before midnight would not count in the minute after it, and a sixth
  // question in that minute would be taken.
  it('counts the last minute across midnight UTC', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope } = await northwind(runtime);
      const conversation = await addConversation(
        runtime.db,
        scope,
        graph.user.id,
        QUESTION.text,
      );
      const question = await addEvent(runtime.db, scope, conversation.id, {
        kind: 'question',
        payload: { text: QUESTION.text, pageContext: QUESTION.pageContext },
      });
      await runtime.db
        .updateTable('conversation_events')
        .set({ created_at: new Date('2026-10-27T23:59:30.000Z') })
        .where('id', '=', question.id)
        .execute();

      const counts = await questionCounts(
        runtime.db,
        scope,
        graph.user.id,
        new Date('2026-10-28T00:00:10.000Z'),
      );

      expect(counts).toEqual({
        lastMinute: 1,
        oldestInLastMinute: new Date('2026-10-27T23:59:30.000Z'),
        today: 0,
      });
    });
  });

  // Fails if someone removes the rated-already check: a second click would
  // save a second rating, and a rating could be changed.
  it('rates an answer once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const { conversation, question } = asked.json<{
        conversation: { id: string };
        question: { id: string };
      }>();
      const ended = await addEvent(runtime.db, scope, conversation.id, {
        kind: 'answer_ended',
        payload: { questionId: question.id, outcome: 'completed' },
      });
      const rate = (value: 'up' | 'down') =>
        app.inject({
          method: 'POST',
          url: `${base}/${conversation.id}/answers/${ended.id}/rating`,
          headers: AUTHORIZATION,
          payload: { value },
        });

      const first = await rate('up');
      expect(first.statusCode, first.body).toBe(201);
      const second = await rate('down');

      expect(second.statusCode, second.body).toBe(409);
      expect(second.json()).toMatchObject({
        code: 'CONFLICT',
        message: "You've already rated this answer.",
      });
      await app.close();
    });
  });

  // Fails if someone drops the look-ahead row from the events read: `more`
  // would say nothing remains after the first page, and the web app would
  // never read the rest of a long conversation.
  it('reads a long conversation in pages, to its end', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const { conversation } = asked.json<{ conversation: { id: string } }>();
      for (let index = 0; index < 150; index += 1) {
        await addEvent(runtime.db, scope, conversation.id, {
          kind: 'model_reply',
          payload: {
            content: [{ type: 'text', text: `Part ${String(index)}` }],
            stopReason: 'end_turn',
            usage: null,
          },
        });
      }

      const texts: string[] = [];
      let after: string | null = null;
      let reads = 0;
      for (;;) {
        const url: string = `${base}/${conversation.id}/events${after ? `?after=${after}` : ''}`;
        const read = await app.inject({
          method: 'GET',
          url,
          headers: AUTHORIZATION,
        });
        expect(read.statusCode, read.body).toBe(200);
        const page: EventsPage = read.json<EventsPage>();
        reads += 1;
        texts.push(
          ...page.items.flatMap((item) =>
            item.kind === 'answer_text' && item.text ? [item.text] : [],
          ),
        );
        after = page.lastEventId;
        if (!page.more) break;
      }

      expect(reads).toBe(2);
      expect(texts).toEqual(
        Array.from({ length: 150 }, (_, index) => `Part ${String(index)}`),
      );
      await app.close();
    });
  });

  // Fails if someone drops the ended-already check from the ask route's card
  // rejection: an answer that failed after saving its card already recorded
  // its cost, and the new question would record it a second time.
  it('records the cost of a failed answer left at a card once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, base, scope } = await northwind(runtime);
      const asked = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });
      const { conversation, question } = asked.json<{
        conversation: { id: string };
        question: { id: string };
      }>();
      await addEvent(runtime.db, scope, conversation.id, {
        kind: 'approval_card',
        payload: {
          toolUseId: 'toolu_tag',
          tool: 'tags_create',
          input: { name: 'Coffee' },
        },
      });
      // The run failed after saving the card: fail() ended it and recorded
      // its cost.
      await addEvent(runtime.db, scope, conversation.id, {
        kind: 'answer_ended',
        payload: { questionId: question.id, outcome: 'failed' },
      });
      await addEvent(runtime.db, scope, conversation.id, {
        kind: 'cost',
        payload: {
          questionId: question.id,
          model: 'claude-haiku-5-5',
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          dollars: 0,
        },
      });

      const next = await app.inject({
        method: 'POST',
        url: `${base}/${conversation.id}/questions`,
        headers: AUTHORIZATION,
        payload: QUESTION,
      });

      expect(next.statusCode, next.body).toBe(201);
      const saved = await eventsAfter(
        runtime.db,
        scope,
        conversation.id,
        undefined,
      );
      expect(
        saved.filter(
          (event) =>
            event.kind === 'cost' && event.payload.questionId === question.id,
        ),
      ).toHaveLength(1);
      await app.close();
    });
  });
});
