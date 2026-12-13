// logo.dev is asked by domain. Catalogue providers are exact keys; a model
// name is matched when the page only has the name people see.
const PROVIDER_DOMAINS: Readonly<Record<string, string>> = {
  anthropic: 'anthropic.com',
  openai: 'openai.com',
  azure: 'azure.microsoft.com',
  google: 'google.com',
  gemini: 'gemini.google.com',
  xai: 'x.ai',
  grok: 'x.ai',
  mistral: 'mistral.ai',
  meta: 'meta.com',
  amazon: 'aws.amazon.com',
  bedrock: 'aws.amazon.com',
  cloudflare: 'cloudflare.com',
  openrouter: 'openrouter.ai',
  cohere: 'cohere.com',
  deepseek: 'deepseek.com',
  perplexity: 'perplexity.ai',
  cursor: 'cursor.com',
  microsoft: 'microsoft.com',
};

const MODEL_DOMAINS: readonly (readonly [RegExp, string])[] = [
  [/anthropic|claude|sonnet|opus|haiku/i, 'anthropic.com'],
  [/openai|chatgpt|\bgpt(?:[-.\d]|\b)|codex/i, 'openai.com'],
  [/gemini/i, 'gemini.google.com'],
  [/\bgrok\b|\bxai\b/i, 'x.ai'],
  [/mistral/i, 'mistral.ai'],
  [/\bllama\b/i, 'llama.meta.com'],
  [/deepseek/i, 'deepseek.com'],
  [/\bmuse\b/i, 'meta.com'],
  [/perplexity/i, 'perplexity.ai'],
  [/cohere/i, 'cohere.com'],
  [/cursor/i, 'cursor.com'],
];

/** The logo.dev domain for a provider id or a model name, when one is known. */
export function providerDomain(
  ...parts: readonly (string | null | undefined)[]
): string | undefined {
  const values = parts.filter(
    (part): part is string =>
      part !== undefined && part !== null && part.trim() !== '',
  );
  for (const part of values) {
    const exact = PROVIDER_DOMAINS[part.trim().toLowerCase()];
    if (exact !== undefined) return exact;
  }
  const text = values.join(' ');
  if (text.length === 0) return undefined;
  for (const [pattern, domain] of MODEL_DOMAINS) {
    if (pattern.test(text)) return domain;
  }
  return undefined;
}
