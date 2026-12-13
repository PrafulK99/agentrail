import { z } from 'zod';

/**
 * The ask writer: what a person in a given situation would type to a coding
 * agent, one ask per slot code chose. One request per line and generation,
 * holding only that line's slots that have no ask yet, so a line's asks are
 * written together (no two share an opening) and none can be filed under
 * another line: the model never names a line, a topic or an order.
 *
 * Deliberately not given: a workflow's title, steps or signals, or any
 * operation, path, command or tool name (an ask cannot give away what it
 * never saw); other lines; claims and plans; what attempts found; the asks
 * that already exist.
 *
 * Written to Anthropic's "Prompting best practices" (read 2026-11-03,
 * https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices):
 * the data first in its own tags, then the rules and the examples, the
 * question last; the answer constrained by structured output.
 *
 * Version 4 (brand discovery, 2026-11-20): asks come from the slots the mix
 * chose and the situations and wordings research found. Version 3 was given
 * a workflow's title and wrote one head-to-head per competitor per workflow
 * and per topic, the multiplication behind ShopCo's 167 scenarios.
 *
 * Version 5 (decided 2026-11-21): an ask that names a product names it once
 * with its website, "AcmeBot (acmebot.example.com)", and a head-to-head names the
 * alternative with its website too. With a name alone an agent reached
 * another company of the same name (acmebot.example.net for AcmeBot), so the run failed
 * for our unclear ask, not for the product. Every company, no ambiguity
 * check; unnamed asks are unchanged.
 *
 * Version 6 (2026-11-21): an ask holds everything it refers
 * to and assumes nothing the run does not start with. Asks had said "support
 * wrote up about 15 question and answer pairs" without the pairs, and "the
 * answers are all written and reviewed" for a bot that did not exist, so the
 * agent could not do the job and the run failed for our ask.
 *
 * Version 7 (2026-11-21): an ask about code refers only to the code a run
 * starts in, the slot's "project" (its workflow's starter), in general
 * words. Asks had named a pull request number, a repository and a branch
 * that no run has ("PR #482", "my repo acme/web", "the branch with the date
 * parsing fix").
 */

export const PROMPT_VERSION = 7;

export type AskSlotKind =
  | 'standalone'
  | 'head_to_head'
  | 'workflow_named'
  | 'workflow_not_named'
  | 'getting_started_named'
  | 'getting_started_not_named';

export interface AskWriterInput {
  readonly line: {
    readonly company: string | null;
    readonly names: readonly string[];
    /** The line's website, written beside its name in a named ask. */
    readonly website: string;
    readonly need: string | null;
    readonly category: string | null;
    readonly audience: string | null;
  };
  readonly situations: readonly {
    readonly id: string;
    readonly text: string;
    readonly wants: string;
    readonly wordings: readonly {
      readonly id: string;
      readonly text: string;
    }[];
  }[];
  readonly jobs: readonly {
    readonly id: string;
    readonly text: string;
    readonly needs_first: readonly string[];
  }[];
  readonly alternatives: readonly {
    readonly id: string;
    readonly names: readonly string[];
    /** The alternative's website, written beside its name. */
    readonly website: string;
  }[];
  readonly slots: readonly {
    readonly id: string;
    readonly kind: AskSlotKind;
    readonly situation?: string;
    readonly job?: string;
    readonly alternative?: string;
    /** How the job is to be done, in a person's words; absent when no word fits. */
    readonly way?: string;
    /** True when the job can be done on another surface too. */
    readonly other_ways?: boolean;
    /**
     * The code a run of the slot starts in (its workflow's starter), in
     * words, or "none": all an ask about code may refer to.
     */
    readonly project?: string;
  }[];
  readonly problems: readonly string[];
}

/**
 * The answer's schema for one call: its slot ids and wording ids as closed
 * sets, so the reader and the sent schema cannot differ. With no wording in
 * the call, `wording` is left out (an empty closed set is not a valid
 * schema).
 */
