import { InvariantViolationError } from '../../errors/index.js';
import { agentTools } from './catalog.js';
import type { AgentTool } from './definition.js';
import { createToolHandlers } from './handlers.js';
import { assertHandlersMatchCatalog } from './mcp-server.js';
import type { AgentToolServices, ToolHandler } from './tool-kit.js';

/** One tool a product built on Core adds, with what answers it. */
export interface ExtensionTool {
  readonly definition: AgentTool;
  readonly handler: ToolHandler;
}

/**
 * The catalog one application serves, through its MCP server and Ask
 * Agentrail: Core's tools, then each extension's, and what answers each.
 */
export interface AgentToolRegistry {
  readonly tools: readonly AgentTool[];
  readonly handlers: Readonly<Record<string, ToolHandler>>;
}

/**
 * Core's tools over its services, and the extensions' tools after them.
 * Refuses a tool name given twice, and a catalog whose handlers disagree
 * with it.
 */
export function composeAgentToolRegistry(
  services: AgentToolServices,
  extensionTools: readonly ExtensionTool[],
): AgentToolRegistry {
  const tools: AgentTool[] = [...agentTools];
  const handlers: Record<string, ToolHandler> = {
    ...createToolHandlers(services),
  };
  const names = new Set(tools.map((tool) => tool.name));
  for (const { definition, handler } of extensionTools) {
    if (names.has(definition.name))
      throw new InvariantViolationError(
        `The agent tool ${definition.name} is in the catalog twice`,
      );
    names.add(definition.name);
    tools.push(definition);
    handlers[definition.name] = handler;
  }
  assertHandlersMatchCatalog(handlers, tools);
  return { tools, handlers };
}
