import type { PersonaVia } from './agent-adapter.ts';
import type { PersonaAnswer } from './persona-client.ts';

/**
 * The line the driver writes on stdout for every question the persona was
 * asked, between the agent's own events, so the record says who answered the
 * agent and with what. It is one JSON object on one line like every other
 * event, and its `type` is ours so no agent's grammar can mistake it for one
 * of its own events.
 *
 * `failed` is there only when the persona could not answer, and holds why:
 * the run then ends with the agent's question as its last message, and this
 * line is what says the question went unanswered rather than ignored.
 */
export function personaRecord(
  via: PersonaVia,
  asked: string,
  answer: PersonaAnswer,
): string {
  if (answer.kind === 'reply') {
    return JSON.stringify({
      type: 'argus.persona',
      persona: 'default',
      via,
      asked,
      reply: answer.reply,
    });
  }
  return JSON.stringify({
    type: 'argus.persona',
    persona: 'default',
    via,
    asked,
    reply: null,
    failed: answer.reason,
  });
}
