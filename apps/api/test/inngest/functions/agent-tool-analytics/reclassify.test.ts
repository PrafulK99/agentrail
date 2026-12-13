import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createAgentToolCallsReclassifyFunction } from '../../../../src/inngest/functions/agent-tool-analytics/reclassify.js';
import {
  AGENT_TOOL_CALLS_RECLASSIFY,
  type AgentToolCallsReclassifyService,
  type ReclassifyChunkOutcome,
} from '../../../../src/modules/agent-tool-analytics/index.js';

function createClient() {
  return new Inngest({
    id: 'agent-tool-calls-reclassify-test',
    logger: pino({ enabled: false }),
  });
}

describe('agent-tool-calls reclassify Inngest function', () => {
  it('drains stale rows across paced chunks until hasMore is false', async () => {
    const outcomes: ReclassifyChunkOutcome[] = [
      { classed: 9_800, deleted: 200, hasMore: true },
      { classed: 3_400, deleted: 50, hasMore: false },
    ];
    const reclassifyChunk = vi.fn(() => {
      const next = outcomes.shift();
      if (next === undefined) throw new Error('unexpected reclassify call');
      return Promise.resolve(next);
    });
    const service: AgentToolCallsReclassifyService = { reclassifyChunk };

    const fn = createAgentToolCallsReclassifyFunction(createClient(), service);
    const engine = new InngestTestEngine({ function: fn });

    const { result, error } = await engine.execute({
      events: [
        {
          name: AGENT_TOOL_CALLS_RECLASSIFY,
          data: {
            schemaVersion: 1,
            pageSize: 1_000,
            pagesPerStep: 10,
            throttleMs: 250,
            _inngest: { invoke: true },
          },
        },
      ],
      steps: [{ id: 'throttle-0', handler: () => null }],
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({
      status: 'done',
      classed: 13_200,
      deleted: 250,
    });
    expect(reclassifyChunk).toHaveBeenCalledTimes(2);
    expect(reclassifyChunk).toHaveBeenCalledWith({
      pageSize: 1_000,
      maxPages: 10,
    });
  });

  it('chains a continuation event when maxChunksPerRun is reached with more rows left', async () => {
    const reclassifyChunk = vi.fn(() =>
      Promise.resolve({ classed: 1_000, deleted: 0, hasMore: true }),
    );
    const service: AgentToolCallsReclassifyService = { reclassifyChunk };
    const sent: unknown[] = [];

    const fn = createAgentToolCallsReclassifyFunction(createClient(), service, {
      maxChunksPerRun: 2,
    });
    const engine = new InngestTestEngine({ function: fn });

    const { result, error } = await engine.execute({
      events: [
        {
          name: AGENT_TOOL_CALLS_RECLASSIFY,
          data: { schemaVersion: 1, throttleMs: 0 },
        },
      ],
      steps: [
        {
          id: 'continue-reclassify',
          handler: () => {
            sent.push('continued');
            return { ids: ['evt-1'] };
          },
        },
      ],
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({
      status: 'continued',
      classed: 2_000,
      deleted: 0,
    });
    expect(reclassifyChunk).toHaveBeenCalledTimes(2);
    expect(sent).toEqual(['continued']);
  });

  it('rejects invalid event payloads with EventContractError', async () => {
    const reclassifyChunk = vi.fn();
    const fn = createAgentToolCallsReclassifyFunction(createClient(), {
      reclassifyChunk,
    });
    const engine = new InngestTestEngine({ function: fn });

    const { error } = await engine.execute({
      events: [
        {
          name: AGENT_TOOL_CALLS_RECLASSIFY,
          data: { schemaVersion: 2 },
        },
      ],
    });

    expect(error).toBeDefined();
    expect(reclassifyChunk).not.toHaveBeenCalled();
  });
});