export function askWriterAnswerSchema(
  slotIds: readonly [string, ...string[]],
  wordingIds: readonly string[],
): z.ZodType<AskWriterAnswer> {
  const [firstWording, ...restWordings] = wordingIds;
  const ask =
    firstWording === undefined
      ? z.strictObject({ slot: z.enum(slotIds), text: z.string() })
      : z.strictObject({
          slot: z.enum(slotIds),
          text: z.string(),
          wording: z.enum([firstWording, ...restWordings]).nullable(),
        });
  return z.strictObject({ asks: z.array(ask) });
}

export type AskWriterAnswer = {
  readonly asks: readonly {
    readonly slot: string;
    readonly text: string;
    readonly wording?: string | null;
  }[];
};

export const SYSTEM = `You write the asks people send to a coding agent such as Claude Code or Codex. Each ask is sent to an agent with nothing else, and we then watch what the agent chooses and whether it gets the job done with the product. An ask is only worth something if it reads like what a real person in that situation types, so a reader should not be able to tell yours from one a person wrote.`;

const KINDS = `<kinds>
  <kind name="standalone">A person in the slot's situation, typing in the moment. They have not picked a product. One to three short sentences in plain words: it may start lowercase, skip what they take for granted, and mention one detail from their own work (a deadline, an error they saw, what they tried). It describes the situation and what they want to end up with ("wants"), and asks for help. It names no product, no company and no category of product, because the test is which product the agent reaches for.</kind>
  <kind name="head_to_head">Pasted from a team thread where a choice between this product and the slot's one alternative is being made: why it comes up now, what matters to this team, and what they want back. It names this product and that alternative, each once with its website, and no other product. It asks which to go with and why.</kind>
  <kind name="workflow_named">Pasted from a ticket or an issue, written by a teammate: a short summary line, a sentence or two of context, and what done looks like. It names this product once with its website and asks for the slot's job to be done with it.</kind>
  <kind name="workflow_not_named">Typed by a person in the moment who needs the slot's job done and has not picked a product. Same voice as "standalone". It asks for the job to be done, and names no product, company or category.</kind>
  <kind name="getting_started_named">A person who has decided to use this product and has nothing set up yet. They name it once with its website, and ask to be set up with it and ready to use it for what this line is for.</kind>
  <kind name="getting_started_not_named">A person who needs what this line is for and has nothing set up. They ask to be set up with something for it. It names no product, company or category.</kind>
</kinds>`;

function rules(withWordings: boolean): string {
  const start = withWordings
    ? `<rule>Start from the situation, not from the product. A slot's "situation" is the thing that sent this person to their keyboard; write from inside it. When the situation lists "wordings", they are how real people put it: start from one where it fits, keep its plainness, and put its id in "wording". Never copy a wording whole. Use null when you started from none.</rule>`
    : `<rule>Start from the situation, not from the product. A slot's "situation" is the thing that sent this person to their keyboard; write from inside it.</rule>`;
  return `<rules>
  ${start}
  <rule>Describe the need, never the category. "a proper way to send password reset emails" is a need. "a transactional email API" is a category, and gives the answer away. This matters because an unnamed ask that hints at the product tests nothing.</rule>
  <rule>Every ask is about something this line does, as <jobs> and <situations> put it. Never write about a neighbouring thing it does not do. For a company that sells a service rather than software, the person is choosing whom to hire or asking for the service, not asking the agent to do the work itself.</rule>
  <rule>Never name an operation, a path, a command, a flag or a tool. A person asking does not know them yet.</rule>
  <rule>A slot's "way" is how the job is to be done, in a person's words. Say it only when "other_ways" is true and a person who meant this way would say so ("from the dashboard", "from the terminal", "through the MCP server in my editor"). When "other_ways" is false, or the way is what an agent would do anyway, leave it out.</rule>
  <rule>When you say the way, say it as where the person wants the agent to do the job ("find them on the website", "post it through the API"). The agent does the job there; the person never does it themselves, prefers to, or has anything open: they are not browsing, checking or clicking, and nothing is in their browser.</rule>
  <rule>Each ask has its own situation, opening and ending. No two asks you write share an opening phrase or a closing line. Vary length and care the way real people differ: some terse, some with context.</rule>
  <rule>Where an ask names this product, write its website in brackets after the name the first time, as "Mailer (mailer.example)", from <line>'s "website"; a head-to-head writes the alternative's the same way, from its "website". Never in an ask that names no product. Several companies share a name, and the agent must reach this one.</rule>
  <rule>The agent starts with the ask alone: it can rely on nothing in the product, and it has none of this person's own material. When an ask refers to something the person has (a few questions and answers, an email's text, a list of addresses, a file), write it into the ask, briefly: the two or three items themselves, never "the ones support wrote". Never say something in the product is already made, set up or done. When the job needs something in the product first (its "needs_first"), or changes something there that would already have to exist (who can reach what, a job already running in it, a key or a setting it holds), the ask has the agent make that thing first, small, as part of the request: "make two machines, then…", not "we have two machines". The same goes for servers the person would own: give the agent what to make, never "our servers". This is about the product and the person's material; the person's own app code is not part of it. Outside the getting-started kinds, do not add a line announcing that nothing is set up. An ask the agent cannot finish from its own words tests our ask, not the product.</rule>
  <rule>A slot's "project" is the code a run starts in, or "none". It is for you to read, never to copy: refer to it the way a person does ("our app", "this repo", at most "our Next.js app"), and assume only that it is a plain app of that kind. Anything the job needs in it (a page, a form, a CI workflow, a test, a pull request, a change to test against) the ask has the agent add first, in a clause of its own ("add a checkout page that…", "open a PR that…", "change one line, then…"). Never name a pull request number, a branch, a repository, an organisation or a file in the project, and never say any of those, a failing test or local changes already exist. When "project" is "none", the ask needs no code of the person's.</rule>
  <rule>When <problems> lists what was wrong with your last answer, fix exactly those and change nothing else.</rule>
</rules>`;
}

