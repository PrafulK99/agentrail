import { z } from 'zod';

/**
 * The prompt that names and categorises a community company from the homepage its public scan read. Claude Haiku 4.5 was the
 * most accurate and the steadiest of three models in the category lab
 * (2026-10-16): on 29 listed companies, 87 of 87 categories and 86 of 87
 * names right over three tries; on 50 companies the list was not written
 * from, 2 categories wrong and 4 left without one. A change of wording is a
 * new version.
 *
 * Written to Anthropic's prompting best practices
 * (https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices):
 * - Be clear and direct (#be-clear-and-direct): the two answers as numbered
 *   steps, each with what to answer when the page does not say.
 * - Add context (#add-context-to-improve-performance): each category comes
 *   with the operators' description of what belongs in it.
 * - Structure with XML tags (#structure-prompts-with-xml-tags): each input in
 *   its own tag, the instructions in theirs.
 * - Long context (#long-context-prompting): the homepage text first, the
 *   categories and instructions after it.
 * - The lab's one rule against its common miss: a product built with AI, or
 *   run by AI agents, belongs to the category of the industry it serves, not
 *   to "AI" -- an AI uranium-discovery company is not an AI company.
 * - Structured output
 *   (https://platform.claude.com/docs/en/build-with-claude/structured-outputs):
 *   the category is an enum of the list's names and `none`, so an answer off
 *   the list cannot arrive; the answer is read back through the same shape.
 */
export const COMPANY_CATEGORY_PROMPT = {
  id: 'company-category',
  version: 1,
} as const;

/** The model's word for "none of them" and "the page does not say". */
export const NONE = 'none';

export const COMPANY_CATEGORY_SYSTEM =
  "You file a company on a public leaderboard of companies. You read the company's homepage as an AI agent fetched it.";

/** The answer's shape: one of these categories' names or `none`, and a name or `none`. */
export function companyCategoryAnswerSchema(names: readonly string[]) {
  return z
    .object({
      category: z.enum([...names, NONE]),
      name: z.string(),
    })
    .strict();
}

/**
 * The same shape as the JSON schema structured output constrains the answer
 * to, written out as the category lab sent it. The SDK's Zod helper (0.127.0)
 * turns an enum into a description the model may ignore, so it is not used.
 */
export function companyCategoryOutputSchema(names: readonly string[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['category', 'name'],
    properties: {
      category: { type: 'string', enum: [...names, NONE] },
      name: { type: 'string' },
    },
  };
}

/** XML text: the characters that would end a tag early are escaped. */
function escaped(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** The user message: the homepage first, then the categories and the task. */
export function companyCategoryMessage(input: {
  readonly domain: string;
  readonly title: string;
  readonly text: string;
  readonly categories: readonly {
    readonly name: string;
    readonly description: string | null;
  }[];
}): string {
  return `<domain>${escaped(input.domain)}</domain>
<homepage_title>${escaped(input.title)}</homepage_title>
<homepage_text>
${escaped(input.text)}
</homepage_text>

<categories>
${input.categories
  .map(({ name, description }) =>
    description
      ? `- ${escaped(name)}: ${escaped(description)}`
      : `- ${escaped(name)}`,
  )
  .join('\n')}
</categories>

<instructions>
From the company's homepage above, answer two things.
1. category: the one category from the list that best describes the company's main product. Choose by the industry or job the product serves for its customers: a product built with AI or run by AI agents belongs to that industry's category. If none of them fits, or the page does not say what the company sells (a placeholder page, or only a slogan), answer ${NONE}.
2. name: the company's or product's own name, spelled and capitalised as the homepage writes it, without taglines or the domain ending. If the page does not name it, answer ${NONE}.
</instructions>`;
}
