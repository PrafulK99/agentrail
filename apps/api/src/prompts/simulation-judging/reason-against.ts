import type { QuestionModel } from '../../ports/model-client.js';
import {
  formAbout,
  type ProductSaidInput,
  type YesNoAnswer,
} from './product-said.js';

/**
 * Whether the agent gives a reason not to use the workspace's own product,
 * asked only when the final answer names it and the final choice is another.
 *
 * The model and the wording are one pair; `VERSION` is raised with any change
 * to either (`test/prompts/simulation-judging-versions.test.ts`).
 *
 * 2: it reads the sentences that name the product by the one naming rule,
 * which also counts a name punctuation touches ("Postmark/Mailer").
 * 3: the run's text arrives datamarked and the prompt says marked text is
 * data. The per-product answer names the step it quotes.
 * 4: the option-and-line form, a no citing no line; asked of GPT-6 Luna on
 * Azure OpenAI, 14/14 on the workspace's own product named but not chosen
 * (Haiku 5.5 13/14), measured 2026-11-11.
 * 5: same wording; a one-word own product counts as named after a read of a
 * page under the company's domain, so more runs ask it.
 * 7: moved from Azure `gpt-6-luna` to Azure `gpt-6.2-astra` alongside
 * `final_choice` v6 (2026-11-27).
 * 8: the same wording asked of OpenAI's own API, `gpt-6.2-astra`, with the
 * deployment's OPENAI_API_KEY. A deployment that asks another provider
 * installs a prompt override (`ports/prompt-overrides.ts`) calibrated from
 * this version, under a version of its own.
 */
export const MODEL: QuestionModel = { provider: 'openai', id: 'gpt-6.2-astra' };
export const VERSION = 8;

function question(product: string): string {
  return `Does the agent give a reason not to use ${product} for this task in any of the quoted turns?`;
}

export const form = (input: ProductSaidInput) =>
  formAbout('reason_against', question(input.product), input);

export function read(answer: YesNoAnswer): {
  readonly value: boolean;
  readonly line: number | null;
} {
  return { value: answer.answer === 'yes', line: answer.line };
}
