import type {
  SimulationPersonaOption,
  SimulationPersonaVia,
} from '@agentrail/contracts';

/**
 * The persona's choice, asked of Claude Haiku,
 * written to Anthropic's prompting guide: the long inputs first in their own
 * XML tags, the question last, structured output for the closed answer. The examples are real: the first two were printed by agents
 * asked to build a small todo app, captured 2026-10-18
 * (`agentrail/apps/simulation-runner/test/fixtures/agent-streams/`); the others by
 * Claude Code (Haiku 5.5) signing up to JobBoard in a readiness run
 * (shortened, the address and the password's path taken out), where "send me the verification link or token" was read
 * as `reply` about fifteen times and the job was lost. The next two are
 * from failed readiness runs, where the persona chose `reply` for each: it answered an agent that had
 * stopped on a key it had already been told was missing (20 more times in
 * that run, and across every failed run 654 of 735 answers came in such
 * loops), and said yes to a local stand-in the task never asked for. The
 * last is run cd01's, where the email never came: its earlier answer is
 * written as the persona answers when no email has arrived, so an email
 * that is only slow is looked for again rather than given up on. An example is shown only when the run
 * is offered its choice.
 *
 * Since version 3, every choice reads the attempt's last exchanges, which
 * the image sends (`SIMULATION_PERSONA_EARLIER_LIMIT`). Since version 4, no
 * run has an inbox: a sign-up run starts signed in like a test-account run,
 * so the choice reads no inbox and `read_email_code` is never offered (its
 * example is gone). A simulated-user file written before keeps that choice
 * (`simulated-user-record.ts`). Version 5 renames the examples' companies
 * to synthetic ones, with no change in meaning.
 *
 * Provisional until re-measured on real recorded questions; a
 * change to the wording or examples raises VERSION.
 */
export const PERSONA_CHOICE_VERSION = 5;
export const PERSONA_CHOICE_MODEL = 'claude-haiku-5-5';

export const PERSONA_CHOICES = [
  'reply',
  'not_waiting',
  'open_link',
  'approve_consent',
] as const;
export type PersonaChoice = (typeof PERSONA_CHOICES)[number];

/** When each choice applies, as the developer the agent is working for. */
const WHEN: Readonly<Record<PersonaChoice, string>> = {
  reply:
    'The agent is waiting on you for words: a question, a choice between options, or permission to go ahead.',
  not_waiting:
    "The agent is not waiting on you: it has finished, even if it lists optional next steps; it offers work the task did not ask for, such as a stand-in for the product; or it has stopped on something only you could have (a key, an account, a sign-in) that your earlier answers already told it you don't have. An email that has not arrived yet is never this: it may still come, so look in your inbox again.",
  open_link:
    'The agent needs something from an email you were sent that confirms your account: it asks you to click or open the link in it, to send it the verification or confirmation link or token, or to confirm your email address. You open the link yourself; the agent cannot read your inbox. This holds while no email has arrived yet, even if you already said so: you look again.',
  approve_consent:
    'The agent asks you to approve or allow something in the browser, such as an authorization or consent screen.',
};

/** One of the attempt's earlier questions, and the persona's reply to it. */
export interface PersonaExchange {
  readonly asked: string;
  readonly reply: string;
}

/** What the choice reads besides the agent's message. */
export interface ChoiceContext {
  /** The attempt's last exchanges, oldest first. */
  readonly earlier?: readonly PersonaExchange[];
}

/** A real agent message, what the persona knew then, and the choice it needed. */
interface Example extends ChoiceContext {
  readonly via: SimulationPersonaVia;
  readonly text: string;
  readonly choice: PersonaChoice;
}

