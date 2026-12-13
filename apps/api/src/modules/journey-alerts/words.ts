import type {
  JourneyAlertAnswer,
  JourneyAlertLineKind,
  JourneyAlertReplay,
} from '@agentrail/contracts';
import type { JourneyAlertEntrySurface } from '@agentrail/db';

/**
 * What the emails and Slack messages say for the matcher's codes, in the
 * customer's words. The page words them itself from the same codes.
 */

const SURFACES: Record<JourneyAlertEntrySurface, string> = {
  api: 'API',
  mcp: 'MCP server',
  web_app: 'web app',
  docs: 'docs or website',
};

/** The surface word of an outside group: `API`, `MCP server`, `docs or website`. */
export function surfaceWords(surface: JourneyAlertEntrySurface): string {
  return SURFACES[surface];
}

const STATUSES: Readonly<Record<string, string>> = {
  '400': 'rejected the request',
  '401': 'waiting on sign-in',
  '403': 'refused access',
  '404': 'not found',
  '409': 'answered with a conflict',
  '422': 'rejected it as invalid',
  '429': 'asked to slow down',
};

/**
 * What the product answered, as the status in plain words with its code:
 * `rejected it as invalid (422)`, `refused access (403)`, `not found (404)`,
 * `waiting on sign-in (401)`. Status only, no error name (decision 11).
 */
export function answerWords(answer: string): string {
  switch (answer) {
    case 'mcp_tool_error':
      return 'the tool returned an error';
    case 'jsonrpc_error':
      return 'the server answered with an error';
    // Production tracking decided: the attempt failed.
    case 'failed':
      return 'production tracking saw it fail';
    // Production tracking decided: the attempt went quiet.
    case 'unknown':
      return 'production tracking saw it go quiet';
  }
  const status = Number(answer);
  const words =
    STATUSES[answer] ??
    (status >= 500 ? 'failed with a server error' : 'refused it');
  return `${words} (${answer})`;
}

/**
 * Several answers at one step, each with its count where there is more than
 * one: `rejected it as invalid (422) ×11, refused access (403) ×3`.
 */
export function answersWords(answers: readonly JourneyAlertAnswer[]): string {
  if (answers.length === 1 && answers[0] !== undefined)
    return answerWords(answers[0].answer);
  return countedAnswersWords(answers);
}

/**
 * Each answer with its count, however many there are: a did-not-continue
 * line's answers cover only the journeys production tracking decided, so
 * `production tracking saw it go quiet ×2` never reads as all of them.
 */
export function countedAnswersWords(
  answers: readonly JourneyAlertAnswer[],
): string {
  return answers
    .map((each) => `${answerWords(each.answer)} ×${String(each.count)}`)
    .join(', ');
}

/** An outside group: `not found (404) on api.mailer.example`. */
export function outsideWords(host: string, answer: string): string {
  return `${answerWords(answer)} on ${host}`;
}

/**
 * Where a job's line stopped: `refused at "Send the email"`, `did not
 * continue after "Add a sending domain"`, `waiting on sign-in at "Send the
 * email"`.
 */
export function lineWords(
  kind: JourneyAlertLineKind,
  stepTitle: string,
): string {
  switch (kind) {
    case 'refused':
      return `refused at "${stepTitle}"`;
    case 'did_not_continue':
      return `did not continue after "${stepTitle}"`;
    case 'waiting_on_sign_in':
      return `waiting on sign-in at "${stepTitle}"`;
  }
}

/** The first letter upper-cased, for a sentence that starts with a phrase. */
export function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

/** `15 Nov 2026, 14:45 UTC`. */
export function utcWords(at: Date): string {
  return `${DATE.format(at)} UTC`;
}

const PACIFIC = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/Los_Angeles',
});

/** `Nov 15, 10:00 AM`, Pacific time. */
export function pacificWords(at: Date): string {
  return PACIFIC.format(at);
}

