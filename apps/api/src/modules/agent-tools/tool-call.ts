import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import {
  ApplicationError,
  translateDatabaseError,
} from '../../errors/index.js';
import type { ToolHandler, ToolOutcome } from './tool-kit.js';

/**
 * One tool call, shared by the MCP server and Ask Agentrail. A refusal the
 * caller can act on is the tool's answer, in its own words -- a database
 * conflict too, translated as the REST error handler translates it; anything
 * else is a failure and throws, for the caller to report once.
 */
export async function runTool(
  handler: ToolHandler,
  context: OrganizationAccessContext,
  args: Record<string, unknown>,
): Promise<ToolOutcome> {
  try {
    return await handler(context, args);
  } catch (error) {
    const refusal = translateDatabaseError(error);
    if (refusal instanceof ApplicationError && refusal.statusCode < 500) {
      return { kind: 'error', message: refusal.message };
    }
    throw error;
  }
}

/** What a model reads of an outcome: a refusal's message, or the summary and the data. */
export function outcomeText(outcome: ToolOutcome): string {
  return outcome.kind === 'error'
    ? outcome.message
    : `${outcome.summary}\n\n${JSON.stringify(outcome.data)}`;
}
