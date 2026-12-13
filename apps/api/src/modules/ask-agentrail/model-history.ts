import { z } from 'zod';

import type {
  ConversationMessage,
  ModelBlock,
} from '../../ports/ask-agentrail-model.js';
import type { ConversationEvent, EventOf } from './repository.js';

/**
 * The conversation as the model reads it, rebuilt from its events: a
 * question is the person's turn, a reply the model's own blocks as it
 * returned them, and each tool result answers its call. Cards, decisions,
 * stops, ratings, costs and endings are the product's, not the model's.
 */

/** What the model reads for a change the person rejected. */
export const CHANGE_REJECTED =
  'The person rejected this change, so it was not made. Do not ask for it again unless they ask.';

/**
 * What the model reads for a call whose answer failed before its result was
 * saved: a provider refuses a call with no result after it.
 */
export const NOT_FINISHED = 'Not run: this answer could not finish.';

/** The person's question, with the page they asked from and the day. */
export function questionText(question: EventOf<'question'>): string {
  const { pageContext, text } = question.payload;
  const lines = [
    `Page: ${pageContext.label}`,
    `Path: ${pageContext.path}`,
    ...(pageContext.from === undefined ? [] : [`From: ${pageContext.from}`]),
    ...(pageContext.to === undefined ? [] : [`To: ${pageContext.to}`]),
    ...(pageContext.record === undefined
      ? []
      : [
          // Kind and id only: the name is written from researched
          // content, and the chat reads the record itself.
          `On screen: ${pageContext.record.kind} ${pageContext.record.id}`,
        ]),
  ];
  const day = question.createdAt.toISOString().slice(0, 10);
  return `<page_context>\n${lines.join('\n')}\n</page_context>\nToday is ${day} (UTC).\n\n${text}`;
}

const callIdSchema = z.looseObject({ id: z.string() });

type Turn = readonly ['user' | 'assistant', ModelBlock];

/**
 * A rejected change has no result of its own: the model reads the rejection
 * in its place, whether the person clicked Reject or sent a new question
 * while the card waited.
 */
function rejectionOf(
  decision: EventOf<'decision'>,
  cards: ReadonlyMap<string, EventOf<'approval_card'>>,
  answered: ReadonlySet<string>,
): Turn[] {
  const card = cards.get(decision.payload.cardId);
  if (
    !card ||
    decision.payload.approved ||
    answered.has(card.payload.toolUseId)
  )
    return [];
  return [
    [
      'user',
      {
        type: 'tool_result',
        tool_use_id: card.payload.toolUseId,
        content: CHANGE_REJECTED,
        is_error: true,
      },
    ],
  ];
}

/** What one event adds to the model's history, in its turn. */
function turnsOf(
  event: ConversationEvent,
  cards: ReadonlyMap<string, EventOf<'approval_card'>>,
  answered: ReadonlySet<string>,
  results: ReadonlySet<string>,
): Turn[] {
  switch (event.kind) {
    case 'question':
      return [['user', { type: 'text', text: questionText(event) }]];
    case 'model_reply':
      // A stopped reply (no stop reason) may end inside a block -- a
      // thinking block with no signature yet, a call with half its input --
      // which the provider would refuse back. What the person read of it is
      // its text.
      if (event.payload.stopReason === null)
        return event.payload.content
          .filter((block) => block.type === 'text')
          .map((block) => ['assistant', block]);
      return [
        ...event.payload.content.map((block): Turn => ['assistant', block]),
        ...event.payload.content.flatMap((block): Turn[] => {
          if (block.type !== 'tool_use') return [];
          const { id } = callIdSchema.parse(block);
          if (answered.has(id)) return [];
          return [
            [
              'user',
              {
                type: 'tool_result',
                tool_use_id: id,
                content: NOT_FINISHED,
                is_error: true,
              },
            ],
          ];
        }),
      ];
    case 'tool_result':
      return [
        [
          'user',
          {
            type: 'tool_result',
            tool_use_id: event.payload.toolUseId,
            content: event.payload.content,
            is_error: !event.payload.ok,
          },
        ],
      ];
    case 'decision':
      return rejectionOf(event, cards, results);
    // The product's own events; a compaction is read as its block, first.
    case 'approval_card':
    case 'stop':
    case 'answer_ended':
    case 'cost':
    case 'rating':
    case 'deleted':
    case 'compaction':
      return [];
  }
}

/**
 * The messages for `events`, which start at the newest compaction's question
 * when there is one, with that compaction's block first. Blocks of one role
 * in a row are one message.
 */
export function modelHistory(
  events: readonly ConversationEvent[],
  compaction: ModelBlock | null,
): ConversationMessage[] {
  const results = new Set(
    events.flatMap((event) =>
      event.kind === 'tool_result' ? [event.payload.toolUseId] : [],
    ),
  );
  const cards = new Map(
    events.flatMap((event) =>
      event.kind === 'approval_card' ? [[event.id, event] as const] : [],
    ),
  );
  // A call is answered by its result or, for a rejected change, by the
  // rejection read at its decision; any other gets `NOT_FINISHED`.
  const answered = new Set([
    ...results,
    ...events.flatMap((event) => {
      const card =
        event.kind === 'decision' && !event.payload.approved
          ? cards.get(event.payload.cardId)
          : undefined;
      return card ? [card.payload.toolUseId] : [];
    }),
  ]);
  const turns: Turn[] = [
    ...(compaction ? [['user', compaction] as const] : []),
    ...events.flatMap((event) => turnsOf(event, cards, answered, results)),
  ];
  const messages: { role: 'user' | 'assistant'; content: ModelBlock[] }[] = [];
  for (const [role, block] of turns) {
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(block);
    else messages.push({ role, content: [block] });
  }
  return messages;
}
