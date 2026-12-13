import { InvariantViolationError } from '../../errors/index.js';
import type { AgentTool } from '../agent-tools/definition.js';
import type { ToolHandler } from '../agent-tools/tool-kit.js';
import type { CardFactsReader } from './card-facts.js';

/**
 * The application's catalog (Core's tools and its extensions'), its
 * handlers, and what a card reads beside its input, for the
 * answer job. Inngest's functions are built in `app.ts` before the services
 * the handlers act through, so `app.ts` fills this once at startup, for
 * every role that runs the job or serves Ask Agentrail's routes, and the job
 * reads it when a run executes -- always after startup.
 */
export interface ToolHandlerSlot {
  fill(
    tools: readonly AgentTool[],
    handlers: Readonly<Record<string, ToolHandler>>,
    cardFacts: CardFactsReader,
  ): void;
  tools(): readonly AgentTool[];
  handlers(): Readonly<Record<string, ToolHandler>>;
  cardFacts(): CardFactsReader;
}

export function createToolHandlerSlot(): ToolHandlerSlot {
  let filled:
    | {
        readonly tools: readonly AgentTool[];
        readonly handlers: Readonly<Record<string, ToolHandler>>;
        readonly cardFacts: CardFactsReader;
      }
    | undefined;
  function read() {
    if (!filled)
      throw new InvariantViolationError(
        "An answer ran before the application built Ask Agentrail's tool handlers",
      );
    return filled;
  }
  return {
    fill(tools, handlers, cardFacts) {
      if (filled)
        throw new InvariantViolationError(
          "Ask Agentrail's tool handlers were built twice",
        );
      filled = { tools, handlers, cardFacts };
    },
    tools: () => read().tools,
    handlers: () => read().handlers,
    cardFacts: () => read().cardFacts,
  };
}
