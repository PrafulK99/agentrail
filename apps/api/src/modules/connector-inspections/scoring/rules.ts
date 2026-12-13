import type { PluginPlatform } from '@agentrail/contracts';
import type { ConnectorCheckArea } from '@agentrail/contracts';

/**
 * The directory rules a submission check scores, each with the page that
 * states it (read 2026-11-12; ChatGPT's pages moved from `apps-sdk/` to
 * `plugins/` and were re-read 2026-11-19). A rule a directory states as a requirement
 * fails there; one it only recommends, or that comes from the MCP
 * specification rather than either directory, is at most a warning.
 */

const CHATGPT_GUIDELINES =
  'https://developers.openai.com/plugins/plugin-guidelines';
const CHATGPT_SUBMISSION =
  'https://developers.openai.com/plugins/deploy/submission';
const CLAUDE_REVIEW =
  'https://claude.com/docs/connectors/building/review-criteria';
const CLAUDE_SUBMISSION =
  'https://claude.com/docs/connectors/building/submission';
const CLAUDE_AUTHENTICATION =
  'https://claude.com/docs/connectors/building/authentication';
const MCP_LIFECYCLE =
  'https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle';
const MCP_RESOURCES =
  'https://modelcontextprotocol.io/specification/2025-06-18/server/resources';

export interface ConnectorRule {
  readonly id: string;
  readonly title: string;
  /** What part of the server it is about, which the plugin page groups by. */
  readonly area: ConnectorCheckArea;
  /** Where each directory states it; a directory not named here has no such rule. */
  readonly sources: Partial<Record<PluginPlatform, string>>;
  /** The directories that require it; elsewhere a miss is a warning. */
  readonly requiredOn: readonly PluginPlatform[];
  readonly fix: string;
}

const both = (chatgpt: string, claude: string) => ({ chatgpt, claude });

