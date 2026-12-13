import { z } from 'zod';

/**
 * The prompt that writes the company's main product term for the brand
 * search, which searches "<brand> <main product>" ("Mailer Email API").
 * Claude Haiku 5.5 came closest to the reference terms in the product-term
 * lab (2026-10-11), writing rather than picking. A change of wording is a
 * new version: the id and version are stored with every answer.
 *
 * Written to Anthropic's prompting best practices
 * (https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices):
 * - Be clear and direct (#be-clear-and-direct): the task as numbered steps,
 *   with the output's form and length stated.
 * - Add context (#add-context-to-improve-performance): the instructions say
 *   why the term exists -- it is appended to the company's name for a web
 *   search -- so the model can judge what a searcher would type.
 * - Use examples (#use-examples-effectively): four, in <example> tags inside
 *   <examples>, taken only from reference searches for sites outside the
 *   evaluation set (clerk.com, workos.com, langchain.com,
 *   crewai.com), so no evaluated answer leaks into the prompt.
 * - Structure with XML tags (#structure-prompts-with-xml-tags): each input in
 *   its own tag, instructions and examples in theirs.
 * - Long context (#long-context-prompting): the homepage text first, the
 *   instructions and examples after it.
 * - Say what to do instead of what not to do
 *   (#control-the-format-of-responses): an explicit answer for a page that
 *   names no product (null), and "write it without the company's name"
 *   with the reason.
 * - Structured output: the answer is constrained to a JSON schema
 *   (https://platform.claude.com/docs/en/build-with-claude/structured-outputs),
 *   which Claude Haiku 5.5 supports; thinking is off, which is fine for JSON
 *   output with no tools
 *   (https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5#json-output-with-your-own-tools).
 */
export const PRODUCT_TERM_PROMPT = {
  id: 'product-term',
  version: 2,
} as const;

/** How much of the homepage's visible text is read, as the lab read it. */
export const PRODUCT_TERM_TEXT_CHARACTERS = 4_000;

export const PRODUCT_TERM_SYSTEM =
  "You name what a company sells, in the words a person would type into a web search to find that product. You read the company's homepage as an AI agent fetched it.";

/** The answer's shape: the term, or null when the page names no product. */
export const productTermAnswerSchema = z.object({
  term: z.string().nullable(),
});

/**
 * The same shape as the JSON schema structured output constrains the answer
 * to, written out as the product-term lab sent it (the SDK's Zod helper's
 * output for the schema above, 0.127.0, without the `$schema` note it moves
 * into a description), so every provider is sent the same schema.
 */
export const PRODUCT_TERM_OUTPUT_SCHEMA = {
  type: 'object',
  properties: { term: { type: ['string', 'null'] } },
  additionalProperties: false,
  required: ['term'],
} as const;

const EXAMPLES = [
  ['Clerk', 'authentication'],
  ['WorkOS', 'Authentication API'],
  ['LangChain', 'agent framework'],
  ['CrewAI', 'agent orchestration'],
] as const;

/** XML text: the characters that would end a tag early are escaped. */
function escaped(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** The user message: the homepage first, then the task and the examples. */
export function productTermMessage(input: {
  readonly company: string;
  readonly title: string;
  readonly text: string;
}): string {
  return `<company_name>${escaped(input.company)}</company_name>
<homepage_title>${escaped(input.title)}</homepage_title>
<homepage_text>
${escaped(input.text.slice(0, PRODUCT_TERM_TEXT_CHARACTERS))}
</homepage_text>

<instructions>
We will search the web for the company's name followed by your term, the way a person who wants the company's main product would search for it, to see whether the company's own site comes up. Write that term:
1. Read the homepage title and text, and decide what the company's main product is.
2. Name that product in 2 to 4 plain words a person would type into a search box, usually its category, as in the examples below.
3. Write the term without the company's name, because the search already starts with the name.
4. If the page does not say what the company offers (a placeholder page, or only a slogan with no product), answer with term set to null, and the search uses the company's name alone.
</instructions>

<examples>
${EXAMPLES.map(
  ([company, term]) =>
    `<example>\n<company_name>${company}</company_name>\n<term>${term}</term>\n</example>`,
).join('\n')}
</examples>`;
}
