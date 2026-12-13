import { z } from 'zod';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import type { AgentrailDocs } from '../../adapters/agentrail-docs/docs-adapter.js';
import { InvariantViolationError, NotFoundError } from '../../errors/index.js';
import type { ModelTool } from '../../ports/ask-agentrail-model.js';
import type { AgentTool } from '../agent-tools/definition.js';
import { offers } from '../agent-tools/mcp-server.js';
import { outcomeText, runTool } from '../agent-tools/tool-call.js';
import { withShownMoney } from './money-shown.js';
import type { ToolHandler } from '../agent-tools/tool-kit.js';
import type {
  CardFacts,
  CardFactsOutcome,
  CardFactsReader,
} from './card-facts.js';
import { readableResult } from './result-size.js';

/**
 * The chat's two tools over the catalog: one describes the
 * operations the person is offered, one runs an operation by name. Two
 * schemas stand in for every tool's, and the role rules are the MCP server's
 * own `offers`: the full server, never the read-only one.
 *
 * Pattern: a facade over the catalog.
 */

export const DESCRIBE_OPERATIONS = 'describe_operations';
export const RUN_OPERATION = 'run_operation';

/** An operation the chat reaches only through `run_operation`. */
interface DocsOperation {
  readonly name: 'docs_list' | 'docs_read';
  readonly title: string;
  readonly description: string;
  readonly input: z.ZodObject;
}

const DOCS_OPERATIONS: readonly DocsOperation[] = [
  {
    name: 'docs_list',
    title: "List Agentrail's docs",
    description:
      "Every page of Agentrail's public docs, each with its link and one line on what it covers. Use it to find the page that explains how Agentrail works, then read it with docs_read.",
    input: z.object({}).strict(),
  },
  {
    name: 'docs_read',
    title: 'Read a docs page',
    description:
      "One page of Agentrail's public docs as markdown. Give the page as its link from docs_list or as its path, such as /guides/agent-readiness. Link the page you used in the answer.",
    input: z
      .object({
        page: z
          .string()
          .min(1)
          .describe('The page: its link from docs_list, or its path.'),
      })
      .strict(),
  },
];

type Operation =
  | { readonly kind: 'tool'; readonly tool: AgentTool }
  | { readonly kind: 'docs'; readonly operation: DocsOperation };

/** What one call to one of the two tools comes to. */
export type OperationOutcome =
  /** Ran, or was refused: what the model reads. */
  | {
      readonly kind: 'result';
      readonly ok: boolean;
      readonly summary?: string;
      readonly content: string;
    }
  /** A change: it waits for the person's approval on a card. */
  | {
      readonly kind: 'card';
      readonly tool: string;
      readonly input: Record<string, unknown>;
      readonly facts: CardFacts;
    };

const describeInputSchema = z
  .object({
    names: z
      .array(z.string())
      .min(1)
      .describe('The operations to describe, by name.'),
  })
  .strict();

const runInputSchema = z
  .object({
    name: z.string().describe('The operation, by name.'),
    input: z
      .record(z.string(), z.unknown())
      .describe(
        "The operation's input as an object, as describe_operations gives its fields.",
      ),
  })
  .strict();

export function jsonSchemaOf(schema: z.ZodType): ModelTool['inputSchema'] {
  const json = z.toJSONSchema(schema, { io: 'input' });
  delete json.$schema;
  return json as ModelTool['inputSchema'];
}

function notOffered(
  name: string,
): OperationOutcome & { readonly kind: 'result' } {
  return {
    kind: 'result',
    ok: false,
    content: `No operation is named ${name}.`,
  };
}

