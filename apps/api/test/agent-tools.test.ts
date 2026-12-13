import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SIMULATION_ATTEMPT_MAX } from '@agentrail/contracts';

import { agentTools } from '../src/modules/agent-tools/catalog.js';
import { operationsWithoutTools } from '../src/modules/agent-tools/coverage.js';
import { TOOL_AREAS } from '../src/modules/agent-tools/definition.js';
import { assertHandlersMatchCatalog } from '../src/modules/agent-tools/mcp-server.js';

const SKILL = 'see .agents/skills/agent-surface/SKILL.md';

/** Public operation ID to HTTP method, from the committed description. */
const operations = new Map<string, string>();
const description = JSON.parse(
  readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
) as { paths: Record<string, Record<string, { operationId: string }>> };
for (const path of Object.values(description.paths)) {
  for (const [method, operation] of Object.entries(path)) {
    operations.set(operation.operationId, method.toUpperCase());
  }
}

const inputSchemas = new Map(
  agentTools.map((tool) => [
    tool.name,
    z.toJSONSchema(tool.input, { target: 'draft-2020-12', io: 'input' }),
  ]),
);

describe('agent tool coverage', () => {
  it('gives every public operation a tool or a decision, not both', () => {
    const covered = new Set(agentTools.flatMap((tool) => tool.covers));
    const problems: string[] = [];
    for (const operationId of operations.keys()) {
      const decided = operationId in operationsWithoutTools;
      if (!covered.has(operationId) && !decided) {
        problems.push(
          `${operationId} has no agent tool and no decision in coverage.ts; expose it or record why not (${SKILL})`,
        );
      }
      if (covered.has(operationId) && decided) {
        problems.push(
          `${operationId} is covered by a tool and also decided in coverage.ts; keep one`,
        );
      }
    }
    for (const operationId of [
      ...covered,
      ...Object.keys(operationsWithoutTools),
    ]) {
      if (!operations.has(operationId)) {
        problems.push(
          `${operationId} is not a public operation in agentrail/apps/api/openapi.json`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  // Hosts read the hints to decide whether to ask the user before a call;
  // MCP's destructive means "may overwrite", which a PATCH does, and a PUT
  // replacing the whole record does more. Pause POSTs set existing fields.
  it('never exposes a delete, and marks read-only exactly the tools that only read and destructive exactly those that overwrite', () => {
    const problems: string[] = [];
    for (const tool of agentTools) {
      const methods = tool.covers.map((id) => operations.get(id));
      if (methods.includes('DELETE')) {
        problems.push(`${tool.name} covers a DELETE operation (${SKILL})`);
      }
      const readsOnly = methods.every((method) => method === 'GET');
      if (tool.annotations.readOnlyHint !== readsOnly) {
        problems.push(
          `${tool.name} has readOnlyHint ${String(tool.annotations.readOnlyHint)} but covers ${methods.join(', ')}`,
        );
      }
      const overwrites =
        methods.includes('PATCH') ||
        methods.includes('PUT') ||
        tool.covers.some(
          (id) => id === 'pauseWorkflows' || id === 'pauseScenarios',
        );
      if (tool.annotations.destructiveHint !== overwrites) {
        problems.push(
          `${tool.name} has destructiveHint ${String(tool.annotations.destructiveHint)} but covers ${methods.join(', ')}`,
        );
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('agent tool handlers', () => {
  // The MCP server refuses to start on either disagreement; a handler for a
  // tool the catalog no longer has would otherwise linger unnoticed.
  it('refuses handlers that disagree with the catalog', () => {
    const handler = () =>
      Promise.resolve({ kind: 'error', message: 'unused' } as const);
    const all = Object.fromEntries(
      agentTools.map((tool) => [tool.name, handler]),
    );
    const missing = Object.fromEntries(
      Object.entries(all).filter(([name]) => name !== 'workspaces_list'),
    );

    expect(() => assertHandlersMatchCatalog(missing, agentTools)).toThrow(
      'missing workspaces_list',
    );
    expect(() =>
      assertHandlersMatchCatalog({ ...all, retired_tool: handler }, agentTools),
    ).toThrow('unknown retired_tool');
  });
});

describe('agent tool definitions', () => {
  // Fails if the run reader replaces the shared stored-attempt field with
  // an unbounded integer, admitting a value PostgreSQL cannot read.
  it('keeps run-reader input within the existing stored attempt range', () => {
    const tool = agentTools.find((tool) => tool.name === 'simulations_get_run');
    if (tool === undefined)
      throw new Error('The run reader is missing from the catalog');
    const input = { runId: '01a1012c-353a-7308-b0b7-7a0cb7671c4a' };
    expect(
      tool.input.safeParse({ ...input, attempt: SIMULATION_ATTEMPT_MAX })
        .success,
    ).toBe(true);
    expect(
      tool.input.safeParse({ ...input, attempt: SIMULATION_ATTEMPT_MAX + 1 })
        .success,
    ).toBe(false);
  });

  it('names each tool <area>_<action> once, with a title and a description', () => {
    const pattern = new RegExp(`^(${TOOL_AREAS.join('|')})_[a-z]+(_[a-z]+)*$`);
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const tool of agentTools) {
      if (!pattern.test(tool.name)) {
        problems.push(
          `${tool.name} is not <area>_<action> with an area from TOOL_AREAS (${SKILL})`,
        );
      }
      if (seen.has(tool.name)) problems.push(`${tool.name} is defined twice`);
      seen.add(tool.name);
      if (tool.title.length === 0 || tool.title.length > 60) {
        problems.push(`${tool.name} needs a title of 1 to 60 characters`);
      }
      if (tool.description.length < 40 || tool.description.length > 1024) {
        problems.push(
          `${tool.name} needs a description of 40 to 1024 characters that says what it returns and when to use it`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  // Hosts drop a tool whose input schema is too large, and a model fills in
  // an input it was not told the meaning of by guessing.
  it('keeps every input small and describes every input field', () => {
    const problems: string[] = [];
    for (const [name, schema] of inputSchemas) {
      if (JSON.stringify(schema).length > 16_000) {
        problems.push(`${name} has an input schema over 16,000 characters`);
      }
      const properties = (schema.properties ?? {}) as Record<
        string,
        { description?: string }
      >;
      for (const [field, property] of Object.entries(properties)) {
        if (!property.description) {
          problems.push(`${name}.${field} has no description (${SKILL})`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // Regenerate after an intended change to a tool:
  // pnpm --filter @agentrail/api test:unit -u
  it('matches the committed agentrail/apps/api/agent-tools.json', async () => {
    const manifest = agentTools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      annotations: tool.annotations,
      role: tool.role,
      covers: tool.covers,
      ...(tool.view ? { view: tool.view } : {}),
      inputSchema: inputSchemas.get(tool.name),
    }));
    await expect(`${JSON.stringify(manifest, null, 2)}\n`).toMatchFileSnapshot(
      '../agent-tools.json',
    );
  });
});
