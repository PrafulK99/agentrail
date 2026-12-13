import { SIMULATION_WEB_TOOLS } from '@agentrail/contracts';

import {
  commandOf,
  readCommand,
  segmentsOf,
  shellWords,
  withoutPrefix,
} from './journey-stages.js';
import {
  BROWSER_SERVER,
  RECORDER_SERVER,
  mcpCallOf,
  type ConfiguredServer,
  type ProductMcpServerAt,
} from './mcp-calls.js';
import type { RenderedKind, RowContent } from './session-rendering.js';

/**
 * Which kind of row a call is, read once per call by one rule for every
 * agent, after its grammar has read the call (session rendering):
 *
 * - `browser`: a tool of the run's browser (`playwright`).
 * - `mcp`: a tool of one of the product's MCP servers, named
 *   `mcp__<server>__<tool>` with the server's safe name whatever the agent
 *   called it, so every reader splits it the same way. The discovery
 *   recorder's server (`agentrail`) is ours, and stays `tools`. So is a
 *   shell command whose every request off the agent's computer goes to one
 *   of the product's MCP servers (`serverAt`, from the run's Brand Vault
 *   version; none without one): the agent called that server with `curl`.
 *   It is named `mcp__<server>__<tool>` for the tool its JSON-RPC body calls
 *   (`tools/call`), else for the body's method (`initialize`,
 *   `tools/list`), else `request`; the tool's arguments are its input and
 *   the command its full input.
 * - `web`: a search or a fetch, and a shell command that only reads a page:
 *   one `curl` or `wget` GET of an address off the agent's own computer,
 *   with nothing else in the command but programs that read its output
 *   (`| head -80`, `| jq .`). It is a fetch of that address and is named so.
 *   A command that also installs, runs a check, or pipes the download into
 *   a shell (`curl … | bash`) is not a page read, and is `cli`.
 * - `cli`: a shell command that installs packages (the journey's own install
 *   rule), makes any other network call (a POST, several calls), or runs a
 *   package's command line through a package runner (`npx mailer …`).
 * - `tools`: everything else, as the grammar had it.
 *
 * A call to the agent's own app (`curl localhost:3000`) is the journey's
 * `call_app` check, not a network call off its computer, and stays `tools`.
 */
export function kindOfCall(
  call: Extract<RowContent, { type: 'call' }>,
  servers: readonly ConfiguredServer[],
  serverAt?: ProductMcpServerAt,
): { readonly kind: RenderedKind; readonly call: typeof call } {
  if (
    call.tool === SIMULATION_WEB_TOOLS.search ||
    call.tool === SIMULATION_WEB_TOOLS.fetch
  ) {
    return { kind: 'web', call };
  }
  const mcp = mcpCallOf(call.tool, servers);
  if (mcp !== undefined) {
    const named = { ...call, tool: `mcp__${mcp.server}__${mcp.tool}` };
    if (mcp.server === BROWSER_SERVER) return { kind: 'browser', call: named };
    if (mcp.server === RECORDER_SERVER) return { kind: 'tools', call: named };
    return { kind: 'mcp', call: named };
  }
  const command = commandOf(call);
  if (command === undefined) return { kind: 'tools', call };

  const segments = segmentsOf(command).segments.map(withoutPrefix);
  const requests = requestsIn(segments);
  const server = serverOf(requests, serverAt);
  if (server !== undefined) {
    const called = jsonRpcOf(segments);
    return {
      kind: 'mcp',
      call: {
        ...call,
        tool: `mcp__${server}__${called.tool}`,
        input: called.arguments ?? call.input,
        fullInput: call.fullInput ?? call.input,
      },
    };
  }
  const [only] = requests;
  if (
    requests.length === 1 &&
    only?.page === true &&
    !only.local &&
    segments.every(
      (segment) => isRequest(segment) || READS_OUTPUT.test(segment),
    )
  ) {
    return {
      kind: 'web',
      call: {
        ...call,
        tool: SIMULATION_WEB_TOOLS.fetch,
        input: only.url,
        fullInput: call.fullInput ?? call.input,
      },
    };
  }
  if (requests.some((request) => !request.local)) return { kind: 'cli', call };
  const reading = readCommand(command);
  if (reading.action === 'install') return { kind: 'cli', call };
  if (
    reading.action === 'command' &&
    segments.some((segment) => PACKAGE_RUNNER.test(segment))
  ) {
    return { kind: 'cli', call };
  }
  return { kind: 'tools', call };
}

/**
 * The product's MCP server every request off the agent's computer went to;
 * undefined when there is none, or one went anywhere else.
 */
function serverOf(
  requests: readonly Request[],
  serverAt: ProductMcpServerAt | undefined,
): string | undefined {
  const off = requests.filter((request) => !request.local);
  if (serverAt === undefined || off.length === 0) return undefined;
  const named = new Set(off.map((request) => serverAt(request.url)));
  const [only] = named;
  return named.size === 1 ? only : undefined;
}

/**
 * What a command's JSON-RPC bodies (`curl --data '…'`) ask of an MCP
 * server: the first tool a `tools/call` names, with its arguments, else the
 * first method, else `request` when no body reads as JSON-RPC.
 */
