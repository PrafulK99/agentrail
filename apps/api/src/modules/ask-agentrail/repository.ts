import {
  CONVERSATION_EVENT_PAYLOAD_SCHEMAS,
  type ConversationEventKind,
  type ConversationEventPayload,
} from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import type { QuestionCounts } from './limits.js';

/**
 * Ask Agentrail's queries (database-design.md). Every one filters by the
 * organization and the workspace; every read a person makes of a
 * conversation also by its owner. A payload is checked against its kind's
 * schema on every write and every read.
 */

export interface ConversationScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export interface ConversationRow {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: Date;
}

/** One event, its payload parsed for its kind. */
export type ConversationEvent = {
  [Kind in ConversationEventKind]: {
    readonly id: string;
    readonly kind: Kind;
    readonly payload: ConversationEventPayload<Kind>;
    readonly createdAt: Date;
  };
}[ConversationEventKind];

export type EventOf<Kind extends ConversationEventKind> = Extract<
  ConversationEvent,
  { kind: Kind }
>;

/** An event to add: its kind and the payload that kind takes. */
export type NewEvent = {
  [Kind in ConversationEventKind]: {
    readonly kind: Kind;
    readonly payload: ConversationEventPayload<Kind>;
  };
}[ConversationEventKind];

function parsedEvent(row: {
  id: string;
  kind: ConversationEventKind;
  payload: unknown;
  created_at: Date;
}): ConversationEvent {
  return {
    id: row.id,
    kind: row.kind,
    payload: CONVERSATION_EVENT_PAYLOAD_SCHEMAS[row.kind].parse(row.payload),
    createdAt: row.created_at,
  } as ConversationEvent;
}

