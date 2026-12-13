import { setTimeout as sleep } from 'node:timers/promises';

import type {
  AnswerOutcome,
  Chart,
  ConversationEventPayload,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { NonRetriableError } from 'inngest';
import { z } from 'zod';

import {
  accessContextService,
  type AccessContextService,
  type WorkspaceAccessContext,
} from '../../access/access-context-service.js';
import { InvariantViolationError, NotFoundError } from '../../errors/index.js';
import {
  AnswerReplyError,
  type AskAgentrailModel,
  type ConversationMessage,
  type ModelBlock,
  type ReplyRequest,
} from '../../ports/ask-agentrail-model.js';
import {
  INSTRUCTIONS,
  NO_OPERATIONS_LEFT,
} from '../../prompts/ask-agentrail/instructions.js';
import { TOOL_AREAS } from '../agent-tools/definition.js';
import {
  principalData,
  type AnswerRequest,
  type ConversationLive,
  type WorkspaceAccessData,
} from './answer-events.js';
import { answerCost, usageSchema } from './answer-cost.js';
import { chartTool, checkChart, numbersOf, SHOW_CHART } from './chart.js';
import {
  RUN_OPERATION,
  autoApprovable,
  type CatalogAccess,
} from './catalog-access.js';
import {
  COMPACT_AFTER_INPUT_TOKENS,
  EFFORT,
  MAX_OUTPUT_TOKENS,
  MAX_TOOL_CALLS_PER_ANSWER,
  STOP_CHECK_MS,
} from './constants.js';
import { modelHistory } from './model-history.js';
import {
  addEvent,
  answerEnding,
  eventOfKind,
  eventsAfter,
  eventsFrom,
  hasEventAfter,
  isLiveWorkspace,
  newestOfKind,
  type ConversationEvent,
  type ConversationScope,
} from './repository.js';

/**
 * What the answer job's steps do: each step is one call here, so a
 * task that dies mid-answer resumes at the step that was running.
 */

/**
 * The model could not write a reply, after its adapter's own retries: the job
 * does not try again, and its failure handler ends the answer failed with
 * Retry. The model's error is the cause.
 */
export class AnswerReplyFailedError extends NonRetriableError {
  override readonly name = 'AnswerReplyFailedError';
}

/** The conversation and the question one run of the job answers. */
export interface AnswerScope extends ConversationScope {
  readonly conversationId: string;
  readonly questionId: string;
  /** The decision that started this run, for a continuation. */
  readonly decisionId: string | null;
}

/** What the job needs of a saved reply to choose its next step. */
export interface SavedReply {
  readonly replyId: string;
  readonly stopped: boolean;
  readonly stopReason: string | null;
}

export type ToolsOutcome =
  /**
   * The results are saved: the model reads them next, unless the person
   * stopped the answer, which the job's next stop check ends.
   */
  | { readonly kind: 'results' }
  /** A change waits on its card: the decision starts the next run. */
  | { readonly kind: 'card' }
  /** No tool calls were left, so none ran: the answer ends. */
  | { readonly kind: 'exhausted' };

/** What the model reads for a call it made after the answer's last. */
const NONE_LEFT =
  'Not run: no operations are left for this answer. Answer with what you have.';

/**
 * What the model reads for a call it made beside a change it must wait on. It says the call is still to be made: told only "ask again",
 * the chat read it as a refusal and dropped the rest of a batch (prod,
 * 2026-11-19: 19 asked-for changes in 3 answers).
 */
const WAITING_ON_CARD =
  'Not run yet: one change waits on a card at a time. Once the person has decided that card, make this same call again, then go on with the rest.';

const toolUseSchema = z.looseObject({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
});

function toolUsesOf(content: readonly ModelBlock[]) {
  return content.flatMap((block) =>
    block.type === 'tool_use' ? [toolUseSchema.parse(block)] : [],
  );
}

/** A call's whole input: what it was sent, read from the cache or not. */
function wholeInput(usage: z.output<typeof usageSchema>): number {
  return (
    usage.input_tokens +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
  );
}

/** The areas the web app words as a status line: the catalog's, the docs, and a chart. */
const STATUS_AREAS: ReadonlySet<string> = new Set([
  ...TOOL_AREAS,
  'docs',
  'chart',
]);

/**
 * The status area of a call: its operation's first word (`docs` for the
 * docs, `chart` for a chart), or none for a call that names no operation the web app knows.
 */
function areaOf(call: z.output<typeof toolUseSchema>): string | null {
  if (call.name === SHOW_CHART) return 'chart';
  if (call.name !== RUN_OPERATION) return null;
  const name = call.input.name;
  if (typeof name !== 'string') return null;
  const area = name.split('_')[0];
  return area !== undefined && STATUS_AREAS.has(area) ? area : null;
}

export interface AnswerService {
  load(request: AnswerRequest): Promise<AnswerScope>;
  /**
   * The person's access, checked again as a request checks it,
   * as JSON: a step's result is stored as JSON, and the job reads it back
   * with `workspaceAccessSchema`.
   */
  accessAs(request: AnswerRequest): Promise<WorkspaceAccessData>;
  /** The approved change's result; nothing for a rejected one. */
  runDecidedCard(
    scope: AnswerScope,
    context: WorkspaceAccessContext,
  ): Promise<void>;
  needsCompaction(scope: AnswerScope): Promise<boolean>;
  compact(scope: AnswerScope, context: WorkspaceAccessContext): Promise<void>;
  stopRequested(scope: AnswerScope): Promise<boolean>;
  modelCall(
    scope: AnswerScope,
    context: WorkspaceAccessContext,
  ): Promise<SavedReply>;
  runTools(
    scope: AnswerScope,
    context: WorkspaceAccessContext,
    reply: SavedReply,
  ): Promise<ToolsOutcome>;
  /** The answer's end and its cost. */
  end(scope: AnswerScope, outcome: AnswerOutcome): Promise<void>;
  /** The job failed for good: the answer ends failed, with Retry. */
  fail(request: AnswerRequest): Promise<void>;
}

/**
 * What the model reads when an approved run-now card showed no spend: it was
 * made before a card had to show what its run spends, so nothing runs.
 */
export const NO_SPEND_SHOWN =
  'Not run: this card did not show what its run spends. Nothing ran. Ask again to show a new card with the run and its measured spend.';

export function createAnswerService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly model: AskAgentrailModel;
  readonly catalog: CatalogAccess;
  readonly live: ConversationLive;
  readonly accessContext?: AccessContextService;
}): AnswerService {
  const {
    database,
    model,
    catalog,
    live,
    accessContext = accessContextService,
  } = deps;

  async function load(request: AnswerRequest): Promise<AnswerScope> {
    const { orgId, workspaceId, conversationId } = request.data;
    const scope = { orgId, workspaceId };
    if (request.name === 'ask-agentrail/question.sent')
      return {
        ...scope,
        conversationId,
        questionId: request.data.questionId,
        decisionId: null,
      };
    const decision = await eventOfKind(
      database,
      scope,
      conversationId,
      'decision',
      request.data.decisionId,
    );
    if (!decision)
      throw new InvariantViolationError(
        'A decision was announced but not saved',
      );
    // The card's own question: a later one may have been asked since.
    const question = await newestOfKind(
      database,
      scope,
      conversationId,
      'question',
      decision.payload.cardId,
    );
    if (!question)
      throw new InvariantViolationError('A card was saved before any question');
    return {
      ...scope,
      conversationId,
      questionId: question.id,
      decisionId: decision.id,
    };
  }

  /**
   * The model's view of the conversation: from the newest compaction (its
   * block, then the events from the question it was made for), or from the
   * start. `before` leaves out that event and every later one.
   */
  async function history(
    scope: AnswerScope,
    before?: string,
  ): Promise<{
    readonly events: ConversationEvent[];
    readonly messages: ConversationMessage[];
  }> {
    const compaction = await newestOfKind(
      database,
      scope,
      scope.conversationId,
      'compaction',
      before,
    );
    const from = compaction
      ? await newestOfKind(
          database,
          scope,
          scope.conversationId,
          'question',
          compaction.id,
        )
      : undefined;
    const all = from
      ? await eventsFrom(database, scope, scope.conversationId, from.id)
      : await eventsAfter(database, scope, scope.conversationId, undefined);
    const events =
      before === undefined ? all : all.filter((event) => event.id < before);
    return {
      events,
      messages: modelHistory(events, compaction?.payload ?? null),
    };
  }

  /** Tool calls the answer's replies asked for, before `before` when given. */
  async function callsSoFar(
    scope: AnswerScope,
    before?: string,
  ): Promise<number> {
    const events = await eventsFrom(
      database,
      scope,
      scope.conversationId,
      scope.questionId,
    );
    return events
      .filter((event) => before === undefined || event.id < before)
      .reduce(
        (count, event) =>
          event.kind === 'model_reply'
            ? count + toolUsesOf(event.payload.content).length
            : count,
        0,
      );
  }

  function request(
    context: WorkspaceAccessContext,
    messages: ConversationMessage[],
  ): ReplyRequest {
    return {
      maxTokens: MAX_OUTPUT_TOKENS,
      effort: EFFORT,
      instructions: INSTRUCTIONS,
      tools: [...catalog.tools(context), chartTool],
      messages,
    };
  }

  async function saved(scope: AnswerScope, eventId: string): Promise<void> {
    await live.saved(scope.conversationId, eventId);
  }

  async function saveResult(
    scope: AnswerScope,
    toolUseId: string,
    result: {
      ok: boolean;
      summary?: string;
      content: string;
      chart?: Chart;
      change?: NonNullable<ConversationEventPayload<'tool_result'>['change']>;
    },
  ) {
    return addEvent(database, scope, scope.conversationId, {
      kind: 'tool_result',
      payload: {
        toolUseId,
        ok: result.ok,
        ...(result.summary === undefined ? {} : { summary: result.summary }),
        content: result.content,
        ...(result.chart === undefined ? {} : { chart: result.chart }),
        ...(result.change === undefined ? {} : { change: result.change }),
      },
    });
  }

  /**
   * Whether auto-approve is on for this answer: the
   * question was asked with it on, or a card since was approved with
   * "Approve and turn on auto-approve".
   */
  async function autoApproveOn(scope: AnswerScope): Promise<boolean> {
    const events = await eventsFrom(
      database,
      scope,
      scope.conversationId,
      scope.questionId,
    );
    return events.some(
      (event) =>
        (event.kind === 'question' &&
          event.id === scope.questionId &&
          event.payload.autoApprove === true) ||
        (event.kind === 'decision' && event.payload.autoApprove === true),
    );
  }

  /**
   * One call that runs: a read's result, a change's card, or, with
   * auto-approve on, a change on the auto-approve list made now as the person, with
   * their role read for this run, and kept so the thread shows it as done.
   */
  async function settle(
    scope: AnswerScope,
    context: WorkspaceAccessContext,
    call: z.output<typeof toolUseSchema>,
    auto: boolean,
  ) {
    const outcome = await callOne(scope, context, call);
    if (outcome.kind !== 'card')
      return { card: false, event: await saveResult(scope, call.id, outcome) };
    if (!auto || !autoApprovable(outcome.tool, outcome.input))
      return {
        card: true,
        event: await addEvent(database, scope, scope.conversationId, {
          kind: 'approval_card',
          payload: {
            toolUseId: call.id,
            tool: outcome.tool,
            input: outcome.input,
            ...outcome.facts,
          },
        }),
      };
    const result = await catalog.runApproved(
      context,
      outcome.tool,
      outcome.input,
    );
    const change = {
      tool: outcome.tool,
      input: outcome.input,
      ...(outcome.facts.before === undefined
        ? {}
        : { before: outcome.facts.before }),
      ...(outcome.facts.subject === undefined
        ? {}
        : { subject: outcome.facts.subject }),
      ...(outcome.facts.tagNames === undefined
        ? {}
        : { tagNames: outcome.facts.tagNames }),
      ...(outcome.facts.labels === undefined
        ? {}
        : { labels: outcome.facts.labels }),
    };
    return {
      card: false,
      event: await saveResult(scope, call.id, {
        ...result,
        ...(result.ok ? { change } : {}),
      }),
    };
  }

  /**
   * Why a run now can no longer start, read again before its approved card
   * runs; null when it can. A scenario that is gone or not the person's is
   * left to the launch, which refuses it by name as a result, never failing
   * the answer.
   */
  async function refusedNow(
    context: WorkspaceAccessContext,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<string | null> {
    try {
      const now = await catalog.factsFor(context, tool, input);
      return now.kind === 'refused' ? now.message : null;
    } catch (error: unknown) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  }

  /** One call of a reply: a chart is checked here, anything else is the catalog's. */
  async function callOne(
    scope: AnswerScope,
    context: WorkspaceAccessContext,
    call: z.output<typeof toolUseSchema>,
  ) {
    if (call.name !== SHOW_CHART)
      return catalog.call(context, call.name, call.input);
    return {
      kind: 'result' as const,
      ...checkChart(call.input, numbersOf(await answerResults(scope))),
    };
  }

  /**
   * This answer's saved results, read again for each chart so a result saved
   * earlier in the same reply counts, and one from an earlier answer never
   * does.
   */
  async function answerResults(scope: AnswerScope) {
    const events = await eventsFrom(
      database,
      scope,
      scope.conversationId,
      scope.questionId,
    );
    return events.flatMap((event) =>
      event.kind === 'tool_result' ? [event.payload] : [],
    );
  }

  /**
   * The saved result or card of each tool call of this answer, by its call:
   * `results` leaves the cards out.
   */
  async function answeredCalls(
    scope: AnswerScope,
    kinds: 'results' | 'results and cards',
  ): Promise<Map<string, ConversationEvent>> {
    const events = await eventsFrom(
      database,
      scope,
      scope.conversationId,
      scope.questionId,
    );
    return new Map(
      events.flatMap((event) =>
        event.kind === 'tool_result' ||
        (kinds === 'results and cards' && event.kind === 'approval_card')
          ? [[event.payload.toolUseId, event] as const]
          : [],
      ),
    );
  }

  /**
   * Streams one reply, looking for the person's Stop every `STOP_CHECK_MS`:
   * when it is there, the stream is cut and what arrived is kept.
   */
  async function streamWatchingForStop(
    scope: AnswerScope,
    replyRequest: ReplyRequest,
  ) {
    const controller = new AbortController();
    let streaming = true;
    // Read through a function: the loop below waits while the stream sets it.
    const isStreaming = () => streaming;
    const streamed = model
      .streamReply(replyRequest, {
        onText: (piece) => live.text(scope.conversationId, piece),
        signal: controller.signal,
      })
      .finally(() => {
        streaming = false;
      });
    const watched = (async () => {
      while (isStreaming()) {
        await sleep(STOP_CHECK_MS);
        if (isStreaming() && (await stopRequested(scope))) {
          controller.abort();
          return;
        }
      }
    })();
    // Both are awaited together, so neither can fail unobserved: a failed
    // stop check cuts the stream and fails the step.
    const [reply] = await Promise.all([
      streamed,
      watched.catch((error: unknown) => {
        controller.abort();
        throw error;
      }),
    ]);
    return reply;
  }

  async function stopRequested(scope: AnswerScope): Promise<boolean> {
    if (!(await isLiveWorkspace(database, scope))) return true;
    return hasEventAfter(
      database,
      scope,
      scope.conversationId,
      'stop',
      scope.questionId,
    );
  }

  return {
    load,

    async accessAs(answerRequest) {
      const organization = await accessContext.requireOrganization(
        database,
        answerRequest.data.principal,
        answerRequest.data.orgId,
      );
      const workspace = await accessContext.requireWorkspace(
        database,
        organization,
        answerRequest.data.workspaceId,
      );
      return { ...workspace, principal: principalData(workspace.principal) };
    },

    async runDecidedCard(scope, context) {
      if (scope.decisionId === null)
        throw new InvariantViolationError('A question run has no card to run');
      const decision = await eventOfKind(
        database,
        scope,
        scope.conversationId,
        'decision',
        scope.decisionId,
      );
      if (!decision)
        throw new InvariantViolationError(
          'A decision was announced but not saved',
        );
      // A rejected change's result is the rejection, read from the decision.
      if (!decision.payload.approved) return;
      const card = await eventOfKind(
        database,
        scope,
        scope.conversationId,
        'approval_card',
        decision.payload.cardId,
      );
      if (!card)
        throw new InvariantViolationError('A decision names no saved card');
      // A retried step must not make the change twice.
      if ((await answeredCalls(scope, 'results')).has(card.payload.toolUseId))
        return;
      // A run now is checked again before it starts: a card that
      // showed no spend runs nothing, and a run that can no longer start,
      // its agent model gone from the scenario among the reasons, is refused
      // in words. The agent model is the card's own input, by id, and the
      // launch starts on exactly that one under its lock.
      if (card.payload.tool === 'simulations_run_scenario') {
        const refusal =
          card.payload.spend === undefined
            ? NO_SPEND_SHOWN
            : await refusedNow(context, card.payload.tool, card.payload.input);
        if (refusal !== null) {
          const event = await saveResult(scope, card.payload.toolUseId, {
            ok: false,
            content: refusal,
          });
          await saved(scope, event.id);
          return;
        }
      }
      const result = await catalog.runApproved(
        context,
        card.payload.tool,
        card.payload.input,
      );
      const event = await saveResult(scope, card.payload.toolUseId, result);
      await saved(scope, event.id);
    },

    async needsCompaction(scope) {
      const compaction = await newestOfKind(
        database,
        scope,
        scope.conversationId,
        'compaction',
      );
      const reply = await newestOfKind(
        database,
        scope,
        scope.conversationId,
        'model_reply',
      );
      if (!reply || reply.payload.usage === null) return false;
      if (compaction && reply.id < compaction.id) return false;
      return (
        wholeInput(usageSchema.parse(reply.payload.usage)) >
        COMPACT_AFTER_INPUT_TOKENS
      );
    },

    async compact(scope, context) {
      // Everything before this answer's question; the question and what
      // follows it are sent in full after the block.
      const { messages } = await history(scope, scope.questionId);
      const block = await model.compact(request(context, messages));
      await addEvent(database, scope, scope.conversationId, {
        kind: 'compaction',
        payload: { ...block },
      });
    },

    stopRequested,

    async modelCall(scope, context) {
      const { events, messages } = await history(scope);
      // A retried step whose reply was saved before the task died: the
      // newest event is that reply, so it is not asked for, or paid for,
      // again.
      const newest = events.at(-1);
      if (newest?.kind === 'model_reply' && newest.id > scope.questionId) {
        await saved(scope, newest.id);
        return {
          replyId: newest.id,
          stopped: newest.payload.stopReason === null,
          stopReason: newest.payload.stopReason,
        };
      }
      if ((await callsSoFar(scope)) >= MAX_TOOL_CALLS_PER_ANSWER) {
        const last = messages.at(-1);
        const note = { type: 'text', text: NO_OPERATIONS_LEFT };
        if (last?.role === 'user')
          messages[messages.length - 1] = {
            role: 'user',
            content: [...last.content, note],
          };
        else messages.push({ role: 'user', content: [note] });
      }
      let reply;
      try {
        reply = await streamWatchingForStop(scope, request(context, messages));
      } catch (error) {
        if (error instanceof AnswerReplyError)
          throw new AnswerReplyFailedError(error.message, { cause: error });
        throw error;
      }
      const event = await addEvent(database, scope, scope.conversationId, {
        kind: 'model_reply',
        payload: {
          content: reply.content.map((block) => ({ ...block })),
          // A stopped reply keeps no stop reason, even one that arrived:
          // its calls never run, so it is read back as its text alone.
          stopReason: reply.stopped ? null : reply.stopReason,
          usage: reply.usage && { ...reply.usage },
          model: { provider: model.provider, name: model.model },
        },
      });
      if (!reply.stopped) {
        for (const call of toolUsesOf(reply.content)) {
          const area = areaOf(call);
          if (area) await live.status(scope.conversationId, area);
        }
      }
      await saved(scope, event.id);
      return {
        replyId: event.id,
        stopped: reply.stopped,
        stopReason: reply.stopped ? null : reply.stopReason,
      };
    },

    async runTools(scope, context, savedReply) {
      const reply = await eventOfKind(
        database,
        scope,
        scope.conversationId,
        'model_reply',
        savedReply.replyId,
      );
      if (!reply)
        throw new InvariantViolationError('A saved reply could not be read');
      const calls = toolUsesOf(reply.payload.content);
      const before = await callsSoFar(scope, reply.id);
      const exhausted = before >= MAX_TOOL_CALLS_PER_ANSWER;
      // A retried step skips the calls it already answered; a card it saved
      // before the task died still holds the answer at that card.
      const answered = await answeredCalls(scope, 'results and cards');
      let card = false;
      let stopped = false;
      let lastEventId: string | null = null;
      const auto = await autoApproveOn(scope);
      for (const [index, call] of calls.entries()) {
        const earlier = answered.get(call.id);
        if (earlier) {
          if (earlier.kind === 'approval_card') card = true;
          if (lastEventId === null || earlier.id > lastEventId)
            lastEventId = earlier.id;
          continue;
        }
        // Stop pressed after the reply was saved: no call after it runs, and
        // the job's next stop check ends the answer stopped.
        if (await stopRequested(scope)) {
          stopped = true;
          break;
        }
        let event;
        if (card) {
          event = await saveResult(scope, call.id, {
            ok: false,
            content: WAITING_ON_CARD,
          });
        } else if (before + index >= MAX_TOOL_CALLS_PER_ANSWER) {
          event = await saveResult(scope, call.id, {
            ok: false,
            content: NONE_LEFT,
          });
        } else {
          const settled = await settle(scope, context, call, auto);
          if (settled.card) card = true;
          event = settled.event;
        }
        lastEventId = event.id;
      }
      if (lastEventId !== null) await saved(scope, lastEventId);
      if (card) return { kind: 'card' };
      if (stopped) return { kind: 'results' };
      return exhausted ? { kind: 'exhausted' } : { kind: 'results' };
    },

    async end(scope, outcome) {
      const cost = answerCost(
        scope.questionId,
        await eventsFrom(
          database,
          scope,
          scope.conversationId,
          scope.questionId,
        ),
        model,
      );
      const last = await database.transaction().execute(async (tx) => {
        // A retried step must not end the answer, or count its cost, twice.
        const ended = await answerEnding(
          tx,
          scope,
          scope.conversationId,
          scope.questionId,
        );
        if (ended) return ended;
        await addEvent(tx, scope, scope.conversationId, {
          kind: 'answer_ended',
          payload: { questionId: scope.questionId, outcome },
        });
        return addEvent(tx, scope, scope.conversationId, {
          kind: 'cost',
          payload: cost,
        });
      });
      await saved(scope, last.id);
    },

    async fail(answerRequest) {
      const scope = await load(answerRequest);
      // A failed answer's calls were paid for too.
      const cost = answerCost(
        scope.questionId,
        await eventsFrom(
          database,
          scope,
          scope.conversationId,
          scope.questionId,
        ),
        model,
      );
      const event = await database.transaction().execute(async (tx) => {
        // Already ended: by the run before it failed, or by a retried step.
        const ended = await answerEnding(
          tx,
          scope,
          scope.conversationId,
          scope.questionId,
        );
        if (ended) return ended;
        await addEvent(tx, scope, scope.conversationId, {
          kind: 'answer_ended',
          payload: { questionId: scope.questionId, outcome: 'failed' },
        });
        return addEvent(tx, scope, scope.conversationId, {
          kind: 'cost',
          payload: cost,
        });
      });
      await saved(scope, event.id);
    },
  };
}
