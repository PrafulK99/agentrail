import type { LinkageEvent } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import {
  sdkMcpCallOf,
  sdkMcpOutcomeOf,
} from '../../src/domain/sdk-mcp-span.js';
import { mcpCallOf } from '../../src/modules/journey-linking/sdk-mcp.js';

describe('how a server SDK MCP call ended', () => {
  // Fails if a tool's failed result is read as its handler failing, or the
  // other way round: each SDK has named a failed result its own way.
  it("tells a tool's failed result from a failed handler", () => {
    for (const errorType of [
      'tool_error',
      'McpOperationError',
      'mcp.toolResultError',
    ])
      expect(sdkMcpOutcomeOf({ status: 2, errorType })).toBe('tool_error');
    expect(sdkMcpOutcomeOf({ status: 2, errorType: 'TypeError' })).toBe(
      'failed',
    );
    expect(sdkMcpOutcomeOf({ status: 2, errorType: null })).toBe('failed');
    expect(sdkMcpOutcomeOf({ status: 0, errorType: null })).toBe('answered');
  });
});

describe('a server SDK MCP span', () => {
  // Fails if failure is read from another status than OTLP's ERROR (2), so a
  // call that failed reads as succeeded or one that answered reads as failed.
  it('names what it called and reads failure from the span status', () => {
    const name = 'mcp.tools/call:workspaces_list';
    expect(sdkMcpCallOf({ name, status: 2 })).toEqual({
      method: 'tools/call',
      name: 'workspaces_list',
      failed: true,
    });
    expect(sdkMcpCallOf({ name, status: 0 })?.failed).toBe(false);
    expect(sdkMcpCallOf({ name, status: 1 })?.failed).toBe(false);
  });

  // Fails if a resource read or a prompt loses its name, or is read as
  // another method, or if a name with a colon in it is cut at the colon.
  it('names resources and prompts by their registered names', () => {
    expect(
      sdkMcpCallOf({ name: 'mcp.resources/read:docs:intro', status: 0 }),
    ).toEqual({ method: 'resources/read', name: 'docs:intro', failed: false });
    expect(
      sdkMcpCallOf({ name: 'mcp.prompts/get:summarize', status: 2 }),
    ).toEqual({ method: 'prompts/get', name: 'summarize', failed: true });
  });

  // Fails if a span that names no MCP call is shown as one.
  it('names nothing for a span that called nothing', () => {
    expect(sdkMcpCallOf({ name: 'mcp.tools/call:', status: 0 })).toBe(null);
    expect(sdkMcpCallOf({ name: 'HTTP POST', status: 0 })).toBe(null);
    expect(sdkMcpCallOf({ name: 'mcp.initialize:x', status: 0 })).toBe(null);
  });
});

describe('the MCP call a step shows', () => {
  const step = {
    http: { tool: 'search_docs' },
    content: null,
  } as unknown as Pick<LinkageEvent, 'http' | 'content'>;

  // Fails if someone reads the step's tool before its span: an SDK that
  // sends the request's facts names its tool on the step, and only the span
  // says how the call ended, so every such call would read as unknown.
  it("takes an SDK step's span over the tool its step names", () => {
    const span = {
      method: 'tools/call',
      name: 'search_docs',
      failed: true,
    } as const;
    expect(mcpCallOf(step, span)).toEqual(span);
    expect(mcpCallOf(step, undefined)).toEqual({
      method: 'tools/call',
      name: 'search_docs',
      failed: null,
    });
  });
});