function eventsOf(executor: DatabaseExecutor, scope: ConversationScope) {
  return executor
    .selectFrom('conversation_events')
    .select(['id', 'kind', 'payload', 'created_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
}

/**
 * Makes one person's sends in one organization run one after another, until
 * the transaction ends: two of their tabs cannot both count 4 and both save.
 * Nobody else waits on it.
 */
export async function lockPerson(
  tx: DatabaseExecutor,
  scope: ConversationScope,
  userId: string,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`ask-agentrail:${scope.orgId}:${userId}`}, 0))`.execute(
    tx,
  );
}

/**
 * The person's questions in this organization's workspace, across all their
 * conversations: in the 60 seconds before `now`, and since 00:00 UTC.
 */
export async function questionCounts(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  userId: string,
  now: Date,
): Promise<QuestionCounts> {
  const minuteAgo = new Date(now.getTime() - 60_000);
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const row = await executor
    .selectFrom('conversation_events as event')
    .innerJoin('conversations as conversation', (join) =>
      join
        .onRef('conversation.org_id', '=', 'event.org_id')
        .onRef('conversation.workspace_id', '=', 'event.workspace_id')
        .onRef('conversation.id', '=', 'event.conversation_id'),
    )
    .select((eb) => [
      eb.fn
        .countAll<string>()
        .filterWhere('event.created_at', '>', minuteAgo)
        .as('lastMinute'),
      eb.fn
        .min('event.created_at')
        .filterWhere('event.created_at', '>', minuteAgo)
        .as('oldestInLastMinute'),
      eb.fn
        .countAll<string>()
        .filterWhere('event.created_at', '>=', dayStart)
        .as('today'),
    ])
    .where('event.org_id', '=', scope.orgId)
    .where('event.workspace_id', '=', scope.workspaceId)
    .where('event.kind', '=', 'question')
    // The minute before midnight counts in the minute after it too.
    .where(
      'event.created_at',
      '>=',
      minuteAgo < dayStart ? minuteAgo : dayStart,
    )
    .where('conversation.user_id', '=', userId)
    .executeTakeFirstOrThrow();
  return {
    lastMinute: Number(row.lastMinute),
    oldestInLastMinute: row.oldestInLastMinute,
    today: Number(row.today),
  };
}

export async function addConversation(
  tx: DatabaseExecutor,
  scope: ConversationScope,
  userId: string,
  title: string,
): Promise<ConversationRow> {
  const row = await tx
    .insertInto('conversations')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      user_id: userId,
      title,
    })
    .returning(['id', 'title', 'updated_at'])
    .executeTakeFirstOrThrow();
  return { id: row.id, title: row.title, updatedAt: row.updated_at };
}

/** The person's own conversation, unless it was deleted. */
export async function ownedConversation(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  userId: string,
  conversationId: string,
): Promise<ConversationRow | undefined> {
  const row = await executor
    .selectFrom('conversations')
    .select(['id', 'title', 'updated_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('user_id', '=', userId)
    .where('id', '=', conversationId)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('conversation_events')
            .select('id')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .where('conversation_id', '=', conversationId)
            .where('kind', '=', 'deleted'),
        ),
      ),
    )
    .executeTakeFirst();
  return row && { id: row.id, title: row.title, updatedAt: row.updated_at };
}

/**
 * The person's conversations that are not deleted, most recently active
 * first, after the cursor's.
 */
export async function listConversations(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  userId: string,
  page: {
    readonly cursor?: { readonly createdAt: Date; readonly id: string };
    readonly limit: number;
  },
): Promise<ConversationRow[]> {
  let query = executor
    .selectFrom('conversations as conversation')
    .select(['id', 'title', 'updated_at'])
    .where('conversation.org_id', '=', scope.orgId)
    .where('conversation.workspace_id', '=', scope.workspaceId)
    .where('conversation.user_id', '=', userId)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('conversation_events as deleted')
            .select('deleted.id')
            .whereRef('deleted.org_id', '=', 'conversation.org_id')
            .whereRef('deleted.workspace_id', '=', 'conversation.workspace_id')
            .whereRef('deleted.conversation_id', '=', 'conversation.id')
            .where('deleted.kind', '=', 'deleted'),
        ),
      ),
    );
  const cursor = page.cursor;
  if (cursor) {
    query = query.where((eb) =>
      eb.or([
        eb('conversation.updated_at', '<', cursor.createdAt),
        eb.and([
          eb('conversation.updated_at', '=', cursor.createdAt),
          eb('conversation.id', '<', cursor.id),
        ]),
      ]),
    );
  }
  const rows = await query
    .orderBy('conversation.updated_at', 'desc')
    .orderBy('conversation.id', 'desc')
    .limit(page.limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updated_at,
  }));
}

/**
 * Adds one event and moves its conversation's last activity to the event's
 * time, in one statement.
 */
export async function addEvent(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  event: NewEvent,
): Promise<{ readonly id: string; readonly createdAt: Date }> {
  const payload = CONVERSATION_EVENT_PAYLOAD_SCHEMAS[event.kind].parse(
    event.payload,
  );
  const row = await executor
    .with('event', (db) =>
      db
        .insertInto('conversation_events')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          conversation_id: conversationId,
          kind: event.kind,
          payload: sql`${JSON.stringify(payload)}::jsonb`,
        })
        .returning(['id', 'created_at']),
    )
    .updateTable('conversations')
    .from('event')
    .set((eb) => ({ updated_at: eb.ref('event.created_at') }))
    .where('conversations.org_id', '=', scope.orgId)
    .where('conversations.workspace_id', '=', scope.workspaceId)
    .where('conversations.id', '=', conversationId)
    .returning(['event.id as id', 'event.created_at as createdAt'])
    .executeTakeFirstOrThrow();
  return row;
}

/** The conversation's cards still waiting for a decision. */
export async function waitingCards(
  tx: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
): Promise<string[]> {
  const waiting = await eventsOf(tx, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'approval_card')
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('conversation_events as decision')
            .select('decision.id')
            .where('decision.org_id', '=', scope.orgId)
            .where('decision.workspace_id', '=', scope.workspaceId)
            .where('decision.conversation_id', '=', conversationId)
            .where('decision.kind', '=', 'decision')
            .where(
              sql`decision.payload->>'cardId'`,
              '=',
              sql`${eb.ref('conversation_events.id')}::text`,
            ),
        ),
      ),
    )
    .select('id')
    .execute();
  return waiting.map((card) => card.id);
}

/**
 * Rejects the waiting cards: a new question was sent while they
 * waited. One decision event per card, in the given order, and the
 * conversation's last activity moved to their time, in one statement.
 */
export async function rejectWaitingCards(
  tx: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  cardIds: readonly string[],
): Promise<void> {
  if (cardIds.length === 0) return;
  const schema = CONVERSATION_EVENT_PAYLOAD_SCHEMAS.decision;
  const payloads = cardIds.map((cardId) =>
    JSON.stringify(schema.parse({ cardId, approved: false })),
  );
  await tx
    .with('event', (db) =>
      db
        .insertInto('conversation_events')
        .columns([
          'org_id',
          'workspace_id',
          'conversation_id',
          'kind',
          'payload',
        ])
        // One array parameter however many cards, in their given order: a
        // row of binds per card would pass PostgreSQL's 65,535-parameter
        // limit on a long backlog.
        .expression(
          sql`select ${scope.orgId}::uuid, ${scope.workspaceId}::uuid, ${conversationId}::uuid, 'decision'::conversation_event_kind, card.payload from unnest(${payloads}::jsonb[]) with ordinality as card(payload, position) order by card.position`,
        )
        .returning('created_at'),
    )
    // Every row has the transaction's timestamp; `max` picks the one value.
    .with('latest', (db) =>
      db
        .selectFrom('event')
        .select((eb) => eb.fn.max('event.created_at').as('created_at')),
    )
    .updateTable('conversations')
    .from('latest')
    .set((eb) => ({ updated_at: eb.ref('latest.created_at') }))
    .where('conversations.org_id', '=', scope.orgId)
    .where('conversations.workspace_id', '=', scope.workspaceId)
    .where('conversations.id', '=', conversationId)
    .execute();
}

/**
 * The conversation's events after `after`, or from the first, in order: all
 * of them, or the first `limit`.
 */
export async function eventsAfter(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  after: string | undefined,
  limit?: number,
): Promise<ConversationEvent[]> {
  let query = eventsOf(executor, scope).where(
    'conversation_id',
    '=',
    conversationId,
  );
  if (after !== undefined) query = query.where('id', '>', after);
  if (limit !== undefined) query = query.limit(limit);
  const rows = await query.orderBy('id').execute();
  return rows.map(parsedEvent);
}

/** The conversation's events from `from` on, it included, in order. */
export async function eventsFrom(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  from: string,
): Promise<ConversationEvent[]> {
  const rows = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('id', '>=', from)
    .orderBy('id')
    .execute();
  return rows.map(parsedEvent);
}

/** The events with these ids in the conversation, in order. */
export async function eventsByIds(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  ids: readonly string[],
): Promise<ConversationEvent[]> {
  if (ids.length === 0) return [];
  const rows = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('id', 'in', ids)
    .orderBy('id')
    .execute();
  return rows.map(parsedEvent);
}

/**
 * The conversation's run-now cards whose calls are among `toolUseIds`: the
 * cards a page's results answer, wherever the cards were read.
 */
export async function runNowCards(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  toolUseIds: readonly string[],
): Promise<EventOf<'approval_card'>[]> {
  if (toolUseIds.length === 0) return [];
  const rows = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'approval_card')
    .where(sql<string>`payload->>'tool'`, '=', 'simulations_run_scenario')
    .where(sql<string>`payload->>'toolUseId'`, 'in', toolUseIds)
    .orderBy('id')
    .execute();
  return rows.map((row) => parsedEvent(row) as EventOf<'approval_card'>);
}

/** One event of a kind in the conversation. */
export async function eventOfKind<Kind extends ConversationEventKind>(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  kind: Kind,
  id: string,
): Promise<EventOf<Kind> | undefined> {
  const row = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', kind)
    .where('id', '=', id)
    .executeTakeFirst();
  return row && (parsedEvent(row) as EventOf<Kind>);
}

/** The newest event of a kind, before `before` when it is given. */
export async function newestOfKind<Kind extends ConversationEventKind>(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  kind: Kind,
  before?: string,
): Promise<EventOf<Kind> | undefined> {
  let query = eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', kind);
  if (before !== undefined) query = query.where('id', '<', before);
  const row = await query.orderBy('id', 'desc').limit(1).executeTakeFirst();
  return row && (parsedEvent(row) as EventOf<Kind>);
}

/** Whether an event of a kind was written after `after`. */
export async function hasEventAfter(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  kind: ConversationEventKind,
  after: string,
): Promise<boolean> {
  const row = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', kind)
    .where('id', '>', after)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** The `answer_ended` that ended this question's answer, if one did. */
export async function answerEnding(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  questionId: string,
): Promise<EventOf<'answer_ended'> | undefined> {
  const row = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'answer_ended')
    .where(sql`payload->>'questionId'`, '=', questionId)
    .limit(1)
    .executeTakeFirst();
  return row && (parsedEvent(row) as EventOf<'answer_ended'>);
}

/** Whether the answer whose end is `answerId` was rated. */
export async function hasRating(
  executor: DatabaseExecutor,
  scope: ConversationScope,
  conversationId: string,
  answerId: string,
): Promise<boolean> {
  const row = await eventsOf(executor, scope)
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'rating')
    .where(sql`payload->>'answerId'`, '=', answerId)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** Whether the workspace is undeleted and its organization is still active. */
export async function isLiveWorkspace(
  executor: DatabaseExecutor,
  scope: ConversationScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select('workspaces.id')
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
  return row !== undefined;
}
