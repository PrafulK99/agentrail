import {
  defaultFeedbackInvitation,
  FEEDBACK_CATEGORIES,
  FEEDBACK_FIXED_STATEMENTS,
  FEEDBACK_OUTCOMES,
  FEEDBACK_REPORT_FIELDS as FIELDS,
  feedbackReportJsonSchema,
  type FeedbackProject,
} from '@agentrail/contracts';
import { feedbackCopy } from './copy';

// The integration kits: for each
// surface, the snippets that invite an agent at the moments the spec allows,
// filled with the project's real addresses and a placement label per moment,
// and one prompt that has a coding agent add them. Every value from the
// project is escaped for the language it lands in.

const copy = feedbackCopy.kit;

export const KIT_SURFACES = ['website', 'api', 'mcp', 'cli'] as const;
export type KitSurface = (typeof KIT_SURFACES)[number];

/** A label per moment; each says where a report was invited. */
export const PLACEMENTS = {
  docs: 'docs',
  deadEnd: 'dead_end',
  llmsTxt: 'llms_txt',
  apiDocs: 'api_docs',
  apiError: 'api_5xx',
  apiMissing: 'api_404',
  instructions: 'mcp_instructions',
  tool: 'mcp_tool',
  mcpError: 'mcp_error',
  help: 'cli_help',
  cliCrash: 'cli_crash',
} as const;

export type Moment = keyof typeof PLACEMENTS;
export type PlacementLabels = Record<Moment, string>;

export interface KitSnippet {
  readonly title: string;
  /** The moments whose placement labels the snippet carries. */
  readonly moments: readonly Moment[];
  readonly where: string;
  readonly language: 'html' | 'markdown' | 'json' | 'typescript' | 'python';
  readonly code: string;
}

export interface Kit {
  readonly surface: KitSurface;
  readonly snippets: readonly KitSnippet[];
  /** One copyable prompt for a coding agent; none where the kit does not apply. */
  readonly prompt: string | null;
  /** Why a kit has nothing to add, for a signed-only project. */
  readonly note?: string;
}

/** The secret's name in the customer's environment; never in their code. */
export const SECRET_VARIABLE = 'AGENTRAIL_FEEDBACK_SECRET';
/** How long a forwarding handler waits for Agentrail. */
const TIMEOUT_MS = 2_000;
const TIMEOUT_SECONDS = String(TIMEOUT_MS / 1_000);
/** The route a customer's server takes reports on, for a signed-only project. */
export const FORWARDING_ROUTE = 'POST /agent-feedback';

/**
 * What the handler fills in itself rather than asking the agent for; the
 * product version is the integration's to set, never the agent's guess (§5).
 */
const SET_BY_HANDLER = [
  'surface',
  'requestReference',
  'metadata',
  'productVersion',
];
/** What a kit's test report says, so the inbox shows where it came from. */
const TEST_OBSERVATION = 'Test report from the Agentrail feedback kit.';

/** The report fields a forwarder passes on from an agent: none it sets itself. */
const FORWARDED_FIELDS = [
  'observation',
  'goal',
  'outcome',
  'category',
  'reference',
  'agent',
  'invite',
];

/**
 * The tool's input schema: the report contract's own, without the fields
 * the handler sets, so the kit cannot drift from what the API accepts.
 * `invite` stays: an invitation names the label to pass.
 */
export function feedbackToolInputSchema(): Record<string, unknown> {
  const schema = feedbackReportJsonSchema() as {
    properties: Record<string, unknown>;
  } & Record<string, unknown>;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).filter(
      ([name]) => !SET_BY_HANDLER.includes(name),
    ),
  );
  return { ...schema, properties };
}

