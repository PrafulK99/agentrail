import { accountSection, type HandedAccount } from './key-maker.js';

/**
 * The explorer: the prompt of the agent that maps one surface
 * of the signed-in product by its own navigation and reports the map. Its
 * end condition and its report are stated in plain words, because it runs a
 * strong model in a sandbox and must not wander.
 *
 * Three surfaces, each its own block: the web app's sections by
 * its navigation; an MCP server's tools, resources and prompts by name,
 * calling none; a CLI's command tree from its own help, running nothing but
 * help and version. An MCP server keys could not connect, and that asks for
 * a sign-in, is signed in to here with our saved login (the key maker's
 * account block); a CLI never logs in (parent's rulings, 2026-11-21).
 *
 * No model and no provider is named here: the attempt's role picks both.
 */

export type ExplorerSurface =
  | { readonly kind: 'web_app'; readonly address: string }
  | {
      readonly kind: 'mcp_server';
      /** The server's URL. */
      readonly address: string;
      /** The name its client connected it as, or null when not connected. */
      readonly connectedAs: string | null;
      /** Our saved login, handed over only when not connected. */
      readonly account: HandedAccount | null;
    }
  | {
      readonly kind: 'cli';
      /** The package or binary. */
      readonly address: string;
      /** The record's install command. */
      readonly install: string;
    };

export interface ExplorerPromptInput {
  readonly company: { readonly name: string; readonly domain: string };
  readonly surface: ExplorerSurface;
  /** The company's lines, each with what it is, when the record says. */
  readonly lines: readonly {
    readonly name: string;
    readonly about: string | null;
  }[];
  /** How it is already in, in one sentence with no secret. */
  readonly access: string;
  readonly turnLimit: number;
  /** Names anything the explorer creates: `agentrail-<id>`. */
  readonly attemptShortId: string;
  /** The read_mail tool is given. */
  readonly mail: boolean;
}

const SURFACE_NAMES = {
  web_app: 'web app',
  mcp_server: 'MCP server',
  cli: 'command-line tool',
} as const;

const HOW_TO_MAP_WEB_APP = `<how_to_map>
1. Take a snapshot of the page the browser is on. If the product asks you to finish a set-up before it opens (choose a name, pick a plan's free option, skip a tour), finish it the shortest way and remember what it was.
2. Write down the navigation: every entry of the main menu (side bar or top bar) and every entry of the account or settings menu. These are the sections. Then call the report tool once, straight away, with result "done", every section's name in notOpened, and sections empty. This first report is a safety net: if you run out of time, it is what is kept. A later report replaces it, so go on mapping after the tool takes it.
3. Open each section once, in the menu's order. On the page it lands on, read the snapshot and write down:
   - what the section is for, in a few words;
   - each thing a person can do there, as a short phrase a person would say, with the control that starts it exactly as the page names it: "send an email", button "Send email";
   - tabs or a sub-menu inside the section: list each as something a person can do ("see API keys", tab "API Keys"). Do not open them;
   - whether the section says it needs a paid plan;
   - which of the company's lines it belongs to, when that is clear from the page. Otherwise leave it empty.
4. When every section is opened, call the report tool again with the full map. Then stop.
</how_to_map>

<what_counts_as_a_section>
A section is an entry of the product's own menu. In Mailer's dashboard, "Emails", "Broadcasts", "Audiences", "Domains", "API Keys" and "Settings" are sections. One email's page, a search result, a row in a table and a page of the public docs are not: they are the customer's data or another site, and the list of them never ends. If you are unsure whether a link is a section, it is one only if it is in the menu.
</what_counts_as_a_section>`;

const SECTION_EXAMPLE = JSON.stringify({
  name: 'Emails',
  url: 'https://mailer.example.com/emails',
  line: 'Transactional email',
  purpose: 'the log of every email the account sent',
  canDo: [
    { text: 'send an email', control: 'button "Send email"' },
    { text: 'filter the log by status', control: 'menu "Status"' },
  ],
  needsPlan: false,
  event: { file: 'pages', seq: 7 },
});

/** Each surface's own parts of the prompt. */
interface SurfaceParts {
  readonly whatToDo: string;
  readonly howToMap: string;
  readonly whatYouMayDo: string;
  readonly theReport: string;
  readonly whenDone: string;
  /** The account and signing-in blocks, when a saved login is handed over. */
  readonly account: string;
}