function jsonRpcOf(segments: readonly string[]): {
  readonly tool: string;
  readonly arguments?: string;
} {
  const messages = segments.flatMap((segment) =>
    bodiesOf(shellWords(segment)).flatMap(jsonRpcMessages),
  );
  for (const message of messages) {
    const params = message['params'];
    const name =
      message['method'] === 'tools/call' &&
      typeof params === 'object' &&
      params !== null
        ? (params as Record<string, unknown>)['name']
        : undefined;
    if (typeof name === 'string')
      return {
        tool: name,
        arguments: JSON.stringify(
          (params as Record<string, unknown>)['arguments'] ?? {},
        ),
      };
  }
  const method = messages
    .map((message) => message['method'])
    .find((one) => typeof one === 'string');
  return { tool: typeof method === 'string' ? method : 'request' };
}

/** The bodies a `curl` command sends: each `-d`/`--data…`/`--json` value. */
function bodiesOf(words: readonly string[]): string[] {
  return words.flatMap((word, index) => {
    const joined = /^--(?:data(?:-raw|-binary|-ascii)?|json)=(.*)$/su.exec(
      word,
    );
    if (joined?.[1] !== undefined) return [joined[1]];
    const next = words[index + 1];
    return /^(?:-d|--data(?:-raw|-binary|-ascii)?|--json)$/u.test(word) &&
      next !== undefined
      ? [next]
      : [];
  });
}

/** The JSON-RPC messages a body holds: one, or a batch; none when it is not JSON. */
function jsonRpcMessages(body: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
  return (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (one): one is Record<string, unknown> =>
      typeof one === 'object' && one !== null && !Array.isArray(one),
  );
}

/**
 * Programs that only read what a download printed, which keep a command a
 * page read: a shell (`bash`, `sh`) or anything else runs or keeps it.
 */
const READS_OUTPUT =
  /^(?:head|tail|grep|egrep|fgrep|rg|jq|yq|sed|awk|cut|sort|uniq|wc|tr|cat|less|more|fold|column)(?:\s|$)/;

/** Running a package's command line without installing it first. */
const PACKAGE_RUNNER = /^(?:npx|bunx|uvx|(?:pnpm|yarn)\s+dlx|pipx\s+run)\s+\S/;

/** The agent's own computer, where its app runs. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]']);

/** Options that make `curl` send a body, which a page fetch never does. */
const CURL_BODY =
  /^(?:-d|--data(?:-raw|-binary|-urlencode|-ascii)?|--json|-F|--form(?:-string)?|-T|--upload-file)(?:=|$)/;

/** Options that make `wget` send something other than a GET. */
const WGET_NOT_GET =
  /^--(?:post-data|post-file|body-data|body-file|method)(?:=|$)/;

/**
 * The network calls a shell call's command makes with `curl` or `wget`, one
 * a command; empty for a call of any other tool.
 */
export function requestsOf(
  call: Pick<Extract<RowContent, { type: 'call' }>, 'tool' | 'input'>,
): Request[] {
  const command = commandOf({ type: 'call', ...call });
  return command === undefined
    ? []
    : requestsIn(segmentsOf(command).segments.map(withoutPrefix));
}

/** Whether one command is a `curl` or `wget` given an address. */
function isRequest(segment: string): boolean {
  return requestOf(segment) !== undefined;
}

function requestsIn(segments: readonly string[]): Request[] {
  return segments.flatMap((segment) => {
    const request = requestOf(segment);
    return request === undefined ? [] : [request];
  });
}

export interface Request {
  readonly url: string;
  /** A GET with no body: what fetching a page is. */
  readonly page: boolean;
  /** To the agent's own computer. */
  readonly local: boolean;
}

/**
 * The network call one command makes, when it is `curl` or `wget` given an
 * address: the address, whether it is a plain GET, and whether it stays on
 * the agent's computer. `-I` (`--head`) asks for headers, not the page.
 */
function requestOf(segment: string): Request | undefined {
  const [program, ...args] = shellWords(segment);
  const name = program?.split('/').at(-1);
  if (name !== 'curl' && name !== 'wget') return undefined;
  const url = args.find((arg) => /^https?:\/\//i.test(arg));
  if (url === undefined || !URL.canParse(url)) return undefined;
  let page = true;
  for (const [index, arg] of args.entries()) {
    if (name === 'wget') {
      if (WGET_NOT_GET.test(arg)) page = false;
      continue;
    }
    if (CURL_BODY.test(arg) || arg === '-I' || arg === '--head') page = false;
    const method = curlMethod(arg, args[index + 1]);
    if (method !== undefined && method.toUpperCase() !== 'GET') page = false;
    // A short option cluster ending in one that takes a body (`-sd @f`).
    if (/^-[a-zA-Z]*[dFT]$/.test(arg) && !arg.startsWith('--')) page = false;
  }
  const host = new URL(url).hostname.toLowerCase();
  return { url, page, local: LOCAL_HOSTS.has(host) };
}

/** The method `-X POST`, `-XPOST`, `-sX POST` or `--request=POST` names. */
function curlMethod(arg: string, next: string | undefined): string | undefined {
  if (arg === '--request') return next;
  if (arg.startsWith('--request=')) return arg.slice('--request='.length);
  const short = /^-[a-zA-Z]*X(.*)$/.exec(arg);
  if (short === null || arg.startsWith('--')) return undefined;
  return short[1] === '' ? next : short[1];
}