/** `Claude Code (Claude Sonnet 5.5) ×1`. */
export function agentWords(agent: {
  readonly name: string | null;
  readonly model: string | null;
  readonly count: number;
}): string {
  const name = agent.name ?? 'Unnamed agent';
  const model = agent.model === null ? '' : ` (${agent.model})`;
  return `${name}${model} ×${String(agent.count)}`;
}

/** `Codex 7, Claude Code 2`: per agent name, the most first. */
export function agentCountsWords(
  agents: readonly { readonly name: string | null; readonly count: number }[],
): string {
  const byName = new Map<string, number>();
  for (const agent of agents) {
    const name = agent.name ?? 'Unnamed agent';
    byName.set(name, (byName.get(name) ?? 0) + agent.count);
  }
  return [...byName]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name} ${String(count)}`)
    .join(', ');
}

/** `up from 2`, `down from 4`, `new`, or `same`. */
export function trendWords(now: number, before: number): string {
  if (now === before) return 'same';
  if (before === 0) return 'new';
  return now > before
    ? `up from ${String(before)}`
    : `down from ${String(before)}`;
}

/**
 * A stored replay in one line: running, why none runs, or what the judged
 * runs showed; null while it is not decided.
 */
export function replayWords(
  replay: JourneyAlertReplay | null,
  agent: string | null = null,
): string | null {
  if (replay === null) return null;
  switch (replay.state) {
    case 'running':
      return 'Replay running.';
    case 'not_reproduced':
      return 'Why: the replay did not reproduce it; its agents all finished the job.';
    case 'explained':
      return replay.explanation === null
        ? null
        : `Why: ${explanationWords(replay.explanation)}`;
    case 'not_possible':
      return replay.reason === null
        ? null
        : notPossibleWords(replay.reason, agent);
  }
}

/** Why no replay runs. */
export function notPossibleWords(
  reason: NonNullable<JourneyAlertReplay['reason']>,
  agent: string | null,
): string {
  switch (reason) {
    case 'no_job':
      return "No job covers this, so there's no replay.";
    case 'agent_not_runnable':
      return `No replay: ${agent ?? 'this agent'} can't run in simulations yet.`;
    case 'model_not_recorded':
      return 'No replay: model not recorded.';
  }
}

const FAILURE_KINDS: Readonly<Record<string, string>> = {
  product_api_error: 'product API error',
  product_docs_problem: 'docs problem',
  package_install_failure: 'package install failure',
  version_conflict: 'version conflict',
  missing_credentials: 'missing credentials',
  environment: 'environment',
  agent_code: "the agent's own code",
  existing_code: 'existing code',
  network: 'network',
  not_a_problem: 'not a problem',
};

/** A judged failure kind in words: `product API error`. */
export function failureKindWords(kind: string): string {
  return FAILURE_KINDS[kind] ?? kind;
}

/**
 * `2 of 3 runs stopped at "Send the email" (product API error). The agent
 * said: "…"`.
 */
export function explanationWords(
  explanation: NonNullable<JourneyAlertReplay['explanation']>,
): string {
  const first = explanation.stopped[0];
  const total = explanation.runIds.length;
  if (first === undefined)
    return `the replay did not reproduce it; ${total === 1 ? 'its 1 run' : `all ${String(total)} runs`} finished the job.`;
  const where = first.stepTitle === null ? '' : ` at "${first.stepTitle}"`;
  const kind =
    first.failureKind === null
      ? ''
      : ` (${failureKindWords(first.failureKind)})`;
  const quote = first.quote === null ? '' : ` The agent said: "${first.quote}"`;
  return `${String(explanation.stopped.length)} of ${countWords(total, 'replay run')} stopped${where}${kind}.${quote}`;
}

/** `1 agent`, `2 agents`: a count with its noun in the right number. */
export function countWords(count: number, noun: string): string {
  return `${String(count)} ${count === 1 ? noun : `${noun}s`}`;
}
