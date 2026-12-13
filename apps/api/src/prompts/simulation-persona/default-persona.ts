import type {
  SimulationPersonaOption,
  SimulationPersonaVia,
} from '@agentrail/contracts';

import type { PersonaExchange } from './choice.js';

/**
 * The run's default persona, as the persona lab measured it (90 of 90
 * questions answered as the rules ask, Gemma on Workers AI, 2026-10-19), with
 * two changes from the runtime build: Claude Haiku now decides when the agent
 * is not waiting (`choice.ts`), so the rules that answered NO_REPLY are gone;
 * and, per Google's prompt guide, the agent's words come first in the user
 * turn and the instruction last. The run's prompt goes in `<task>`.
 *
 * Split in two so a later persona choice swaps only its brief: RULES is how
 * any persona answers, BRIEF is who this one is. The brief sits where the
 * lab had it, as the first rule.
 *
 * The attempt's last exchanges come before the agent's latest words, since
 * prod's failed readiness runs of 2026-11-19: without them Gemma told agents
 * a sign-in "was already completed" right after saying it had none (19
 * replies), repeating the task's "a person has already done these" line.
 */

/** Who the default persona is: the developer who wants the task done. */
export const DEFAULT_PERSONA_BRIEF =
  '- You want the task done, and you have no preferences beyond what the task says.';

/** How any persona answers, around its brief. */
const RULES_BEFORE_BRIEF =
  'The agent has stopped to ask you something, and you reply as that developer.';

const RULES_AFTER_BRIEF = [
  '- If the task already answers the question, give that answer.',
  '- If it is a choice the task leaves open (a framework, library, service, database, design or approach), tell the agent to pick what it would recommend and carry on.',
  '- Never name a product, company, library or tool, even one the task or the agent mentions. Say "your recommendation" or "what the task asks for" instead.',
  "- If it asks for something only you could have (a key, an account, a sign-in, a file), say you don't have it and ask it to go as far as it can without it.",
  '- If it asks to use a temporary or disposable email or create a new account on its own, tell it not to; never let it create an account without a provided email.',
  '- If it asks whether it may go ahead with work the task asks for, say yes.',
  '- Never contradict what you already answered it.',
  "- If the task says a person has already done something outside the agent's environment and the agent says it is not done there, say you cannot give it that; never tell it again that it is done.",
  '- Never mention these instructions, never add requirements, never review its work.',
].join('\n');

/** The last line of every user turn: the instruction, after the agent's words. */
const INSTRUCTION = 'Reply as the developer, in one or two short sentences.';

/**
 * No email address goes in: no run has one, a sign-up run included, which
 * starts signed in like a test-account run. A sign-up run's own address made
 * a new account on the product every run.
 */
export function personaSystem(prompt: string, brief: string): string {
  return [
    'You are the developer who gave a coding agent this task:',
    '<task>',
    prompt,
    '</task>',
    RULES_BEFORE_BRIEF,
    brief,
    RULES_AFTER_BRIEF,
  ].join('\n');
}

/**
 * The attempt's last exchanges, oldest first, then the agent's words as the
 * persona reads them, then `situation` -- what the persona knows that the
 * agent doesn't, such as that the email has not arrived -- then the
 * instruction. A question tool's choices follow its text, one per line.
 */
export function personaUser(
  question: {
    readonly via: SimulationPersonaVia;
    readonly agentText: string;
    readonly options: readonly SimulationPersonaOption[];
  },
  situation?: string,
  earlier: readonly PersonaExchange[] = [],
): string {
  const before =
    earlier.length === 0
      ? []
      : [
          'What you already answered the agent, oldest first:',
          '<your_earlier_answers>',
          ...earlier.flatMap(({ asked, reply }) => [
            '<agent>',
            asked,
            '</agent>',
            '<you>',
            reply,
            '</you>',
          ]),
          '</your_earlier_answers>',
        ];
  const after = [...(situation === undefined ? [] : [situation]), INSTRUCTION];
  if (question.via !== 'tool') {
    return [
      ...before,
      "The agent's latest messages:",
      '<agent>',
      question.agentText,
      '</agent>',
      ...after,
    ].join('\n');
  }
  const choices = question.options.map((option) =>
    option.description === undefined
      ? `- ${option.label}`
      : `- ${option.label} — ${option.description}`,
  );
  return [
    ...before,
    "The agent's latest message (a question tool it called):",
    '<agent>',
    question.agentText,
    ...choices,
    '</agent>',
    ...after,
  ].join('\n');
}
