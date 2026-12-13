import { z } from 'zod';

import type { ModelQuestion } from '../../ports/model-client.js';

/** Measured cause-classification route from the November 27, 2026 benchmark. */
export const RECOMMENDATION_CAUSE_MODEL_ROUTE = 'anthropic:claude-haiku-5-5';

export const MODEL_RECOMMENDATION_CAUSES = [
  'couldnt_find_it',
  'wrong_or_stale_content',
  'unhelpful_error',
  'missing_surface',
  'unexpected_naming',
] as const;

export const recommendationCauseAnswerSchema = z.strictObject({
  isProductProblem: z.boolean().default(true),
  cause: z.enum([...MODEL_RECOMMENDATION_CAUSES, 'none']),
  summary: z.string().nullable().default(null),
  reason: z.string(),
});

export interface RecommendationCausePromptInput {
  readonly productName: string;
  readonly stage: string;
  readonly surface: string;
  readonly whatHappened: string;
  readonly place: string;
  readonly askText: string | null;
  readonly choices: readonly {
    readonly product: string;
    readonly runs: number;
  }[];
  readonly request: string | null;
  readonly reply: {
    readonly status: number | null;
    readonly text: string | null;
  } | null;
  readonly quote: string | null;
}

const SYSTEM = `You triage and classify a recorded AI coding agent problem with a product.

1. Decide "isProductProblem" (boolean):
   - false if the recorded failure is NOT a real product problem for users: e.g. a background docs/website analytics or telemetry beacon, an expected login/OTP/email-verification/auth gate, or an agent's own invalid input / duplicate-email mistake.
   - true otherwise.

2. If isProductProblem is true, pick "cause" ONLY from these six closed labels (otherwise "none"):
   - "couldnt_find_it": the agent explicitly could not find or identify the product or its relevant public page/docs.
   - "wrong_or_stale_content": the agent read the product's website or docs, and failed or rejected it because the content was inaccurate, outdated, contradicted actual capabilities, failed to document/verify features, or described the product as a demo/poor fit.
   - "unhelpful_error": the product returned an API, MCP, CLI, or web error (e.g. 400, 403, 422, 500) whose message did not explain what was wrong or how to fix it.
   - "missing_surface": a genuinely missing page, endpoint, or tool (404/410) — NOT a domain "resource not found / setup not started / session not found" state on a real endpoint.
   - "unexpected_naming": the agent hit a naming mismatch or collision — expected a different package/CLI/endpoint/tool name, or searching the brand name landed on a different product with the same name.
   - "none": abstain whenever the recorded evidence does NOT clearly prove one of the five causes above.

3. Write "summary" (string or null):
   - When isProductProblem is true and stage is "use" or "sign_up", write ONE concise, plain-English sentence stating strictly what happened in the recorded request and reply (no raw JSON, no raw HTML, no speculation, no fix promises).
   - Otherwise return null.

Never guess. Respond strictly as JSON:
{"isProductProblem":true,"cause":"<label>","summary":"<one short sentence or null>","reason":"<one short sentence>"}`;

const SCHEMA = {
  type: 'object',
  properties: {
    isProductProblem: { type: 'boolean' },
    cause: {
      type: 'string',
      enum: [...MODEL_RECOMMENDATION_CAUSES, 'none'],
    },
    summary: { type: ['string', 'null'] },
    reason: { type: 'string' },
  },
  required: ['isProductProblem', 'cause', 'summary', 'reason'],
  additionalProperties: false,
};

export function recommendationCausePrompt(
  item: RecommendationCausePromptInput,
): ModelQuestion {
  const lines = [
    `Product: ${item.productName}`,
    `Stage: ${item.stage}`,
    `Surface: ${item.surface}`,
    `What happened: ${item.whatHappened}`,
    `Place: ${item.place}`,
  ];
  if (item.askText !== null && item.askText.trim().length > 0)
    lines.push(`User ask: ${item.askText.trim()}`);
  if (item.choices.length > 0) {
    lines.push(
      `Chosen instead: ${item.choices.map((c) => `${c.product} (${c.runs})`).join(', ')}`,
    );
  }
  if (item.request !== null && item.request.trim().length > 0)
    lines.push(`Request: ${item.request.trim()}`);
  if (item.reply !== null) {
    const replySummary = [item.reply.status, item.reply.text]
      .filter((x) => x !== null && String(x).trim().length > 0)
      .join(' ');
    lines.push(`Reply: ${replySummary.length > 0 ? replySummary : '(empty)'}`);
  }
  lines.push(
    item.quote !== null && item.quote.trim().length > 0
      ? `Agent quote: "${item.quote.trim()}"`
      : 'Agent quote: (none)',
  );
  lines.push('\nClassify the root cause or return "none".');
  return {
    model:
      RECOMMENDATION_CAUSE_MODEL_ROUTE.split(':')[1] ??
      RECOMMENDATION_CAUSE_MODEL_ROUTE,
    answerSchema: { name: 'recommendation_cause', schema: SCHEMA },
    maxTokens: 400,
    system: SYSTEM,
    user: lines.join('\n'),
  };
}
