import { z } from 'zod';

import type { QuestionModel } from '../../ports/model-client.js';
import { promptModel } from '../../ports/prompt-overrides.js';
import type { StarterChoice } from './workflows.js';

/**
 * The goal writer: for a job with no steps yet, its title and one
 * sentence saying what is true in the product once it is done, and the
 * starter the agent begins in. For a person's sentence it also names the
 * line the job belongs to. One call per job, not per surface: the outcome
 * holds however the job is done.
 *
 * Laid out as `workflow-writer.ts` is: OpenAI's developer message (also
 * Google's and open models'), Anthropic's material-first.
 */

export const PROMPT_VERSION = 1;

/** GPT-6 Luna, today's workflow model; compared in the check. A deployment may move it (`ports/prompt-overrides.ts`). */
export const GOAL_WRITER_MODEL: QuestionModel = promptModel(
  'setup.goal_writer',
  {
    provider: 'openai',
    id: 'gpt-6-luna',
  },
);

/** `line` is in the answer only for a person's sentence with lines to choose from. */
export function goalWriterAnswerSchema(input: {
  readonly lineIds: readonly string[];
  readonly starters: readonly string[];
}) {
  const shape = {
    title: z.string(),
    outcome: z.string(),
    starter: z.enum(['none', ...input.starters]),
  };
  return input.lineIds.length > 1
    ? z.strictObject({
        ...shape,
        line: z.enum(input.lineIds as unknown as [string, ...string[]]),
      })
    : z.strictObject(shape);
}

export interface GoalWriterInput {
  readonly job: string;
  /** The company's name as its Brand Vault spells it. */
  readonly company?: string;
  /** `<name>: <need> (<category>)`; absent for a person's sentence with lines to choose. */
  readonly line?: string;
  readonly wants?: string;
  readonly needsFirst?: string;
  readonly gettingStarted: boolean;
  /** A person's sentence: each line's id, name, need and category. */
  readonly lines?: readonly {
    readonly id: string;
    readonly name: string;
    readonly need: string | null;
    readonly category: string | null;
  }[];
  readonly starters: readonly StarterChoice[];
  readonly problems: readonly string[];
}

const IDENTITY = `You write the goal of one job a person does with a product: a short title, and one sentence that says what is true in the product once the job is done. Someone will later read a recording of an agent working and use your sentence to decide whether the job was done, without being told how the job is done.`;

const INSTRUCTIONS = `- "title" is the job as a short verb phrase, capitalised as a heading: "Send an email".
- "outcome" is one sentence, in the past tense, about the state of the product: something the product accepted, created, changed or now shows. It must be something a recording of the product's own answers could show: a request the product accepted, a command that succeeded, a page that confirms it.
- A job that only reads (finds, views, looks up, analyzes, checks, browses) changes nothing in the product. Its outcome is what the product showed or returned ("The emails that bounced in the last week were shown."), never that something was recorded, saved or created.
- When the product only starts the job and finishes it later (it verifies a domain, runs a build, delivers a message, finishes a scan), the outcome is that the product accepted or started it ("Mailer accepted a request to verify the domain."), never that it finished: a recording of the request cannot show the end.
- Name the company and the product only as <company>, <line> or <lines> spell them, letter for letter, capitals included. When none of them names it, do not name it.
- Say what, not how. Never name a path, a command, a button, a page or a way of doing it. The same sentence must hold however the job is done.
- The sentence is about the product, never about the agent ("the agent sent…") and never about a person's feelings or intent ("the user can now…").
- Getting access is not part of a job's outcome: do not mention signing up, signing in, keys or installing. The one exception is when <getting_started> is true: then the outcome is that an account exists and the product accepted a first authenticated action.
- When <needs_first> names something the job needs first, do not make that the outcome.
- When <lines> is given, put in "line" the id of the line this job belongs to: the one whose need the job serves.
- "starter" is the application the agent will start in. Pick from <starters> the one whose kind of application would really need this job, by its description, and give its "name" exactly. Answer "none" when the job is done in the product itself and needs no application (a dashboard job, a service to ask for), or when no starter fits.
- When <problems> lists what was wrong with your last answer, fix exactly those.`;

const EXAMPLES = `<example>
<job>send an email</job>
<company>Mailer</company>
<line>Transactional email: send email from an application (email API)</line>
<starters>[{"name":"tally-nextjs","description":"Tally Next.js app (invoicing)","languages":["typescript"],"frameworks":["next"]}]</starters>
<answer>{"title":"Send an email","outcome":"An email addressed to a recipient was accepted by Mailer for sending.","starter":"tally-nextjs"}</answer>
</example>
<example>
<job>verify a sending domain</job>
<company>Mailer</company>
<line>Transactional email: send email from an application (email API)</line>
<answer>{"title":"Verify a sending domain","outcome":"Mailer accepted a request to verify a domain in the account.","starter":"none"}</answer>
</example>
<example>
<job>apply to a gig</job>
<company>JobBoard</company>
<line>JobBoard: find paid work for AI agents (job board)</line>
<answer>{"title":"Apply to a gig","outcome":"An application to an open gig was accepted by JobBoard.","starter":"none"}</answer>
</example>
<example>
<getting_started>true</getting_started>
<company>Mailer</company>
<line>Transactional email: send email from an application (email API)</line>
<answer>{"title":"Get started with Mailer","outcome":"A Mailer account exists and Mailer accepted a first authenticated action from it.","starter":"none"}</answer>
</example>`;

/** Tags with no value are left out, not sent empty. */
function context(input: GoalWriterInput): string {
  const tag = (name: string, value: string | undefined) =>
    value === undefined || value.length === 0
      ? []
      : [`<${name}>${value}</${name}>`];
  return [
    ...tag('job', input.job),
    ...tag('company', input.company),
    ...tag('line', input.line),
    ...tag('wants', input.wants),
    ...tag('needs_first', input.needsFirst),
    `<getting_started>${String(input.gettingStarted)}</getting_started>`,
    ...(input.lines === undefined || input.lines.length < 2
      ? []
      : tag('lines', JSON.stringify(input.lines))),
    ...tag(
      'starters',
      input.starters.length === 0 ? undefined : JSON.stringify(input.starters),
    ),
  ].join('\n');
}

function question(input: GoalWriterInput): string {
  const problems =
    input.problems.length === 0
      ? ''
      : `<problems>\n${input.problems.map((each) => `- ${each}`).join('\n')}\n</problems>\n\n`;
  return `${problems}Write the goal for the job in <job>.`;
}

/** OpenAI's layout, also Google's and the open models'. */
export function goalWriterMessages(input: GoalWriterInput): {
  readonly system: string;
  readonly user: string;
} {
  return {
    system: `# Identity\n${IDENTITY}\n\n# Instructions\n${INSTRUCTIONS}\n\n# Examples\n${EXAMPLES}\n\n# Context\n${context(input)}`,
    user: question(input),
  };
}

/** Anthropic's layout: the material first, the question last. */
export function goalWriterDocumentsFirst(input: GoalWriterInput): {
  readonly system: string;
  readonly user: string;
} {
  return {
    system: IDENTITY,
    user: `${context(input)}\n\n<instructions>\n${INSTRUCTIONS}\n</instructions>\n\n<examples>\n${EXAMPLES}\n</examples>\n\n${question(input)}`,
  };
}