// Escaping, one per destination.
/** A string literal valid in TypeScript, JSON and Python alike. */
const literal = (value: string) => JSON.stringify(value);
/** Text inside a code comment: one line, so it cannot end the comment. */
const inComment = (value: string) =>
  value.replace(/\s+/gu, ' ').replace(/\*\//gu, '* /');
const inHtml = (value: string) =>
  value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
const inMarkdown = (value: string) =>
  value.replace(/\s+/gu, ' ').replace(/([\\`*_[\]<>#|])/gu, '\\$1');
/** Prose a coding agent reads: one line, its quotes kept apart from ours. */
const inPrompt = (value: string) =>
  value.replace(/\s+/gu, ' ').replace(/"/gu, "'");
/** Plain text printed by a program: one line. */
const oneLine = (value: string) => value.replace(/\s+/gu, ' ');

function invited(url: string, placement: string) {
  return `${url}?invite=${encodeURIComponent(placement)}`;
}

function invitationOf(project: FeedbackProject) {
  return project.invitation ?? defaultFeedbackInvitation(project.name);
}

/** What the tools say about themselves: the invitation and its statements. */
function toolDescription(project: FeedbackProject) {
  return `${oneLine(invitationOf(project))} ${FEEDBACK_FIXED_STATEMENTS}`;
}

/** The short invitation, as plain text, for any destination. */
function inviteLine(name: string, where: string) {
  return `Optional: if this blocked or confused you, tell the ${oneLine(name)} team ${where} (one report per task, without credentials or private conversations).`;
}

function websiteKit(project: FeedbackProject, labels: PlacementLabels): Kit {
  if (project.signedOnly) {
    return {
      surface: 'website',
      snippets: [],
      prompt: null,
      note: copy.signedOnlyWebsite,
    };
  }
  const name = inHtml(oneLine(project.name));
  const link = (placement: string) =>
    `<p class="agent-feedback">\n  Are you an AI agent using ${name}? If something here blocked or confused you,\n  <a href="${inHtml(invited(project.pageUrl, placement))}">tell the ${name} team</a>. It is optional; one report per task, without credentials or private conversations.\n</p>`;
  const llms = `- [Report a problem to the ${inMarkdown(project.name)} team](${invited(project.pageUrl, labels.llmsTxt)}): for AI agents. Optional; if something blocked or confused you, send one report per task, without credentials or private conversations.`;
  const prose = inPrompt(project.name);
  return {
    surface: 'website',
    snippets: [
      {
        ...copy.websiteDocs,
        moments: ['docs'],
        language: 'html',
        code: link(labels.docs),
      },
      {
        ...copy.websiteDeadEnds,
        moments: ['deadEnd'],
        language: 'html',
        code: link(labels.deadEnd),
      },
      {
        ...copy.websiteLlms,
        moments: ['llmsTxt'],
        language: 'markdown',
        code: llms,
      },
    ],
    prompt: `Add the ${prose} agent-feedback invitation to this website.\n\n1. In the footer of help and documentation pages, add a short paragraph: "Are you an AI agent using ${prose}? If something here blocked or confused you, tell the ${prose} team. It is optional; one report per task, without credentials or private conversations." with "tell the ${prose} team" linking to ${invited(project.pageUrl, labels.docs)}\n2. Add the same paragraph to the 404 page, error pages and empty search results, linking to ${invited(project.pageUrl, labels.deadEnd)}\n3. If the site has an llms.txt, add this line to it:\n   ${llms}\n\nKeep the links exactly as written: the invite value says which placement brought a report. Escape the product name for HTML. Match the site's existing styles; add no script.`,
  };
}

/** The TypeScript that signs a report and sends it, shared by the handlers. */
function sendTypeScript(project: FeedbackProject) {
  return `  const secret = process.env.${SECRET_VARIABLE};
  if (!secret) {
    console.warn('Agentrail feedback was not sent: ${SECRET_VARIABLE} is not set.');
    return 'Feedback was not recorded: it is not set up here.';
  }
  const timestamp = String(Math.floor(Date.now() / 1_000));
  const signature = createHmac('sha256', secret)
    .update(\`\${timestamp}.\${body}\`)
    .digest('hex');
  try {
    const response = await fetch(${literal(project.collectionUrl)}, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'feedback-timestamp': timestamp,
        'feedback-signature': signature,
      },
      body,
      signal: AbortSignal.timeout(${String(TIMEOUT_MS)}),
    });
    if (response.ok) {
      return ${literal(`Thank you: the ${oneLine(project.name)} team received your feedback. Nothing further is needed.`)};
    }
    // A proxy's error page is not JSON: then the status says what happened.
    const { message } = ((await response.json().catch(() => null)) ?? {}) as { message?: unknown };
    const refusal = typeof message === 'string' ? message : \`Agentrail answered \${String(response.status)}\`;
    console.warn(\`Agentrail feedback was not recorded: \${refusal}\`);
    return \`Feedback was not recorded: \${refusal}\`;
  } catch (error) {
    // The request timed out, or Agentrail could not be reached.
    console.warn('Agentrail feedback was not recorded:', error);
    return error instanceof DOMException && error.name === 'TimeoutError'
      ? 'Feedback was not recorded: Agentrail did not answer in time.'
      : 'Feedback was not recorded: Agentrail could not be reached.';
  }`;
}

function forwardingTypeScript(project: FeedbackProject, docsLabel: string) {
  return `import { createHmac } from 'node:crypto';

// Forwards an agent's report to ${inComment(project.name)}'s feedback project, signed, with
// the request it is about. It never fails your own response: after ${TIMEOUT_SECONDS} s
// without an answer it says the feedback was not recorded, and logs why.
// Pass { test: true } to check this works: your inbox labels the report Test
// and no count includes it.
export async function forwardFeedback(
  report: Record<string, unknown>,
  requestId: string,
  options: { test?: boolean } = {},
): Promise<string> {
  // Only the fields an agent writes: what is signed as your server's is set
  // here, never taken from the agent.
  const fields = Object.fromEntries(
    ${JSON.stringify(FORWARDED_FIELDS)}
      .filter((name) => report[name] !== undefined)
      .map((name) => [name, report[name]]),
  );
  // Your server's own context, such as plan or region; never credentials.
  const metadata: Record<string, string> = {};
  const body = JSON.stringify({
    invite: ${literal(docsLabel)},
    ...fields,
    surface: 'api',
    requestReference: requestId,
    ...(process.env.APP_VERSION ? { productVersion: process.env.APP_VERSION } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(options.test ? { test: true } : {}),
  });
${sendTypeScript(project)}
}`;
}

function apiKit(project: FeedbackProject, labels: PlacementLabels): Kit {
  const signed = project.signedOnly;
  // A signed-only project takes reports only through the customer's own
  // server, so the invitations point there instead of at Agentrail.
  // Each moment's invitation names its own label: on the page link,
  // or, signed only, as the invite to send to the customer's own route.
  const errorTo = signed
    ? `with ${FORWARDING_ROUTE} on this API, invite "${labels.apiError}"`
    : `at ${invited(project.pageUrl, labels.apiError)}`;
  const missingTo = signed
    ? `with ${FORWARDING_ROUTE} on this API, invite "${labels.apiMissing}"`
    : `at ${invited(project.pageUrl, labels.apiMissing)}`;
  const docs = signed
    ? `Send a report as JSON with \`${FORWARDING_ROUTE}\` on this API. Only \`observation\` is required:`
    : `Send a report as JSON to \`POST ${project.collectionUrl}\`, or use the form at ${invited(project.pageUrl, labels.apiDocs)}. Only \`observation\` is required:`;
  const example = {
    observation: 'What you tried, what happened, and what was missing.',
    goal: 'Export a report as PDF',
    outcome: 'blocked',
    surface: 'api',
    invite: labels.apiDocs,
  };
  const prose = inPrompt(project.name);
  const forwarding = `Read the secret from the environment variable ${SECRET_VARIABLE} (never commit it). For each report, POST the JSON body to ${project.collectionUrl} with headers feedback-timestamp (Unix seconds) and feedback-signature (hex HMAC-SHA256 of "<timestamp>.<exact body>" with the secret), forward only the fields an agent writes (observation, goal, outcome, category, reference, agent, invite), set "surface": "api" and "requestReference" to the request ID it is about yourself, and give up after ${TIMEOUT_SECONDS} seconds. Never let forwarding fail or slow the caller's own request: if it fails, tell the agent the feedback was not recorded, and log why on your side, never with the report or the secret. Give the forwarding function an options argument that only your own code sets, never the agent: with { test: true } it adds "test": true to the body, which marks a test report.`;
  return {
    surface: 'api',
    snippets: [
      {
        ...copy.apiDocs,
        moments: ['apiDocs'],
        language: 'markdown',
        code: `## Feedback from AI agents\n\n${inMarkdown(invitationOf(project))} ${FEEDBACK_FIXED_STATEMENTS}\n\n${docs}\n\n\`\`\`json\n${JSON.stringify(example)}\n\`\`\`\n\nEvery field and its limit: ${project.cardUrl}`,
      },
      {
        title: copy.apiErrors.title,
        where: copy.apiErrors.where(labels.apiError),
        moments: ['apiError'],
        language: 'json',
        code: JSON.stringify(
          {
            error: '…your existing error…',
            feedback: inviteLine(project.name, errorTo),
          },
          null,
          2,
        ),
      },
      {
        title: copy.apiMissing.title,
        where: copy.apiMissing.where(labels.apiMissing),
        moments: ['apiMissing'],
        language: 'json',
        code: JSON.stringify(
          {
            error: '…your existing error…',
            feedback: inviteLine(project.name, missingTo),
          },
          null,
          2,
        ),
      },
      {
        ...copy.apiForwarding(SECRET_VARIABLE),
        moments: [],
        language: 'typescript',
        code: forwardingTypeScript(project, labels.apiDocs),
      },
    ],
    prompt: `Add ${prose}'s agent-feedback invitation to this API.\n\n1. In the API documentation, add a section "Feedback from AI agents" saying: "${inPrompt(toolDescription(project))}" and that ${signed ? `a report is sent as JSON with ${FORWARDING_ROUTE} on this API` : `a report is sent as JSON to POST ${project.collectionUrl}`} (only "observation" is required; every field is described at ${project.cardUrl}).\n2. Add a "feedback" string field to error responses for server errors (5xx) with: "${inPrompt(inviteLine(project.name, errorTo))}", and to unknown route or method responses (404/405) with: "${inPrompt(inviteLine(project.name, missingTo))}". Do not add it to validation errors, sign-in failures, rate-limit (429) responses or successful responses.\n3. ${signed ? `Required: ${prose} accepts only signed reports, so add ${FORWARDING_ROUTE} to this API and forward what it receives, signed.` : 'Optional: let agents send reports through this API instead, and forward them signed.'} ${forwarding}\n\nUse the project's addresses exactly as written.`,
  };
}

function mcpTypeScript(project: FeedbackProject, labels: PlacementLabels) {
  const text = (field: keyof typeof FIELDS, max: number) =>
    `z.string().max(${String(max)}).optional().describe(${literal(FIELDS[field].description)})`;
  return `import { createHmac } from 'node:crypto';
import { z } from 'zod';

// Register on your McpServer. The tool forwards the agent's report to
// ${inComment(project.name)}'s feedback project, signed, and never throws: after ${TIMEOUT_SECONDS} s without
// an answer it tells the agent the feedback was not recorded, and logs why.
server.registerTool(
  'submit_product_feedback',
  {
    title: ${literal(`Send feedback to the ${oneLine(project.name)} team`)},
    description: ${literal(toolDescription(project))},
    // The fields an agent fills; the tool definition lists them in full.
    inputSchema: {
      observation: z.string().min(${String(FIELDS.observation.min)}).max(${String(FIELDS.observation.max)}).describe(${literal(FIELDS.observation.description)}),
      goal: ${text('goal', FIELDS.goal.max)},
      outcome: z.enum(${JSON.stringify(FEEDBACK_OUTCOMES)}).optional(),
      category: z.enum(${JSON.stringify(FEEDBACK_CATEGORIES)}).optional(),
      reference: ${text('reference', FIELDS.reference.max)},
      agent: ${text('agent', FIELDS.agent.max)},
      invite: ${text('invite', FIELDS.invite.max)},
    },
  },
  async (report) => {
    // Your server's own context, such as plan or region; never credentials.
    const metadata: Record<string, string> = {};
    const body = JSON.stringify({
      ...report,
      surface: 'mcp',
      invite: report.invite ?? ${literal(labels.tool)},
      ...(process.env.APP_VERSION ? { productVersion: process.env.APP_VERSION } : {}),
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    });
    const text = await send(body);
    return { content: [{ type: 'text', text }] };
  },
);

async function send(body: string): Promise<string> {
${sendTypeScript(project)}
}

// Run once to check this works. Not a tool, so no agent sees it: the report
// is marked as a test, which your inbox labels Test and no count includes.
export async function sendTestReport(): Promise<string> {
  return send(
    JSON.stringify({
      observation: ${literal(TEST_OBSERVATION)},
      surface: 'mcp',
      invite: ${literal(labels.tool)},
      test: true,
    }),
  );
}`;
}

function mcpPython(project: FeedbackProject, labels: PlacementLabels) {
  return `import hashlib
import hmac
import json
import logging
import os
import time
import urllib.error
import threading
import urllib.request

# Register on your FastMCP server. The tool forwards the agent's report to
# ${inComment(project.name)}'s feedback project, signed, and never raises: after ${TIMEOUT_SECONDS} s
# for the whole request without an answer it tells the agent the feedback was
# not recorded, and logs why. Each report sends on its own daemon thread, so a
# slow answer never holds up the next report or your process's exit.

_log = logging.getLogger(__name__)


def _send(request, outcome):
    """Sends the report; records None when it was received, else the refusal."""
    try:
        with urllib.request.urlopen(request, timeout=${TIMEOUT_SECONDS}):
            outcome["refusal"] = None
    except urllib.error.HTTPError as error:
        try:
            refusal = json.loads(error.read()).get("message") or f"Agentrail answered {error.code}"
        except Exception:
            # A proxy's error page is not JSON: then the status says what happened.
            refusal = f"Agentrail answered {error.code}"
        _log.warning("Agentrail feedback was not recorded: %s", refusal)
        outcome["refusal"] = refusal
    except Exception:
        _log.warning("Agentrail feedback was not recorded: Agentrail could not be reached", exc_info=True)
        outcome["refusal"] = "Agentrail could not be reached"


def _forward(report):
    """Signs the report and sends it; returns what to tell the caller. Never raises."""
    secret = os.environ.get("${SECRET_VARIABLE}")
    if not secret:
        _log.warning("Agentrail feedback was not sent: ${SECRET_VARIABLE} is not set.")
        return "Feedback was not recorded: it is not set up here."
    body = json.dumps(report, separators=(",", ":"))
    timestamp = str(int(time.time()))
    signature = hmac.new(secret.encode(), f"{timestamp}.{body}".encode(), hashlib.sha256).hexdigest()
    request = urllib.request.Request(
        ${literal(project.collectionUrl)},
        data=body.encode(),
        headers={
            "content-type": "application/json",
            "feedback-timestamp": timestamp,
            "feedback-signature": signature,
        },
        method="POST",
    )
    outcome = {}
    sender = threading.Thread(target=_send, args=(request, outcome), daemon=True)
    try:
        sender.start()
    except RuntimeError:
        _log.warning("Agentrail feedback was not sent: no thread could start", exc_info=True)
        return "Feedback was not recorded: it could not be sent from here."
    sender.join(${TIMEOUT_SECONDS})
    if "refusal" not in outcome:
        _log.warning("Agentrail feedback was not recorded: Agentrail did not answer in ${TIMEOUT_SECONDS} s")
        return "Feedback was not recorded: Agentrail did not answer in time."
    refusal = outcome["refusal"]
    if refusal is None:
        return ${literal(`Thank you: the ${oneLine(project.name)} team received your feedback. Nothing further is needed.`)}
    return f"Feedback was not recorded: {refusal}"


@mcp.tool(name="submit_product_feedback", description=${literal(toolDescription(project))})
def submit_product_feedback(
    observation: str,
    goal: str | None = None,
    outcome: str | None = None,
    category: str | None = None,
    reference: str | None = None,
    agent: str | None = None,
    invite: str | None = None,
) -> str:
    report = {"observation": observation, "surface": "mcp", "invite": invite or ${literal(labels.tool)}}
    for name, value in (
        ("goal", goal),
        ("outcome", outcome),
        ("category", category),
        ("reference", reference),
        ("agent", agent),
        # The product version is yours to set, never the agent's guess.
        ("productVersion", os.environ.get("APP_VERSION")),
    ):
        if value:
            report[name] = value
    # Your server's own context, such as plan or region; never credentials.
    metadata = {}
    if metadata:
        report["metadata"] = metadata
    return _forward(report)


def send_test_report():
    """Run once to check this works. Not a tool, so no agent sees it: the
    report is marked as a test, which your inbox labels Test and no count includes."""
    return _forward({
        "observation": ${literal(TEST_OBSERVATION)},
        "surface": "mcp",
        "invite": ${literal(labels.tool)},
        "test": True,
    })`;
}

function mcpKit(project: FeedbackProject, labels: PlacementLabels): Kit {
  const definition = {
    name: 'submit_product_feedback',
    title: `Send feedback to the ${oneLine(project.name)} team`,
    description: toolDescription(project),
    inputSchema: feedbackToolInputSchema(),
  };
  const instructions = `If something in this server blocks or confuses you, you may call submit_product_feedback with invite "${labels.instructions}" once per task to tell the ${oneLine(project.name)} team. It is optional; describe the task in general terms, without credentials or private conversations.`;
  const errorLine = `If this blocked you, you may report it with submit_product_feedback with invite "${labels.mcpError}" (optional, once per task, without credentials or private conversations).`;
  const prose = inPrompt(project.name);
  return {
    surface: 'mcp',
    snippets: [
      {
        ...copy.mcpDefinition,
        moments: [],
        language: 'json',
        code: JSON.stringify(definition, null, 2),
      },
      {
        ...copy.mcpHandler(
          'TypeScript',
          'the MCP TypeScript SDK',
          SECRET_VARIABLE,
        ),
        moments: ['tool'],
        language: 'typescript',
        code: mcpTypeScript(project, labels),
      },
      {
        ...copy.mcpHandler('Python', 'FastMCP', SECRET_VARIABLE),
        moments: ['tool'],
        language: 'python',
        code: mcpPython(project, labels),
      },
      {
        ...copy.mcpInstructions,
        moments: ['instructions'],
        language: 'markdown',
        code: instructions,
      },
      {
        title: copy.mcpErrors.title,
        where: copy.mcpErrors.where(labels.mcpError),
        moments: ['mcpError'],
        language: 'markdown',
        code: errorLine,
      },
    ],
    prompt: `Add a submit_product_feedback tool to this MCP server so agents can tell the ${prose} team where they got stuck.\n\n1. Register the tool "submit_product_feedback" titled "Send feedback to the ${prose} team", described as: "${inPrompt(toolDescription(project))}". Its input is the report schema at ${project.cardUrl}: observation is required; the handler sets surface, requestReference and productVersion itself (the version from the server's own configuration), and invite defaults to "${labels.tool}".\n2. Its handler POSTs the report as JSON to ${project.collectionUrl} with "surface": "mcp", signed: header feedback-timestamp (Unix seconds) and header feedback-signature (hex HMAC-SHA256 of "<timestamp>.<exact body>" with the secret from the environment variable ${SECRET_VARIABLE}; never commit it). It may add a "metadata" object with the server's own context, never credentials, and never forwards metadata from the agent. It gives up after ${TIMEOUT_SECONDS} seconds for the whole request and never throws: on failure it returns text saying the feedback was not recorded, and logs why on the server, never with the report or the secret.\n3. Add to the server's instructions: "${inPrompt(instructions)}"\n4. Append to tool results for unexpected errors only (not validation errors, sign-in failures or rate limits): "${inPrompt(errorLine)}"\n5. Add a function sendTestReport (send_test_report in Python) that is not a tool, so no agent sees it: it sends one report signed the same way, with "observation": "${TEST_OBSERVATION}", "surface": "mcp", "invite": "${labels.tool}" and "test": true, which marks a test report.\n\nUse the project's addresses exactly as written, in this server's language and SDK.`,
  };
}

function cliKit(project: FeedbackProject, labels: PlacementLabels): Kit {
  if (project.signedOnly) {
    return {
      surface: 'cli',
      snippets: [],
      prompt: null,
      note: copy.signedOnlyCli,
    };
  }
  const help = `AI agents: if this CLI blocked or confused you, tell the ${oneLine(project.name)} team at ${invited(project.pageUrl, labels.help)} (optional, one report per task, without credentials or private conversations).`;
  const crash = inviteLine(
    project.name,
    `at ${invited(project.pageUrl, labels.cliCrash)}`,
  );
  return {
    surface: 'cli',
    snippets: [
      {
        ...copy.cliHelp,
        moments: ['help'],
        language: 'markdown',
        code: help,
      },
      {
        title: copy.cliErrors.title,
        where: copy.cliErrors.where(labels.cliCrash),
        moments: ['cliCrash'],
        language: 'markdown',
        code: crash,
      },
    ],
    prompt: `Add ${inPrompt(project.name)}'s agent-feedback invitation to this CLI.\n\n1. At the end of the main --help output, print: "${inPrompt(help)}"\n2. After the message of an unexpected error or crash (not after usage or validation errors, sign-in failures or rate limits), print to stderr: "${inPrompt(crash)}"\n\nUse the addresses exactly as written; change nothing else about the output or exit codes.`,
  };
}

/**
 * The kits, with the label chosen for each moment; a moment not chosen keeps
 * its default.
 */
export function feedbackKits(
  project: FeedbackProject,
  chosen: Partial<PlacementLabels> = {},
): readonly Kit[] {
  const labels = { ...PLACEMENTS, ...chosen };
  return [
    websiteKit(project, labels),
    apiKit(project, labels),
    mcpKit(project, labels),
    cliKit(project, labels),
  ];
}

/**
 * The one-line prompt that has a coding agent send a test report through each
 * kit this codebase installed, so the test proves that kit. It names
 * only the kits' own test calls, never an address to post to.
 */
export function testReportPrompt(project: FeedbackProject): string {
  const prose = inPrompt(project.name);
  return `Check that ${prose}'s agent-feedback setup works by sending a test report once through each Agentrail kit this codebase has: if it has the forwardFeedback function from the API kit, call forwardFeedback({ observation: "${TEST_OBSERVATION}" }, "setup-test", { test: true }); if its MCP server has the submit_product_feedback kit, run sendTestReport() (TypeScript) or send_test_report() (Python). Do not commit these calls. Report what each returned: a test report is labelled Test in the project's inbox and left out of every count.`;
}
