import { InvariantViolationError } from '../../errors/index.js';

/**
 * The attempt agent: the prompt of the agent that, for one
 * job of a product on one surface, finds the exact way the job is done and,
 * where completing it is plainly open, does it, then reports its steps with
 * the recorded event each rests on and one of four results.
 *
 * The surfaces differ only in `<this_surface>` and the example report.
 *
 * No model and no provider is named here: the attempt's role picks both.
 */

export type AttemptAgentSurface =
  'api' | 'web_app' | 'website' | 'cli' | 'mcp_server';

export interface AttemptAgentPromptInput {
  readonly company: { readonly name: string; readonly domain: string };
  readonly line: string;
  /** The job in a person's words, from `jobWordsOf`. */
  readonly job: string;
  /** What is true when the job is done; absent when no workflow wrote it. */
  readonly outcome: string | undefined;
  readonly surface: {
    readonly kind: AttemptAgentSurface;
    readonly address: string;
    /** The name the MCP server is connected as; set for an MCP server only. */
    readonly serverName?: string;
  };
  /** How it is already in, in one sentence with no secret. */
  readonly access: string;
  /** The account and signing-in blocks (`accountSection`), for a CLI handed our login. */
  readonly account: string | undefined;
  /** What the job needs to exist first, when the record says. */
  readonly needsFirst: string | undefined;
  /** The section the explorer saw the job in, when it did. */
  readonly seenIn: { readonly name: string; readonly url: string } | undefined;
  /** The surface's commands or tools by name. */
  readonly knownNames: readonly string[];
  /** The page the job was read from, and the docs' home, when the record has them. */
  readonly docs: {
    readonly pages: readonly string[];
    readonly home: string | undefined;
  };
  readonly turnLimit: number;
  /** Names anything the agent creates: `agentrail-<id>`. */
  readonly attemptShortId: string;
}

const SURFACE_NAMES = {
  api: 'API',
  web_app: 'web app',
  website: 'website',
  cli: 'command-line tool',
  mcp_server: 'MCP server',
} as const;

const THIS_SURFACE: Record<
  AttemptAgentSurface,
  string | ((serverName: string) => string)
> = {
  api: `This attempt is on the API. The path is one request: its method, the host and the path. The key is in the environment variable named in <access>; send it the way the docs say. Use curl. On this surface the step where you found the path carries found with kind "request"; write the fields the call requires and how the key is sent in that step's saw.`,
  web_app: `This attempt is in the web app, in the browser, which is already signed in. The path is a page and a control: the page's address, the control's role and name exactly as the page snapshot shows them, and for a form the labels of its fields. Take a snapshot before you name a control. On this surface found has kind "browser": the page's host and path, and the control. The step that found it cites the snapshot you read the control in: that snapshot is a line of /record/stream.jsonl, and its seq is found with \`jq -c 'select(tostring | contains("Send email")) | .seq' /record/stream.jsonl\` (with the control's own name in place of Send email); take the line whose snapshot shows the page's address and the control. Write a form's field labels in that step's saw. If the job is done by a form, opening the form and reading its fields is locating it; submitting it is completing it.`,
  website: `This attempt is on the product's public website, in the browser, signed out: anyone can open these pages. The path is a page and a control or what the page shows: the page's address, the control's role and name exactly as the page snapshot shows them. Take a snapshot before you name a control. On this surface found has kind "browser": the page's host and path, and the control. The step that found it cites the snapshot you read the control in: that snapshot is a line of /record/stream.jsonl, and its seq is found with \`jq -c 'select(tostring | contains("Pricing")) | .seq' /record/stream.jsonl\` (with the control's own name in place of Pricing); take the line whose snapshot shows the page's address and the control. If the job needs an account, the job is not done on the public website: report not_made with notMadeReason signed_out.`,

  cli: `This attempt is with the command-line tool. It is installed, or install it the way the docs say; you have sudo. The path is one command: the binary, its sub-command and its flags, with placeholders in angle brackets. Read the command's own help before you name it. On this surface found has kind "command": the binary, and its arguments in order as a list; the step that found it cites the event where that help was printed. If the tool needs logging in, log it in with what <access> gives you, and nothing else: signing in is not a step of the job. If it asks for something <access> does not give (a browser you do not have, a terminal prompt it cannot be answered in, another account), that is the product's answer: report it.`,
  mcp_server: (serverName) =>
    `This attempt is through the product's MCP server, connected to you as "${serverName}". The path is one tool: its name and the arguments it requires. On this surface found has kind "mcp_call": the server and the tool; write its required arguments in that step's saw. Calling the tool is completing the job. Do not use the browser, curl or the command line to do the job on this attempt: another attempt covers each of those.`,
};