export interface CatalogAccess {
  /** The two tools, described for this person's role. */
  tools(context: OrganizationAccessContext): ModelTool[];
  /** One call of either tool, as the model asked for it. */
  call(
    context: OrganizationAccessContext,
    toolName: string,
    input: Record<string, unknown>,
  ): Promise<OperationOutcome>;
  /**
   * What a card for this change shows beside its input, read now, or why a
   * run now can no longer start.
   */
  factsFor(
    context: OrganizationAccessContext,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<CardFactsOutcome>;
  /**
   * An approved change, run as the person who approved it. The role is the
   * one read for this run: a change no longer offered is refused by name.
   */
  runApproved(
    context: OrganizationAccessContext,
    name: string,
    input: Record<string, unknown>,
  ): Promise<OperationOutcome & { readonly kind: 'result' }>;
}

/**
 * The changes auto-approve may make with no card: scenario edits, topics, tags and the readiness
 * fix prompt. Every other tool, including any added later, shows its card.
 */
export const AUTO_APPROVE_TOOLS: ReadonlySet<string> = new Set([
  'simulations_update_scenario',
  'topics_create',
  'topics_update',
  'tags_create',
  'tags_update',
  'readiness_create_fix_prompt',
]);

/**
 * Whether auto-approve may make this change with no card: it is on the list,
 * and, for a scenario edit, it does not raise what the schedule will spend.
 * A scenario edit raises it when it adds an agent model, puts a held-out
 * scenario back, or sets or changes its workflow (a scenario with no workflow
 * is due at once). It is read against the edit's own `baseState`, which is
 * also the card's before; that is safe because the scenario service refuses
 * an edit whose `baseState` differs from what is stored.
 */
export function autoApprovable(
  tool: string,
  input: Record<string, unknown>,
): boolean {
  if (!AUTO_APPROVE_TOOLS.has(tool)) return false;
  if (tool !== 'simulations_update_scenario') return true;
  // The tool's input schema made both full scenario definitions.
  const base = input.baseState as {
    workflowId: string | null;
    heldOut: boolean;
    agentModelIds: string[];
  };
  const edit = input as typeof base;
  return (
    edit.agentModelIds.every((id) => base.agentModelIds.includes(id)) &&
    !(base.heldOut && !edit.heldOut) &&
    edit.workflowId === base.workflowId
  );
}

export function createCatalogAccess(deps: {
  /** The application's catalog: Core's tools and its extensions'. */
  readonly tools: () => readonly AgentTool[];
  readonly handlers: () => Readonly<Record<string, ToolHandler>>;
  readonly cardFacts: () => CardFactsReader;
  readonly docs: AgentrailDocs;
}): CatalogAccess {
  function offered(context: OrganizationAccessContext): Map<string, Operation> {
    const caller = { role: context.role, readOnly: false };
    return new Map<string, Operation>([
      ...deps
        .tools()
        .filter((tool) => tool.chat && offers(tool, caller))
        .map((tool) => [tool.name, { kind: 'tool', tool }] as const),
      ...DOCS_OPERATIONS.map(
        (operation) => [operation.name, { kind: 'docs', operation }] as const,
      ),
    ]);
  }

  async function runCatalogTool(
    context: OrganizationAccessContext,
    tool: AgentTool,
    input: Record<string, unknown>,
  ): Promise<OperationOutcome & { readonly kind: 'result' }> {
    const handler = deps.handlers()[tool.name];
    if (!handler)
      throw new InvariantViolationError(
        `Agent tool ${tool.name} has no handler`,
      );
    const outcome = await runTool(handler, context, input);
    const readable = readableResult(
      outcomeText(
        outcome.kind === 'result'
          ? { ...outcome, data: withShownMoney(outcome.data) }
          : outcome,
      ),
    );
    return {
      kind: 'result',
      ok: outcome.kind === 'result' && !readable.refused,
      ...(outcome.kind === 'result' && !readable.refused
        ? { summary: outcome.summary }
        : {}),
      content: readable.text,
    };
  }

  async function runDocs(
    operation: DocsOperation,
    input: Record<string, unknown>,
  ): Promise<OperationOutcome & { readonly kind: 'result' }> {
    const answer =
      operation.name === 'docs_list'
        ? await deps.docs.list()
        : // The docs_read schema above made `page` a string.
          await deps.docs.read(input.page as string);
    if (answer.kind === 'error')
      return { kind: 'result', ok: false, content: answer.message };
    const readable = readableResult(answer.text);
    return { kind: 'result', ok: !readable.refused, content: readable.text };
  }

  async function cardFor(
    context: OrganizationAccessContext,
    tool: string,
    input: Record<string, unknown>,
  ): Promise<OperationOutcome> {
    try {
      const outcome = await deps.cardFacts()(context, tool, input);
      // A run now that cannot start gets no card: the model reads why.
      if (outcome.kind === 'refused')
        return { kind: 'result', ok: false, content: outcome.message };
      return { kind: 'card', tool, input, facts: outcome.facts };
    } catch (error: unknown) {
      // The record the change names is not there, or not the person's. A
      // run now is refused now, as every run now that cannot start is; an
      // edit is refused by name when it runs, so its card shows its input.
      if (error instanceof NotFoundError)
        return tool === 'simulations_run_scenario'
          ? { kind: 'result', ok: false, content: error.message }
          : { kind: 'card', tool, input, facts: {} };
      throw error;
    }
  }

  function run(
    context: OrganizationAccessContext,
    name: string,
    input: Record<string, unknown>,
  ): Promise<OperationOutcome> {
    const operation = offered(context).get(name);
    if (!operation) return Promise.resolve(notOffered(name));
    const schema =
      operation.kind === 'tool'
        ? operation.tool.input
        : operation.operation.input;
    const parsed = schema.safeParse(input);
    if (!parsed.success)
      return Promise.resolve({
        kind: 'result',
        ok: false,
        content: parsed.error.message,
      });
    if (operation.kind === 'docs')
      return runDocs(operation.operation, parsed.data);
    // A change runs only after the person approves its card.
    if (!operation.tool.annotations.readOnlyHint)
      return cardFor(context, name, parsed.data);
    return runCatalogTool(context, operation.tool, parsed.data);
  }

  function describe(
    context: OrganizationAccessContext,
    names: readonly string[],
  ): OperationOutcome {
    const operations = offered(context);
    const described = names.map((name) => {
      const operation = operations.get(name);
      if (!operation) return { name, error: `No operation is named ${name}.` };
      const { title, description, input } =
        operation.kind === 'tool' ? operation.tool : operation.operation;
      return {
        name,
        title,
        description,
        input: z.toJSONSchema(input, { io: 'input' }),
      };
    });
    return { kind: 'result', ok: true, content: JSON.stringify(described) };
  }

  return {
    tools(context) {
      const lines = [...offered(context).values()].map((operation) =>
        operation.kind === 'tool'
          ? `- ${operation.tool.name}: ${operation.tool.title}`
          : `- ${operation.operation.name}: ${operation.operation.title}`,
      );
      return [
        {
          name: DESCRIBE_OPERATIONS,
          description: [
            'Describes Agentrail operations: what each returns and the input fields it takes, as JSON Schema. Use it before you run an operation for the first time in a conversation, because run_operation refuses input that does not match. Pass names from the list below; a name not in the list is not available to this person. It reads nothing from the workspace. The operations you can run:',
            ...lines,
          ].join('\n'),
          inputSchema: jsonSchemaOf(describeInputSchema),
        },
        {
          name: RUN_OPERATION,
          description:
            "Runs one Agentrail operation by name, with its input as an object in the shape describe_operations gave, acting with the signed-in person's access. An operation that reads returns its result at once. An operation that changes something, or starts a simulation run or a readiness scan, does not run yet: it is shown to the person on a card, and it runs only if they approve, with its result arriving then. While the person has auto-approve on, a scenario edit, a topic or tag change, or a readiness fix prompt runs at once and returns its result, except a scenario edit that adds an agent model, puts a held-out scenario back or changes its workflow; every other change, and every run, scan or readiness check, still waits on its card. A refusal comes back as a message saying why, for example input that does not match, an operation not available to this person, or a result too large to read, in which case narrow the input or link the page that shows the data.",
          inputSchema: jsonSchemaOf(runInputSchema),
        },
      ];
    },

    call(context, toolName, input) {
      if (toolName === DESCRIBE_OPERATIONS) {
        const parsed = describeInputSchema.safeParse(input);
        return Promise.resolve(
          parsed.success
            ? describe(context, parsed.data.names)
            : { kind: 'result', ok: false, content: parsed.error.message },
        );
      }
      if (toolName === RUN_OPERATION) {
        const parsed = runInputSchema.safeParse(input);
        return parsed.success
          ? run(context, parsed.data.name, parsed.data.input)
          : Promise.resolve({
              kind: 'result',
              ok: false,
              content: parsed.error.message,
            });
      }
      return Promise.resolve({
        kind: 'result',
        ok: false,
        content: `No tool is named ${toolName}.`,
      });
    },

    factsFor: (context, tool, input) => deps.cardFacts()(context, tool, input),
    runApproved(context, name, input) {
      const operation = offered(context).get(name);
      if (operation?.kind !== 'tool') return Promise.resolve(notOffered(name));
      const parsed = operation.tool.input.safeParse(input);
      if (!parsed.success)
        return Promise.resolve({
          kind: 'result',
          ok: false,
          content: parsed.error.message,
        });
      return runCatalogTool(context, operation.tool, parsed.data);
    },
  };
}
