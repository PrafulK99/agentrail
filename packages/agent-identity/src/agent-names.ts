import { productTokensOf, type ProductToken } from './user-agent-tokens.js';
import { KNOWN_AGENTS, SIGNERS, type KnownAgent } from './known-agents.js';

/**
 * Who a caller says it is, from the one list of names every reader shares:
 * the journey's actor and its behaviour, agent-tools analytics, and connector
 * usage. A user agent is read as its product tokens, an MCP client by its
 * whole `clientInfo` name, and an OAuth client id that is a URL by its host
 * and path. A name is matched whole and without case, never as words inside
 * another (`not-codex-client`, `precursor-sync/1.0`, `built with cursor`).
 */

export type { AgentType, KnownAgent } from './known-agents.js';

/** What a text named, from the list. */
export interface Named {
  readonly agent: KnownAgent;
  /** The version its token carried, where one did. */
  readonly version: string | null;
}

/**
 * Where a kind ranks when one user agent names several: the harness that
 * made the call over the assistant, the fetcher it went out through
 * (`Claude-User (claude-code/2.1.283; …)` is Claude Code's), a crawler, and a
 * CLI or the library under it last.
 */
const RANK = {
  harness: 0,
  assistant: 1,
  fetcher: 2,
  crawler: 3,
  cli: 4,
  library: 5,
} as const satisfies Record<KnownAgent['type'], number>;

/** A token the list writes: a name, `name/` where it must carry a version, or words naming one product (`github cli`). */
interface Spelling {
  readonly words: readonly string[];
  readonly versioned: boolean;
}

function spellingOf(written: string): Spelling {
  const versioned = written.endsWith('/');
  const name = (versioned ? written.slice(0, -1) : written).toLowerCase();
  return { words: name.split(' '), versioned };
}

const BY_USER_AGENT = KNOWN_AGENTS.flatMap((agent) =>
  agent.userAgent.map((written) => ({ agent, spelling: spellingOf(written) })),
);

const BY_CLIENT = new Map(
  KNOWN_AGENTS.flatMap((agent) =>
    agent.clients.map((client) => [client.toLowerCase(), agent] as const),
  ),
);

/** A version written as its own word after a name in words: `2.40.0`. */
const VERSION_WORD = /^v?\d[\w.+-]*$/u;

/** The version at `index` where the spelling matches the tokens there, else undefined. */
function matchAt(
  tokens: readonly ProductToken[],
  index: number,
  { words, versioned }: Spelling,
): { version: string | null } | undefined {
  const last = words.length - 1;
  for (const [offset, word] of words.entries()) {
    const token = tokens[index + offset];
    // Words before the last carry no version of their own.
    if (token?.name !== word || (offset < last && token.version !== null))
      return undefined;
  }
  const end = tokens[index + last];
  const next = tokens[index + last + 1];
  const version =
    end?.version ??
    (words.length > 1 &&
    next !== undefined &&
    next.version === null &&
    VERSION_WORD.test(next.name)
      ? next.name
      : null);
  if (versioned && version === null) return undefined;
  return { version };
}

/**
 * What a user agent names, the highest-ranked where it names several, of the
 * kinds asked for (all of them unless told); null where it names none.
 */
export function agentOfUserAgent(
  userAgent: string | null,
  kinds?: readonly KnownAgent['type'][],
): Named | null {
  const tokens = productTokensOf(userAgent);
  let best: Named | null = null;
  for (let index = 0; index < tokens.length; index += 1)
    for (const { agent, spelling } of BY_USER_AGENT) {
      if (kinds !== undefined && !kinds.includes(agent.type)) continue;
      const found = matchAt(tokens, index, spelling);
      if (
        found !== undefined &&
        (best === null || RANK[agent.type] < RANK[best.agent.type])
      )
        best = { agent, version: found.version };
    }
  return best;
}

/** The agent an MCP client's own `clientInfo` name is, whole; null for any other. */
export function agentOfClient(client: string | null): KnownAgent | null {
  return client === null ? null : (BY_CLIENT.get(client.toLowerCase()) ?? null);
}

/**
 * The agent ids a customer's CLI detects running it, by the harness the list
 * names: agentrail-cli-sdk's table (agentrail-js packages/cli-sdk/src/
 * agents.ts at cc2407a, after gh's `internal/agents/detect.go` and
 * `@vercel/detect-agent`), read from the variables each agent sets for the
 * commands it runs, and the `AI_AGENT` value VS Code's Copilot writes
 * (`github_copilot_vscode_agent`). Cowork is a Claude Code mode, so it is
 * Claude Code's. An id the list names no harness for (`augment-cli`) is left
 * out rather than guessed.
 */