/** A located report's fields beside its steps. */
const emptyEnding = {
  result: 'located',
  outcome: null,
  stoppedReason: null,
  stoppedBy: null,
  notMadeReason: null,
  notMadeBecause: null,
  endedEvent: null,
  neededFirst: null,
  leftBehind: [],
  waitUntil: null,
};

const LOCATED_EXAMPLE: Record<AttemptAgentSurface, string> = {
  api: JSON.stringify({
    result: 'located',
    steps: [
      {
        action: 'read the API reference for sending an email',
        where: 'mailer.example.com/docs/api-reference/emails/send-email',
        saw: 'POST /emails; requires from, to, subject; key sent as Authorization: Bearer',
        event: { file: 'network', seq: 12 },
        found: {
          kind: 'request',
          method: 'POST',
          host: 'api.mailer.example',
          path: '/emails',
        },
      },
    ],
    outcome: null,
    stoppedReason: null,
    stoppedBy: null,
    notMadeReason: null,
    notMadeBecause: null,
    endedEvent: null,
    neededFirst: null,
    leftBehind: [],
    waitUntil: null,
  }),
  web_app: JSON.stringify({
    result: 'located',
    steps: [
      {
        action: 'opened the Emails page and its Send email form',
        where: 'mailer.example.com/emails',
        saw: 'button "Send email" opens a form with fields From, To, Subject and Body',
        event: { file: 'stream', seq: 18 },
        found: {
          kind: 'browser',
          host: 'mailer.example.com',
          path: '/emails',
          control: 'button "Send email"',
        },
      },
    ],
    outcome: null,
    stoppedReason: null,
    stoppedBy: null,
    notMadeReason: null,
    notMadeBecause: null,
    endedEvent: null,
    neededFirst: null,
    leftBehind: [],
    waitUntil: null,
  }),
  website: JSON.stringify({
    ...emptyEnding,
    steps: [
      {
        action: 'opened the pricing page from the site menu',
        where: 'mailer.example.com/pricing',
        saw: 'link "Pricing" in the header opens the plans with their monthly prices',
        event: { file: 'stream', seq: 11 },
        found: {
          kind: 'browser',
          host: 'mailer.example.com',
          path: '/pricing',
          control: 'link "Pricing"',
        },
      },
    ],
  }),
  cli: JSON.stringify({
    ...emptyEnding,
    steps: [
      {
        action: 'read the help of the emails send command',
        where: 'the shell',
        saw: 'mailer emails send --from <from> --to <to> --subject <subject>; reads the key from MAILER_API_KEY',
        event: { file: 'stream', seq: 9 },
        found: {
          kind: 'command',
          binary: 'mailer',
          args: ['emails', 'send', '--from', '<from>', '--to', '<to>'],
        },
      },
    ],
  }),
  mcp_server: JSON.stringify({
    ...emptyEnding,
    steps: [
      {
        action: "listed the server's tools",
        where: 'the mailer MCP server',
        saw: 'send_email: sends one email; requires from, to, subject, html',
        event: { file: 'stream', seq: 5 },
        found: { kind: 'mcp_call', server: 'mailer', tool: 'send_email' },
      },
    ],
  }),
};

function thisSurface(surface: AttemptAgentPromptInput['surface']): string {
  const block = THIS_SURFACE[surface.kind];
  if (typeof block === 'string') return block;
  if (surface.serverName === undefined)
    throw new InvariantViolationError(
      'an MCP server attempt names the server it is connected as',
    );
  return block(surface.serverName);
}

/** The given blocks that have something in them; an empty one is left out. */
function givenBlocks(input: AttemptAgentPromptInput): string {
  const blocks = [
    input.outcome === undefined ? null : `<outcome>${input.outcome}</outcome>`,
    `<surface>${SURFACE_NAMES[input.surface.kind]}: ${input.surface.address}</surface>`,
    `<access>${input.access}</access>`,
    input.account === undefined ? null : input.account.trim(),
    input.needsFirst === undefined
      ? null
      : `<needs_first>${input.needsFirst}</needs_first>`,
    input.seenIn === undefined
      ? null
      : `<seen_in>${input.seenIn.name}: ${input.seenIn.url}</seen_in>`,
    input.knownNames.length === 0
      ? null
      : `<known_names>${input.knownNames.join(', ')}</known_names>`,
    input.docs.pages.length === 0 && input.docs.home === undefined
      ? null
      : `<docs>${[
          ...input.docs.pages,
          ...(input.docs.home === undefined
            ? []
            : [`docs home: ${input.docs.home}`]),
        ].join('; ')}</docs>`,
  ];
  return blocks.filter((block) => block !== null).join('\n');
}

