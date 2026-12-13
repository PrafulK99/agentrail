import { simulationPersonaViaSchema } from '@agentrail/contracts';
import { z } from 'zod';

import type { ClassifiedEvent } from './session-rendering.js';

/**
 * The line a run's image writes into the agent's record when the default
 * persona answered one of the agent's questions:
 * `{"type":"argus.persona","persona":"default","via":...,"asked":...,"reply":...}`,
 * with `failed` when it could not answer. The image wrote it, not the agent,
 * so it is read the same way whichever agent ran.
 */
const personaLineSchema = z.object({
  type: z.literal('argus.persona'),
  via: simulationPersonaViaSchema,
  asked: z.string(),
  reply: z.string().nullable(),
  failed: z.string().optional(),
});

/**
 * A persona line becomes a `user` row: the developer speaking to the agent.
 * Anything else, a malformed persona line among it, is left to the agent's
 * grammar and renders as it would have.
 */
export function classifyPersonaEvent(
  event: unknown,
): ClassifiedEvent | undefined {
  const parsed = personaLineSchema.safeParse(event);
  if (!parsed.success) return undefined;
  const { via, asked, reply, failed } = parsed.data;
  return {
    kind: 'user',
    content: [
      {
        type: 'persona',
        via,
        asked,
        reply,
        ...(failed === undefined ? {} : { failed }),
      },
    ],
  };
}