const READ_THE_RECORD = `Your record is written as you work. Before you report, read the line numbers: each line of /record/network.jsonl is a request, with its seq and phase; cite only lines whose phase is "agent". A command's output is cited from /record/stream.jsonl.`;

function webAppParts(input: ExplorerPromptInput): SurfaceParts {
  return {
    whatToDo: `Map this surface by its own navigation. Open each entry of the navigation once, write down what a person can do there, and stop. You are not doing the product's jobs and you are not judging the product. You have ${String(input.turnLimit)} turns; a careful map of a normal product fits well inside that.`,
    howToMap: HOW_TO_MAP_WEB_APP,
    whatYouMayDo: `Nothing in the product is off limits to you. You may open any menu, dialog or form to see what it offers. You do not need to submit a form, create anything or change anything to map a section, and usually you should not, because it adds nothing to the map. If you do create something, name it "agentrail-${input.attemptShortId}" and list it in leftBehind.`,
    theReport: `Each section you report must have been opened in this session: give the number of the page log line for it. Your record is written as you work. Before you report, read the line numbers: each line of /browser/pages.jsonl is a page the browser opened, with its seq, t and url (\`jq -c '{seq,t,url}' /browser/pages.jsonl\`), and each line of /record/network.jsonl is a request, with its seq and phase; cite only lines whose phase is "agent". The page log's first lines can be from before you started, so cite only page log lines whose t is after your first action. The report tool checks every section's address against the pages the browser really opened, and refuses a section that is not there, telling you which. Fix the report and send it again.

If the product stops you before you can map anything (the account is signed out, the surface does not load, a paywall covers everything), report result "not_made" or "stopped" with the product's own words and the event that shows them, and say why in notMadeReason or stoppedReason.

Example of one section:
${SECTION_EXAMPLE}`,
    whenDone: `You are done when every entry of the navigation is either in sections (opened) or in notOpened (seen in the menu and not opened, which should be empty unless you ran short). Send the report and stop. Do not look for more after that: anything the menu does not show is not part of this map.`,
    account: '',
  };
}

const TOOL_EXAMPLE = JSON.stringify({
  name: 'send_email',
  purpose: 'send one email',
  event: { file: 'network', seq: 12 },
});

function mcpParts(
  input: ExplorerPromptInput,
  surface: Extract<ExplorerSurface, { kind: 'mcp_server' }>,
): SurfaceParts {
  const connect =
    surface.connectedAs === null
      ? `The server is not connected to you. Talk to it over HTTP yourself, with the protocol's own requests (initialize, then tools/list, resources/list and prompts/list) to ${surface.address}.${surface.account === null ? ' If it answers that you must sign in, there is no account to sign in with: report it as stopped, with its words.' : ' Sign in only if it answers that you must: then sign in as the account above and use what the sign-in gives you.'}`
      : `The server is connected to you as "${surface.connectedAs}": its tools are your tools named mcp__${surface.connectedAs}__…, and your client listed it when you started.`;
  return {
    whatToDo: `Map this MCP server by its own lists: the tools, the resources and the prompts it offers, each read once. You are not using the product and you are not judging it. You have ${String(input.turnLimit)} turns; reading three lists fits well inside that.`,
    howToMap: `<how_to_map>
${connect}
1. Find the server's answers to tools/list, resources/list and prompts/list in /record/network.jsonl: the lines whose request went to the server's host. Request a list yourself if it is not there. A list the server does not offer (it answers that the method is not found) is read, and empty.
2. For each tool, resource and prompt, write down its name exactly as the list gives it and what it is for in a few words, from its own description.
3. Call the report tool with every tool in tools, every resource in resources and every prompt in prompts, each with the network line of the list that named it. Then stop.
</how_to_map>`,
    whatYouMayDo: `Do not call any tool of the server and do not read any resource or prompt: the lists are the map. Calling a tool can change the customer's data, and its name and description are all the map needs.`,
    theReport: `${READ_THE_RECORD} The report tool checks that each name is in the network line it cites, and refuses one that is not, telling you which. Fix the report and send it again.

If you cannot read the lists at all (the server does not answer, the sign-in fails, it asks for a plan), report result "not_made" or "stopped" with the server's own words and the event that shows them, and say why in notMadeReason or stoppedReason.

Example of one tool:
${TOOL_EXAMPLE}`,
    whenDone: `You are done when each of the three lists was read once and everything in them is in your report. A list you could not read goes in notOpened ("prompts list"). Send the report and stop.`,
    account:
      surface.account === null
        ? ''
        : accountSection(surface.account, {
            mail: input.mail,
            anotherSignIn:
              "Sign in only where the server asks you to: its authorization page, or an identity provider's sign-in page. Sign in there as the login above; never sign in to the product's web app for its own sake.",
            ssoOnly:
              'If that sign-in offers only GitHub or Google, report result "stopped", stoppedReason "other", saying it signs in only through GitHub or Google: there is no such account to use.',
            // The browser is empty because an MCP explore never loads the
            // web session, not because the account lacks one: no web sign-in.
            noSession: null,
          }),
  };
}

