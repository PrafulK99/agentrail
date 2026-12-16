import type { AgentSetup } from '@agentrail/contracts';

// npm's `latest`, so running the command again also updates an older install.
const CLI_PACKAGE = 'agentrail-cli@latest';

/**
 * The server's name in each agent's configuration, as `agentrail agent setup`
 * names it, so both ways of connecting end in the same entry.
 */
function serverName(setup: AgentSetup, readOnly: boolean): string {
  const environment =
    setup.cliEnvironment === 'prod' ? [] : [setup.cliEnvironment ?? 'local'];
  return ['agentrail', ...environment, ...(readOnly ? ['readonly'] : [])].join(
    '-',
  );
}

export interface McpCommands {
  /** The server's name in the agent's configuration. */
  readonly name: string;
  readonly url: string;
  readonly claudeCode: string;
  readonly codex: string;
  readonly cursor: string;
}

/** Undefined when this deployment has no MCP server. */
export function mcpCommands(
  setup: AgentSetup,
  readOnly: boolean,
): McpCommands | undefined {
  const url = readOnly ? setup.readOnlyMcpUrl : setup.mcpUrl;
  if (url === null) return undefined;
  const name = serverName(setup, readOnly);
  return {
    name,
    url,
    claudeCode: `claude mcp add --transport http ${name} ${url}`,
    codex: `codex mcp add ${name} --url ${url}`,
    cursor: JSON.stringify({ mcpServers: { [name]: { url } } }, null, 2),
  };
}

export interface CliCommands {
  readonly install: string;
  readonly signIn: string;
  readonly setUp: string;
}

/** Undefined when the CLI cannot reach this deployment. */
export function cliCommands(
  setup: AgentSetup,
  readOnly: boolean,
): CliCommands | undefined {
  if (!setup.cliServer && setup.cliEnvironment === null) return undefined;
  const environment = setup.cliServer
    ? ` --server ${new URL(setup.cliServer).origin}`
    : setup.cliEnvironment === 'prod'
      ? ''
      : ` --env ${setup.cliEnvironment}`;
  return {
    install: `npm install -g ${CLI_PACKAGE}`,
    signIn: `agentrail login${environment}`,
    setUp: `agentrail agent setup${environment}${readOnly ? ' --read-only' : ''}`,
  };
}
