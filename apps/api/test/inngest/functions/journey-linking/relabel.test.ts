import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import {
  createJourneyLinkingRelabelAllFunction,
  createJourneyLinkingRelabelFunction,
} from '../../../../src/inngest/functions/journey-linking/relabel.js';
import {
  JOURNEY_LINKING_RELABEL,
  JOURNEY_LINKING_RELABEL_ALL,
  RELABELLED,
  type JourneyRelabelService,
  type RelabelChunkResult,
  type WorkspaceScope,
} from '../../../../src/modules/journey-linking/index.js';

const SCOPE_1: WorkspaceScope = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};

const SCOPE_2: WorkspaceScope = {
  orgId: '019a0000-0000-7000-8000-0000000000a2',
  workspaceId: '019a0000-0000-7000-8000-0000000000b2',
};

function zeroByLabel(
  overrides?: Partial<Record<(typeof RELABELLED)[number], number>>,
): Record<(typeof RELABELLED)[number], number> {
  return {
    ...(Object.fromEntries(RELABELLED.map((label) => [label, 0])) as Record<
      (typeof RELABELLED)[number],
      number
    >),
    ...overrides,
  };
}

function createClient() {
  return new Inngest({
    id: 'journey-linking-relabel-test',
    logger: pino({ enabled: false }),
  });
}

describe('journey-linking relabel Inngest functions', () => {
  it('advances from pg cursor to settled cursor and aggregates counts across chunks', async () => {
    const outcomes: RelabelChunkResult[] = [
      {
        journeys: 1_000,
        changed: 120,
        written: 118,
        relinked: 2,
        byLabel: zeroByLabel({ kind: 40, model: 80 }),
        nextCursor: { phase: 'settled', after: null },
      },
      {
        journeys: 500,
        changed: 50,
        written: 50,
        relinked: 0,
        byLabel: zeroByLabel({ kind: 10, model: 40 }),
        nextCursor: null,
      },
    ];
    const relabelChunk = vi.fn(() => {
      const next = outcomes.shift();
      if (next === undefined) throw new Error('unexpected relabel call');
      return Promise.resolve(next);
    });
    const service: JourneyRelabelService = {
      listWorkspacesWithJourneys: vi.fn(() => Promise.resolve([])),
      relabelChunk,
    };

    const fn = createJourneyLinkingRelabelFunction(createClient(), service);
    const engine = new InngestTestEngine({ function: fn });

    const { result, error } = await engine.execute({
      events: [
        {
          name: JOURNEY_LINKING_RELABEL,
          data: {
            schemaVersion: 1,
            orgId: SCOPE_1.orgId,
            workspaceId: SCOPE_1.workspaceId,
            pagesPerStep: 5,
            throttleMs: 250,
          },
        },
      ],
      steps: [{ id: 'throttle-0', handler: () => null }],
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({
      status: 'done',
      dryRun: false,
      journeys: 1_500,
      changed: 170,
      written: 168,
      relinked: 2,
      byLabel: zeroByLabel({ kind: 50, model: 120 }),
    });
    expect(relabelChunk).toHaveBeenNthCalledWith(1, SCOPE_1, {
      dryRun: false,
      cursor: { phase: 'pg', after: null },
      maxPages: 5,
    });
    expect(relabelChunk).toHaveBeenNthCalledWith(2, SCOPE_1, {
      dryRun: false,
      cursor: { phase: 'settled', after: null },
      maxPages: 5,
    });
  });

  it('chains a continuation event with the saved cursor when maxChunksPerRun is reached', async () => {
    const relabelChunk = vi.fn(() =>
      Promise.resolve({
        journeys: 200,
        changed: 10,
        written: 10,
        relinked: 0,
        byLabel: zeroByLabel({ model: 10 }),
        nextCursor: { phase: 'pg' as const, after: 'journey-200' },
      }),
    );
    const service: JourneyRelabelService = {
      listWorkspacesWithJourneys: vi.fn(() => Promise.resolve([])),
      relabelChunk,
    };
    const continued: string[] = [];

    const fn = createJourneyLinkingRelabelFunction(createClient(), service, {
      maxChunksPerRun: 1,
    });
    const engine = new InngestTestEngine({ function: fn });

    const { result, error } = await engine.execute({
      events: [
        {
          name: JOURNEY_LINKING_RELABEL,
          data: {
            schemaVersion: 1,
            orgId: SCOPE_1.orgId,
            workspaceId: SCOPE_1.workspaceId,
            dryRun: true,
            throttleMs: 0,
          },
        },
      ],
      steps: [
        {
          id: 'continue-relabel',
          handler: () => {
            continued.push('sent');
            return { ids: ['evt-2'] };
          },
        },
      ],
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({
      status: 'continued',
      dryRun: true,
      journeys: 200,
      changed: 10,
      written: 10,
      relinked: 0,
      byLabel: zeroByLabel({ model: 10 }),
    });
    expect(continued).toEqual(['sent']);
  });

  it('fans out one relabel event per workspace with journeys across pages', async () => {
    const listWorkspacesWithJourneys = vi
      .fn()
      .mockResolvedValueOnce([SCOPE_1])
      .mockResolvedValueOnce([SCOPE_2])
      .mockResolvedValueOnce([]);
    const service: JourneyRelabelService = {
      listWorkspacesWithJourneys,
      relabelChunk: vi.fn(),
    };

    const fn = createJourneyLinkingRelabelAllFunction(
      createClient(),
      service,
      1,
    );
    const engine = new InngestTestEngine({ function: fn });

    const { result, error } = await engine.execute({
      events: [
        {
          name: JOURNEY_LINKING_RELABEL_ALL,
          data: {
            schemaVersion: 1,
            dryRun: true,
            pagesPerStep: 3,
            throttleMs: 100,
          },
        },
      ],
      steps: [
        { id: 'queue-relabel-0', handler: () => ({ ids: ['e1'] }) },
        { id: 'queue-relabel-1', handler: () => ({ ids: ['e2'] }) },
      ],
    });

    expect(error).toBeUndefined();
    expect(result).toEqual({ workspacesQueued: 2 });
    expect(listWorkspacesWithJourneys).toHaveBeenNthCalledWith(1, {
      after: null,
      limit: 1,
    });
    expect(listWorkspacesWithJourneys).toHaveBeenNthCalledWith(2, {
      after: SCOPE_1,
      limit: 1,
    });
    expect(listWorkspacesWithJourneys).toHaveBeenNthCalledWith(3, {
      after: SCOPE_2,
      limit: 1,
    });
  });
});