export const CONNECTOR_RULES = [
  {
    id: 'mcp-server',
    area: 'server',
    title: 'The server answers MCP over HTTPS',
    sources: both(CHATGPT_SUBMISSION, CLAUDE_SUBMISSION),
    requiredOn: ['chatgpt', 'claude'],
    fix: 'Serve the MCP server at a stable public HTTPS address that answers an initialize request.',
  },
  {
    id: 'mcp-transport-modern',
    area: 'server',
    title: 'The server speaks Streamable HTTP',
    sources: both(CHATGPT_SUBMISSION, CLAUDE_SUBMISSION),
    requiredOn: ['chatgpt', 'claude'],
    fix: 'Serve the MCP server over the Streamable HTTP transport.',
  },
  {
    id: 'mcp-server-identity',
    area: 'server',
    title: 'The server says its name and version',
    sources: both(MCP_LIFECYCLE, MCP_LIFECYCLE),
    requiredOn: [],
    fix: 'Return serverInfo.name and serverInfo.version in the initialize result.',
  },
  {
    id: 'mcp-tool-naming',
    area: 'tools',
    title: 'Tool names say what each tool does',
    sources: { chatgpt: CHATGPT_GUIDELINES },
    requiredOn: [],
    fix: 'Name each tool with a verb and its object in one convention, such as get_order_status.',
  },
  {
    id: 'tool-names-unique',
    area: 'tools',
    title: 'Tool names are unique',
    sources: { chatgpt: CHATGPT_GUIDELINES },
    requiredOn: ['chatgpt'],
    fix: 'Give every tool its own name.',
  },
  {
    id: 'tool-name-length',
    area: 'tools',
    title: 'Tool names are 64 characters or fewer',
    sources: { claude: CLAUDE_REVIEW },
    requiredOn: ['claude'],
    fix: 'Shorten each tool name to 64 characters or fewer.',
  },
  {
    id: 'tool-titles',
    area: 'tools',
    title: 'Every tool has a title',
    sources: { claude: CLAUDE_SUBMISSION },
    requiredOn: ['claude'],
    fix: 'Add a human-readable title to every tool.',
  },
  {
    id: 'mcp-tool-annotations',
    area: 'tools',
    title: 'Tools say whether they only read or can destroy',
    sources: both(CHATGPT_GUIDELINES, CLAUDE_REVIEW),
    requiredOn: ['chatgpt', 'claude'],
    fix: 'Set the hints this directory asks for on every tool: readOnlyHint or destructiveHint for Claude; readOnlyHint, destructiveHint and openWorldHint, each true or false, for ChatGPT.',
  },
  {
    id: 'tool-catch-all',
    area: 'tools',
    title: 'No catch-all tool',
    sources: both(CHATGPT_GUIDELINES, CLAUDE_REVIEW),
    requiredOn: ['chatgpt', 'claude'],
    fix: 'Replace a generic request tool that takes a method and a path with one tool per operation.',
  },
  {
    id: 'tool-descriptions-match',
    area: 'tools',
    title: 'Descriptions and hints match what each tool does',
    sources: both(CHATGPT_GUIDELINES, CLAUDE_REVIEW),
    requiredOn: [],
    fix: 'Describe every tool, mark tools that only read with readOnlyHint, and tools that delete with destructiveHint.',
  },
  {
    id: 'mcp-resource-listing',
    area: 'server',
    title: 'The server lists the resources it offers',
    sources: both(MCP_RESOURCES, MCP_RESOURCES),
    requiredOn: [],
    fix: 'Answer resources/list with the resources the server offers, or stop declaring the resources capability.',
  },
  {
    id: 'mcp-auth-mechanism',
    area: 'sign_in',
    title: 'Sign-in is found from the 401 answer',
    sources: both(CHATGPT_SUBMISSION, CLAUDE_AUTHENTICATION),
    requiredOn: ['claude'],
    fix: 'Answer an unsigned request with 401 and a WWW-Authenticate header naming resource_metadata, and publish that protected resource metadata (RFC 9728).',
  },
  {
    id: 'mcp-oauth-metadata',
    area: 'sign_in',
    title: 'The authorization server publishes its metadata',
    sources: both(CHATGPT_SUBMISSION, CLAUDE_AUTHENTICATION),
    requiredOn: ['claude'],
    fix: 'Publish authorization server metadata (RFC 8414 or OpenID Connect discovery) with issuer, authorization and token endpoints.',
  },
  {
    id: 'mcp-pkce-s256',
    area: 'sign_in',
    title: 'Sign-in supports PKCE with S256',
    sources: { claude: CLAUDE_AUTHENTICATION },
    requiredOn: ['claude'],
    fix: 'Support PKCE with S256 and list it in code_challenge_methods_supported.',
  },
  {
    id: 'client-registration',
    area: 'sign_in',
    title: 'A client can register itself',
    sources: both(CHATGPT_SUBMISSION, CLAUDE_AUTHENTICATION),
    requiredOn: [],
    fix: 'Support Client ID Metadata Documents or dynamic client registration, or give the directory a client you registered for it.',
  },
  {
    id: 'public-pages',
    area: 'listing',
    title: 'The public pages the listing needs are reachable',
    sources: both(CHATGPT_SUBMISSION, CLAUDE_SUBMISSION),
    requiredOn: ['chatgpt', 'claude'],
    fix: 'Publish the pages this directory asks for and add each to the Brand Vault as a key page.',
  },
  {
    id: 'domain-verification',
    area: 'listing',
    title: 'The domain verification file is in place',
    sources: { chatgpt: CHATGPT_SUBMISSION },
    requiredOn: ['chatgpt'],
    fix: 'Serve the verification token from the submission form as plain text at /.well-known/openai-apps-challenge on the MCP server’s host.',
  },
] as const satisfies readonly ConnectorRule[];

export type ConnectorRuleId = (typeof CONNECTOR_RULES)[number]['id'];

export const connectorRuleById: ReadonlyMap<string, ConnectorRule> = new Map(
  CONNECTOR_RULES.map((rule) => [rule.id, rule]),
);

/**
 * The area of the rule a stored result names. Every result a check stores
 * comes from a rule in this list, so a name it does not hold is a result
 * that drifted, and fails here rather than landing in no group.
 */
export function connectorRuleArea(id: string): ConnectorCheckArea {
  const rule = connectorRuleById.get(id);
  if (!rule) throw new UnknownConnectorRuleError(id);
  return rule.area;
}

/** A stored check result names a rule this list does not hold. */
export class UnknownConnectorRuleError extends Error {
  override readonly name = 'UnknownConnectorRuleError';

  constructor(id: string) {
    super(`Reading a check result failed: no connector rule ${id}`);
  }
}

/** The public pages each directory asks a listing for. */
export const REQUIRED_PAGES: Readonly<
  Record<
    PluginPlatform,
    readonly ('website' | 'support' | 'privacy' | 'terms')[]
  >
> = {
  chatgpt: ['website', 'support', 'privacy', 'terms'],
  claude: ['support', 'privacy'],
};