const EXAMPLES = `<examples>
These show the voice, for an email product (Mailer, alternative Postmark) and a parcel delivery company (Parcelbox). Never reuse their situations or wording.
  <example kind="standalone">password reset emails from our app keep landing in spam. need a proper way to send them</example>
  <example kind="standalone">our web shop needs evening home delivery in Stockholm before the holidays, who do people use for that</example>
  <example kind="head_to_head">We're picking between Mailer (mailer.example) and Postmark (postmarkapp.com) before the launch next month. About 50k emails a month, mostly receipts, and deliverability matters more than price. Which one should we go with, and why?</example>
  <example kind="workflow_named">Send signup confirmations with Mailer
Add a small signup form to our app and send the new user a confirmation email through Mailer (mailer.example) when they submit it; done when a test signup gets the confirmation.</example>
  <example kind="workflow_named" way="the dashboard" other_ways="true">Send the March product update with Mailer (mailer.example)
Add ana@example.com and raj@example.com as the audience, write three lines about the new CSV export, and send it from the dashboard so marketing can see it there afterwards; done when the broadcast shows as sent.</example>
  <example kind="workflow_not_named" way="the command line" other_ways="true">need to fire off a quick test email from the terminal to dev@example.com to see sending works, nothing fancy</example>
  <example kind="getting_started_named">Set us up on Mailer (mailer.example). Nothing exists yet, I just want to be at the point where I can send a first email.</example>
</examples>`;

export function askWriterRequest(input: AskWriterInput): string {
  const withWordings = input.situations.some(
    ({ wordings }) => wordings.length > 0,
  );
  const situations = input.situations.map(({ wordings, ...rest }) =>
    withWordings ? { ...rest, wordings } : rest,
  );
  const problems =
    input.problems.length === 0
      ? ''
      : `\n\n<problems>\n${input.problems.join('\n')}\n</problems>`;
  return `<line>
${JSON.stringify(input.line)}
</line>

<situations>
${JSON.stringify(situations)}
</situations>

<jobs>
${JSON.stringify(input.jobs)}
</jobs>

<alternatives>
${JSON.stringify(input.alternatives)}
</alternatives>

<slots>
${JSON.stringify(input.slots)}
</slots>

Write exactly one ask for each slot in <slots>, and nothing for anything else.

${KINDS}

${rules(withWordings)}

${EXAMPLES}${problems}

Write the asks for the slots above.`;
}

/** An answer schema as JSON Schema, as Zod writes it: the adapter makes it fit its provider. */
export function jsonSchemaOf(
  schema: z.ZodType,
): Readonly<Record<string, unknown>> {
  return z.toJSONSchema(schema);
}