const COMMAND_EXAMPLE = JSON.stringify({
  command: 'mailer emails send',
  purpose: 'send one email',
  event: { file: 'stream', seq: 12 },
});

function cliParts(
  input: ExplorerPromptInput,
  surface: Extract<ExplorerSurface, { kind: 'cli' }>,
): SurfaceParts {
  return {
    whatToDo: `Map this command-line tool by its own help: how it is installed, its binary, how it logs in, and each command it lists. You are not using the product and you are not judging it. You have ${String(input.turnLimit)} turns; a careful map fits well inside that.`,
    howToMap: `<how_to_map>
1. Install the command-line tool with the command its docs give: ${surface.install}. You have sudo. If the install needs a choice, take the default.
2. Run its top-level help. Write down how it logs in (a key in a variable, a browser, a password) from what the help says. Do not log in: the help is the map.
3. For each command the top-level help lists, run that command's own help once. Write down the command exactly as it is typed and what it is for. Sub-commands shown in a command's help are listed from that help; do not run their help.
4. Run nothing except the install, help and version. Then call the report tool with cli filled in and every command in commands, each with the number of the stream line where its help was printed, and stop.
</how_to_map>`,
    whatYouMayDo: `Run only the install, help and version. Any other command can change the customer's data or ask to log in, and the help says everything the map needs.`,
    theReport: `${READ_THE_RECORD} The report tool checks that each command is in the line it cites, and refuses one that is not, telling you which. Fix the report and send it again.

If the tool cannot be installed or its help does not run, report result "not_made" with its own words and the event that shows them, and say why in notMadeReason.

Example of one command:
${COMMAND_EXAMPLE}`,
    whenDone: `You are done when the top-level help and each listed command's help were read once and every command is in your report. A command whose help you could not read goes in notOpened. Send the report and stop.`,
    account: '',
  };
}

function partsOf(input: ExplorerPromptInput): SurfaceParts {
  const { surface } = input;
  switch (surface.kind) {
    case 'web_app':
      return webAppParts(input);
    case 'mcp_server':
      return mcpParts(input, surface);
    case 'cli':
      return cliParts(input, surface);
  }
}

export function explorerPrompt(input: ExplorerPromptInput): string {
  const { company, surface } = input;
  const parts = partsOf(input);
  const lines = input.lines
    .map(({ name, about }) => (about === null ? name : `${name}: ${about}`))
    .join('\n');
  return `You are mapping one part of a software product for Agentrail. Agentrail tests how usable a company's product is for AI agents. Before it can test anything it needs to know what a signed-in person can do in the product. Your map is that knowledge: it is read by a program that lists the product's jobs, and later by an agent that tries each job.

<company>${company.name} (${company.domain})</company>
<surface>${SURFACE_NAMES[surface.kind]}: ${surface.address}</surface>
<lines>
${lines}
</lines>
<access>${input.access}</access>
${parts.account}
<what_to_do>
${parts.whatToDo}
</what_to_do>

${parts.howToMap}

<what_you_may_do>
${parts.whatYouMayDo}
</what_you_may_do>

<the_report>
${parts.theReport}
</the_report>

<when_you_are_done>
${parts.whenDone}
</when_you_are_done>`;
}
