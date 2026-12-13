/**
 * Published list prices, USD per million tokens (input, output), standard
 * tier, read from each provider's own pricing page on 2026-11-04. `score`
 * multiplies the tokens each answer reported by these to give measured spend;
 * a model missing here is reported with its tokens and no dollars. Update a
 * row when its provider's page changes.
 */
export const PRICES: Readonly<
  Record<string, { readonly input: number; readonly output: number }>
> = {
  'anthropic:claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'anthropic:claude-sonnet-5-5': { input: 2, output: 10 },
  'openai:gpt-6-luna': { input: 0.1, output: 0.5 },
  'openai:gpt-6.1-sol': { input: 2, output: 10 },
  // Azure's Global Standard rates, the same as OpenAI's (azurespeed.com,
  // 2026-11-10: Microsoft's own page showed no values that day).
  'azure:gpt-6-luna': { input: 0.1, output: 0.5 },
  'azure:gpt-6.1-sol': { input: 2, output: 10 },
  // 1.50 / 7.50 from 2027-01-01.
  'google:gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'google:gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'openrouter:qwen/qwen3.8-flash': { input: 0.15, output: 0.47 },
  // OpenRouter's most common provider price; the serving provider decides.
  'openrouter:deepseek/deepseek-v4.1-flash': { input: 0.3, output: 1.2 },
  // Workers AI bills neurons; these are Cloudflare's per-token conversions.
  'cloudflare:clef-flash': { input: 0.038, output: 0 },
  'cloudflare:clef': { input: 0.24, output: 0 },
  'workers-ai:@cf/google/gemma-4-26b-a4b-it': { input: 0.1, output: 0.3 },
};

export function spendOf(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number | null {
  const price = PRICES[model];
  if (price === undefined) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1e6;
}
