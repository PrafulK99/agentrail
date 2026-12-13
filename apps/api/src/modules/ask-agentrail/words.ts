import type { SimulationSurface } from '@agentrail/contracts';

/**
 * Closed values as the app's pages say them, so a card reads as the page it
 * changes: a surface as the Workflows page and the scenario form name it
 * (agentrail/apps/web/features/workflows/copy.ts), a scenario's kind as the scenario
 * pages do (agentrail/apps/web/features/scenarios/copy.ts).
 */
export const SURFACE_WORDS = {
  website: 'Website',
  docs: 'Documentation',
  api: 'API',
  api_via_sdk: 'API through SDK',
  sdk: 'SDK',
  cli: 'CLI',
  mcp_server: 'MCP server',
  web_app: 'Web app',
  sign_up: 'Sign-up',
  platform_app: 'Platform app',
  agent_skill: 'Agent skill',
  extension: 'Extension',
  other: 'Other',
} satisfies Record<SimulationSurface, string>;

export const SCENARIO_KIND_WORDS: Readonly<Record<string, string>> = {
  not_named: 'Product not named',
  named: 'Product named',
  head_to_head: 'Head-to-head',
};
