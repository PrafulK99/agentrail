import { requiredEnvironment } from './driver.ts';

/**
 * The providers an agent serving more than one can be handed, by the
 * catalogue's name and the variable holding the run's base URL for it, in the
 * order the entrypoint library's `choose_handed_provider` checks them.
 */
const PROVIDERS = [
  ['anthropic', 'ANTHROPIC_BASE_URL'],
  ['openai', 'OPENAI_BASE_URL'],
  ['google', 'GOOGLE_GEMINI_BASE_URL'],
  ['xai', 'XAI_BASE_URL'],
  ['deepseek', 'DEEPSEEK_BASE_URL'],
  ['meta', 'META_BASE_URL'],
] as const;

/**
 * The provider whose address the run was handed, as the entrypoint chose it,
 * and that address: the persona is asked there too.
 */
export function handedProvider(): {
  readonly provider: (typeof PROVIDERS)[number][0];
  readonly baseUrl: string;
} {
  const handed = PROVIDERS.find(
    ([, variable]) => (process.env[variable] ?? '') !== '',
  );
  if (handed === undefined) {
    throw new TypeError('the run was handed no provider base URL');
  }
  const [provider, variable] = handed;
  return { provider, baseUrl: requiredEnvironment(variable) };
}