const CLI_AGENT_HARNESSES = {
  amp: 'Amp',
  antigravity: 'Antigravity',
  codex: 'Codex',
  'gemini-cli': 'Gemini CLI',
  'copilot-cli': 'GitHub Copilot CLI',
  opencode: 'OpenCode',
  cowork: 'Claude Code',
  'claude-code': 'Claude Code',
  'cursor-cli': 'Cursor',
  goose: 'Goose',
  cline: 'Cline',
  'github-copilot-vscode': 'VS Code',
} as const;

/** A CLI agent id mapped to a harness the list does not name, found as the table loads. */
export class CliAgentHarnessError extends Error {
  override readonly name = 'CliAgentHarnessError';
}

const BY_CLI_AGENT = new Map(
  Object.entries(CLI_AGENT_HARNESSES).map(([id, name]) => {
    const agent = KNOWN_AGENTS.find(
      (known) => known.name === name && known.type === 'harness',
    );
    if (agent === undefined)
      throw new CliAgentHarnessError(`No harness named ${name} for ${id}.`);
    return [id, agent] as const;
  }),
);

/** The harness a CLI's detected agent id is (`claude-code`); null for any other. */
export function agentOfCliAgent(id: string | null): KnownAgent | null {
  return id === null ? null : (BY_CLI_AGENT.get(id) ?? null);
}

/** An HTTPS URL, parsed; null for anything else. */
function httpsUrl(text: string): URL | null {
  const url = URL.parse(text);
  return url?.protocol === 'https:' ? url : null;
}

/**
 * The agent an OAuth client id names, where the id is a client metadata URL
 * on a host and path the list gives it: what the issuer fetched to register
 * the client, so its host is the operator's. Null for an opaque id
 * (`client_01…`), whose words say whatever its issuer chose.
 */
export function agentOfClientId(clientId: string | null): KnownAgent | null {
  const url = clientId === null ? null : httpsUrl(clientId);
  if (url === null) return null;
  return (
    KNOWN_AGENTS.find((agent) =>
      agent.clientIds.some((written) => {
        const prefix = new URL(written);
        return (
          url.host === prefix.host && url.pathname.startsWith(prefix.pathname)
        );
      }),
    ) ?? null
  );
}

/** A URL's host, lower-cased; the text itself where it is no URL. */
function hostOf(url: string): string {
  return (URL.parse(url)?.hostname ?? url).toLowerCase();
}

/**
 * The name a known operator goes by here, where a URL is on a host it
 * publishes its keys or its clients under, whole or as a subdomain, never by
 * the words in it: a signature or a client metadata URL proves control of the
 * host and nothing about a brand.
 */
export function operatorOf(url: string): string | null {
  return signerOf(url)?.name ?? null;
}

/** The known operator a URL's host is on, exact where required or by subdomain. */
export function signerOf(url: string): (typeof SIGNERS)[number] | null {
  const host = hostOf(url);
  return (
    SIGNERS.find((signer) =>
      signer.exact === true
        ? host === signer.host
        : host === signer.host || host.endsWith(`.${signer.host}`),
    ) ?? null
  );
}

/** The kinds that are an agent: not a CLI, and not the library under one. */
export const AGENT_KINDS = [
  'harness',
  'assistant',
  'fetcher',
  'crawler',
] as const satisfies readonly KnownAgent['type'][];

/**
 * The agent a step's caller says it is: its MCP client's own name first, then
 * its user agent. Never a library or a CLI: a program anyone may run.
 */
export function agentNamed(
  client: string | null,
  userAgent: string | null,
): Named | null {
  const byClient = agentOfClient(client);
  return byClient === null
    ? agentOfUserAgent(userAgent, AGENT_KINDS)
    : { agent: byClient, version: null };
}

/** Every name an agent goes by here: a product's, never a library's, a CLI's or a raw id. */
export const KNOWN_AGENT_NAMES: ReadonlySet<string> = new Set([
  ...KNOWN_AGENTS.filter(
    ({ type }) => type !== 'library' && type !== 'cli',
  ).map(({ name }) => name),
  ...SIGNERS.map(({ name }) => name),
]);

export { agentOfClientId as agentOfOAuthClient };

export function isKnownAgentName(name: string): boolean {
  return KNOWN_AGENT_NAMES.has(name);
}
