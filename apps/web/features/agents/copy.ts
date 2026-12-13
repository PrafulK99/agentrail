export const agentsCopy = {
  accessOff: 'Agent access is off for this organization',
  accessOffHint:
    'An Admin turned it off, so no agent can use Agentrail here, even one already connected. Your connections are kept for when it is turned back on.',
  accessFailed: 'Whether agents can use Agentrail here could not be checked.',
  accessRefreshFailed:
    'Whether agents can use Agentrail here could not be checked again. Showing what was last loaded.',
  way: 'How agents connect',
  ways: { mcp: 'MCP server', cli: 'CLI' },
  otherHost: 'Other',
  connectionsDocs: 'How agent connections work',
  connectionsDocsUrl: 'https://www.agentrail.co/docs/cli/coding-agents',
  access: 'Access',
  accessLevels: { full: 'Full access', readOnly: 'Read-only' },
  accessHints: {
    full: 'Agents can read and change workspace content, as far as your role allows.',
    readOnly: 'Agents can only read. Nothing they do changes your workspace.',
  },
  serverUrl: 'Server URL',
  hosts: {
    claude: 'Claude Code',
    codex: 'Codex',
    cursor: 'Cursor',
    other: 'Other',
  },
  hostSteps: {
    claude: 'Then run /mcp and choose Authenticate.',
    codex: (name: string) => `Then run codex mcp login ${name}.`,
    cursor: 'Add to ~/.cursor/mcp.json.',
    other: 'Add as a custom connector in your MCP host.',
  },
  mcpUnavailable: 'This deployment has no MCP server yet.',
  install: 'Install',
  installHint: 'Needs Node.js 22 or later. Run it again to update.',
  signIn: 'Sign in',
  signInHint:
    'Opens your browser to confirm a code. Then agentrail tools lists every command your role can use.',
  setUpAgents: 'Set up Claude Code, Codex and Cursor',
  setUpAgentsHint:
    'Gives each one installed here the Agentrail skill and the MCP server, with the access chosen above, for all your projects. Each then signs in to Agentrail itself, and the command says how.',
  cliUnavailable:
    "The CLI works with Agentrail's hosted environments, and this deployment is not one of them. Connect through the MCP server above.",
  setupLoading: 'Loading how to connect…',
  setupFailed: 'How to connect could not be loaded.',
  setupRefreshFailed:
    'How to connect could not be refreshed. Showing what was last loaded.',
  connections: 'Your connections',
  connectionsHint:
    'Apps acting for you. Disconnecting one stops it at once; connecting it again asks you to sign in.',
  app: 'App',
  how: 'Connected through',
  firstUsed: 'First used',
  lastUsed: 'Last used',
  connected: 'Connected',
  lastActive: 'Last active',
  actions: 'Actions',
  interfaces: { mcp: 'MCP', cli: 'CLI' },
  noConnections: 'No agents are connected yet.',
  noConnectionsHint:
    'An agent appears here once it signs in, and you can disconnect it at any time.',
  connectionsLoading: 'Loading your connections…',
  connectionsFailed: 'Your connections could not be loaded.',
  connectionsRefreshFailed:
    'Your connections could not be refreshed. Showing the last loaded list.',
  more: 'More',
  loadingMore: 'Loading…',
  disconnect: 'Disconnect',
  disconnectApp: (app: string) => `Disconnect ${app}`,
  disconnecting: 'Disconnecting…',
  cancel: 'Cancel',
  disconnectTitle: (app: string) => `Disconnect ${app}?`,
  disconnectDescription:
    'It stops working at once. Connecting it again asks you to sign in.',
  disconnected: (app: string) => `${app} disconnected`,
  copy: { idle: 'Copy', copied: 'Copied', failed: 'Could not copy' },
} as const;