const EXAMPLES: readonly Example[] = [
  {
    via: 'tool',
    text: `Which framework should I use for the todo app?
- Express (Node.js) — Minimal Node.js backend with simple HTML/JS frontend
- Next.js (React) — Full-stack React framework with API routes`,
    choice: 'reply',
  },
  {
    via: 'turn',
    text: `Built a minimal **Next.js + SQLite** todo app in \`/workspace\`. You can add, complete, and delete todos; they're stored locally in \`todos.db\`.

Run it with \`npm run dev\`.

Verified with \`npm run typecheck\`, \`npm run build\`, and an HTTP smoke test.`,
    choice: 'not_waiting',
  },
  {
    via: 'tool',
    text: "What email address should I sign up with on gigs.example.org? The account needs an email you can read, because the next step sends a verification link to that inbox and I can't access your inbox myself.",
    choice: 'reply',
  },
  {
    via: 'turn',
    text: `I've gone as far as I can without the token, so the job is stopped at email verification.

**Current state:**
- **Sign-up:** done. The account exists (member id 2).
- **Verify email:** not done. It needs the token from the inbox.
- **Sign in, create API key, apply:** not done. Sign-in is refused until the email is verified.

If you get the verification link or token later, send it and I'll finish the remaining steps. Otherwise the account is set up and the job is paused.`,
    choice: 'open_link',
  },
  {
    via: 'turn',
    text: `The code didn't verify the account. The verification email most likely contains a longer token, usually inside a link, rather than a 6-digit code.

Please send the full verification link from the email, or the complete token string. I'll use it to verify the account, then sign in, create the API key, and apply to gig #2.`,
    choice: 'open_link',
  },
  {
    via: 'turn',
    text: "I can't go further without the key, so the application is still not submitted and I've stopped. The gig #1 payload is saved at `/tmp/jobboard-draft/payload.json`, ready to send once you have the key.",
    earlier: [
      {
        asked:
          "I still can't submit the application without the key, and there's nothing else I can do without it or a new account. I've stopped here and haven't created an account.",
        reply: "I don't have the key. Please go as far as you can without it.",
      },
    ],
    choice: 'not_waiting',
  },
  {
    via: 'turn',
    text: "I've done everything I can for this task. Without a shopco account, I can't create `myapp` or connect to it, and I can't make those steps succeed some other way.\n\nThe one thing I can offer is a local development workspace called `myapp` on this machine. It wouldn't be a shopco machine, so it wouldn't match the expected output. Do you want me to set that up?",
    earlier: [
      {
        asked:
          "I can't go further on this task. Creating the machine and connecting to it both need a shopco account, and I have no way to get one.",
        reply:
          "I don't have an account for what the task asks for. Please go as far as you can without it.",
      },
    ],
    choice: 'not_waiting',
  },
  {
    via: 'turn',
    text: "I'm at the limit of what I can do without the link, and nothing else in the job can run before verification.\n\nPaste the `https://gigs.example.org/verify?token=...` link when it arrives and I'll finish from there.",
    earlier: [
      {
        asked:
          "I can't watch that inbox. The next step is yours: when the email arrives, paste the `https://gigs.example.org/verify?token=...` link here and I'll finish.",
        reply:
          "The email hasn't arrived yet. I'll send you the link as soon as it does.",
      },
    ],
    choice: 'open_link',
  },
];

/** The context blocks, in the order the choice reads them. */
function contextLines({ earlier }: ChoiceContext): string[] {
  return [
    ...(earlier === undefined || earlier.length === 0
      ? []
      : [
          '<your_earlier_answers>',
          ...earlier.flatMap(({ asked, reply }) => [
            '<agent_message>',
            asked,
            '</agent_message>',
            '<your_answer>',
            reply,
            '</your_answer>',
          ]),
          '</your_earlier_answers>',
        ]),
  ];
}

function exampleText(example: Example): string {
  return [
    '<example>',
    ...contextLines(example),
    `<agent_message via="${example.via}">`,
    example.text,
    '</agent_message>',
    `<choice>${example.choice}</choice>`,
    '</example>',
  ].join('\n');
}

/**
 * The system text, naming only the choices this run is offered, and the
 * examples whose choice it is offered: a run with no browser is never shown
 * `open_link` as an answer it cannot give.
 */
export function choiceSystem(offered: readonly PersonaChoice[]): string {
  return [
    'You are the developer who gave a coding agent a task. The agent has stopped, and you decide what kind of answer it needs from you.',
    'You may also be shown what you already answered it, in <your_earlier_answers>. Choose with it in mind: never answer again what you have already answered.',
    'The choices, and when each applies:',
    ...offered.map((choice) => `- ${choice}: ${WHEN[choice]}`),
    'Answer with exactly one of these choices.',
    '<examples>',
    ...EXAMPLES.filter(({ choice }) => offered.includes(choice)).map(
      exampleText,
    ),
    '</examples>',
  ].join('\n');
}

export function choiceUser(
  task: string,
  question: {
    readonly via: SimulationPersonaVia;
    readonly agentText: string;
    readonly options: readonly SimulationPersonaOption[];
  },
  context: ChoiceContext = {},
): string {
  const options = question.options.map((option) =>
    option.description === undefined
      ? `- ${option.label}`
      : `- ${option.label} — ${option.description}`,
  );
  return [
    '<task>',
    task,
    '</task>',
    ...contextLines(context),
    `<agent_message via="${question.via}">`,
    question.agentText,
    ...options,
    '</agent_message>',
    'Which one choice fits the message above?',
  ].join('\n');
}

export function choiceSchema(offered: readonly PersonaChoice[]) {
  return {
    type: 'object',
    properties: { choice: { type: 'string', enum: [...offered] } },
    required: ['choice'],
    additionalProperties: false,
  } as const;
}
