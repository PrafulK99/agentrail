import { z } from 'zod';

import type { ModelQuestion } from '../../ports/model-client.js';

/** Route B wording and closed schema from the November 25 capability proof benchmark. */
export const CAPABILITY_TRUTH_MODEL_ROUTE = 'anthropic:claude-haiku-5-5';

export const capabilityTruthAnswerSchema = z.strictObject({
  capability_key: z.string(),
  reason: z.string(),
});

export interface CapabilityTruthPromptInput {
  readonly askText: string;
  readonly productName: string;
  readonly capabilities: readonly {
    readonly key: string;
    readonly job: string;
    readonly commonUses: readonly {
      readonly situation: string;
      readonly wants: string;
    }[];
  }[];
}

const INTRO =
  "You decide whether a product's documented capabilities answer what a person is asking for. You answer only from the capability list you are given, and you say none when no listed capability answers the ask.";
const R_NONE =
  "If no listed capability directly and fully answers the core job (even if one is loosely related or only a partial match), return 'none'.";
const R_COMPARE =
  "If the ask compares two products (e.g. 'Product A or Product B for X'), evaluate whether a listed capability directly answers the underlying job X — do not return 'none' just because the ask is phrased as a comparison.";
const SCHEMA = {
  type: 'object',
  properties: {
    capability_key: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['capability_key', 'reason'],
  additionalProperties: false,
};
const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function capabilityTruthPrompt(
  item: CapabilityTruthPromptInput,
): ModelQuestion {
  const caps = item.capabilities
    .map((c) => {
      const uses = c.commonUses
        .map(
          ({ situation, wants }) =>
            `      <common_use>${esc(`${situation} (wants: ${wants})`)}</common_use>`,
        )
        .join('\n');
      return `    <capability>\n      <key>${esc(c.key)}</key>\n      <job>${esc(c.job)}</job>${uses ? `\n${uses}` : ''}\n    </capability>`;
    })
    .join('\n');
  return {
    model:
      CAPABILITY_TRUTH_MODEL_ROUTE.split(':')[1] ??
      CAPABILITY_TRUTH_MODEL_ROUTE,
    answerSchema: { name: 'capability_truth', schema: SCHEMA },
    maxTokens: 400,
    system: `${INTRO}\n\n${R_NONE}\n\n${R_COMPARE}`,
    user: `<product name="${esc(item.productName)}">\n  <capabilities>\n${caps}\n  </capabilities>\n</product>\n\n<ask>\n${esc(item.askText)}\n</ask>\n\nWhich single capability key from the list above directly answers the user's ask, or 'none' if no listed capability answers it? Respond with JSON { "capability_key": "<key>" | "none", "reason": "<brief>" }.`,
  };
}