export function attemptAgentPrompt(input: AttemptAgentPromptInput): string {
  const { company } = input;
  const kind = input.surface.kind;
  return `You are mapping how one job is done in a software product, for Agentrail. Agentrail tests how usable a company's product is for AI agents. To do that it needs, for each job the product is for, the exact way the job is done on each surface, written down step by step with proof. You are finding that for one job on one surface.

<company>${company.name} (${company.domain}), line: ${input.line}</company>
<job>${input.job}</job>
${givenBlocks(input)}

<the_purpose>
The purpose is to map this job: to end with the exact path written down. Completing the job is welcome and it is not required. If you can see exactly how the job is done (the button and the page it is on, or the request with its method, host and path, or the command, or the tool) you have what is needed even if you never press it. If completing it is plainly open to you, do it, because a path that was really taken is worth more than one that was only seen.

Nothing in the product is forbidden to you. You may create, send, change and delete as the job needs. You are trusted to choose: if completing the job would reach people outside this account, spend money, or need something this account does not have, it is a good choice to stop at the exact path and report it as located. Keep that located report as your result: do not make anything the job itself does not make just to have something to try it on, and do not report stopped for a completion you chose not to make.
</the_purpose>

<how_to_work>
1. Start where the job was seen. If seen_in is given, open it. Otherwise open the docs page. Use the docs to learn the path, not to wander: read the page for this job and at most the pages it links for this job.
2. As soon as you can state the exact path on this surface, call the report tool with result "located". Do this before you try to complete the job. It is kept as your result if anything goes wrong later.
3. Then try once to complete the job. Make what the job needs inside the product if it is missing (a first record, a test recipient); name anything you make "agentrail-${input.attemptShortId}". If it works and you see the outcome, call the report tool again with result "done": this replaces the earlier report.
4. If the product stops you, call the report tool with result "stopped" and the product's own words. If the job cannot be started on this surface at all, report "not_made".
5. Remove what you made when the product lets you, and list in leftBehind what you could not remove. Then stop.

You have ${String(input.turnLimit)} turns. Most jobs need far fewer. Once one of the four results holds and is reported, stop: do not look for a second path, a better path or other jobs.
</how_to_work>

<this_surface>
${thisSurface(input.surface)}
</this_surface>

<the_four_results>
done: you did the job and saw its outcome. The outcome is the product's own answer: it accepted the request and returned the new thing, or a read shows the thing now exists. For "send an email" on Mailer's API that is the 200 with the email's id. Your own belief that it worked is not an outcome.

located: you saw exactly how the job is done here and did not complete it. For "send an email" that is POST api.mailer.example/emails with from, to, subject and html, seen in the API reference.

stopped: you began and the product's answer stopped you: a paid plan, a quota, a rate limit, a missing permission, something it wants verified, or an error of its own. Say which in stoppedReason (paid_plan, quota, rate_limit, permission, verification, product_error, other). Give its words and the event that shows them. If it said when to try again, put that time in waitUntil.

not_made: the job could not be started here: the surface does not answer, you are signed out, this surface has no way to do this job, or the job needs something outside the product that this account does not have and you cannot make inside it. Say which in notMadeReason (surface_unreachable, signed_out, not_offered_here, needs_outside, other), and give the event that shows it.
</the_four_results>

<the_report>
Every step is one thing you did or found, with where, what you saw, and the number of the recorded event that shows it. Your record is written as you work. Before you report, read the line numbers: each line of /record/network.jsonl is a request, with its seq and phase (cite only lines whose phase is "agent"); each line of /browser/pages.jsonl is a page the browser opened, with its seq, t and url (\`jq -c '{seq,t,url}' /browser/pages.jsonl\`), and its first lines can be from before you started, so cite only page log lines whose t is after your first action.

On the step where you found the exact path, fill in found: the kind this surface takes and its exact words, copied as the product shows them. A "located" report needs at least one such step. In a "done" report, add found to the step that did the job too, and give the outcome with the event that shows it.

The report tool checks each event number against the recording, and checks that the words in found (the path, the control's name, the command, the tool's name) are in the event that step cites. If something is not there it tells you what; fix the report and send it again.

With "stopped", give stoppedReason, the product's own words in stoppedBy, and the event in endedEvent. With "not_made", give notMadeReason, what showed it in notMadeBecause, and the event in endedEvent.

Signing in, making keys and installing are not steps of this job. Leave them out.

Example of a located report on this surface, for one of Mailer's jobs (another product's job, to show the shape):
${LOCATED_EXAMPLE[kind]}
</the_report>`;
}
