import { describe, expect, it } from 'vitest';

import { answerCost } from '../../src/modules/ask-agentrail/answer-cost.js';
import type { EventOf } from '../../src/modules/ask-agentrail/repository.js';

const QUESTION = '00000000-0000-4000-8000-000000000001';
const TERRA = { provider: 'azure', model: 'gpt-6.1-terra' } as const;

/** A finished reply: 200,000 tokens in, none cached, and 100,000 out. */
function reply(
  id: string,
  model: EventOf<'model_reply'>['payload']['model'],
): EventOf<'model_reply'> {
  return {
    id,
    kind: 'model_reply',
    payload: {
      content: [{ type: 'text', text: 'You have 5 tags.' }],
      stopReason: 'end_turn',
      usage: {
        input_tokens: 200_000,
        output_tokens: 100_000,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: null,
      },
      ...(model === undefined ? {} : { model }),
    },
    createdAt: new Date('2026-11-01T09:00:00.000Z'),
  };
}

describe("Ask Agentrail's answer cost", () => {
  // Fails if someone prices every reply as the chat's model now: an answer
  // Claude began before the switch, finished or left at a card, would be
  // counted at Terra's prices, or the other way round after a rollback.
  it('prices each reply as the model that wrote it', () => {
    const cost = answerCost(
      QUESTION,
      [
        // Saved before replies named their model: Claude Haiku 5.5.
        reply('02', undefined),
        reply('03', { provider: 'azure', name: 'gpt-6.1-terra' }),
      ],
      TERRA,
    );

    expect(cost).toMatchObject({
      questionId: QUESTION,
      model: 'claude-haiku-5-5 + gpt-6.1-terra',
      inputTokens: 400_000,
      outputTokens: 200_000,
    });
    // Haiku above its 100,000 tier: $0.50 in, $2.50 out a million = $0.35.
    // Terra: $1 in, $5 out a million = $0.70.
    expect(cost.dollars).toBeCloseTo(1.05, 10);
  });
});
