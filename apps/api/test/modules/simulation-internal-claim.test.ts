import { mintSimulationRunnerStamp } from '@agentrail/simulation-tokens';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { schemaPlugin } from '../../src/plugins/schema.js';
import type { SimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import { simulationInternalRoutes } from '../../src/modules/simulations/internal-routes.js';
import type { SimulationPreparationService } from '../../src/modules/simulations/preparation-service.js';
import type { SimulationProbeService } from '../../src/modules/simulations/probe-service.js';
import type { ConnectorInspectionRunnerService } from '../../src/modules/connector-inspections/index.js';

/**
 * One claim, one room, four kinds of work (runtime LLD 11, step 2; LLD 26):
 * preparations first, then install probes, then connector inspections for a
 * runner that runs them, then runs, each kind given only the room the ones
 * before it left. The services are stand-ins that hand out as much as they
 * are asked for and say how much that was.
 */

const SECRET = 'a-runner-secret-long-enough-for-an-hmac-0123';
const RUNNER = 'runner-a/boot-1';
const LEASE = '2026-11-05T10:01:00.000Z';

describe('the runner claim', () => {
  async function claimWith(payload: Record<string, unknown>) {
    const asked: string[] = [];
    const app = Fastify();
    await app.register(schemaPlugin);
    await app.register(simulationInternalRoutes, {
      runnerSecret: SECRET,
      personaDeadlineMs: 1000,
      preparation: {
        claim: ({ capacity }: { capacity: number }) => {
          asked.push(`preparations ${String(capacity)}`);
          return Promise.resolve([
            {
              preparationId: '0195a000-0000-7000-8000-0000000000a1',
              url: 'https://github.com/mailer/mailer-node',
              ref: 'main',
              leaseExpiresAt: LEASE,
            },
          ]);
        },
      } as unknown as SimulationPreparationService,
      probe: {
        claim: ({ capacity }: { capacity: number }) => {
          asked.push(`probes ${String(capacity)}`);
          return Promise.resolve([
            {
              probeId: '0195a000-0000-7000-8000-0000000000b1',
              image: `registry.test/argus/run-do-nothing@sha256:${'a'.repeat(64)}`,
              installCommand: 'npm i -g mailer-cli@2.27.1',
              cli: 'mailer',
              leaseExpiresAt: LEASE,
            },
          ]);
        },
      } as unknown as SimulationProbeService,
      inspection: {
        claim: ({ capacity }: { capacity: number }) => {
          asked.push(`inspections ${String(capacity)}`);
          return Promise.resolve([
            {
              inspectionId: '0195a000-0000-7000-8000-0000000000c1',
              serverUrl: 'https://mcp.example.com/mcp',
              credential: { kind: 'none' },
              clients: [],
              clientMetadataUrl: null,
              pages: [],
              leaseExpiresAt: LEASE,
            },
          ]);
        },
      } as unknown as ConnectorInspectionRunnerService,
      execution: {
        claim: ({ capacity }: { capacity: number }) => {
          asked.push(`runs ${String(capacity)}`);
          return Promise.resolve([]);
        },
      } as unknown as SimulationExecutionService,
    });

    const claimed = await app.inject({
      method: 'POST',
      url: '/internal/simulations/claim',
      headers: {
        'x-argus-runner-stamp': mintSimulationRunnerStamp({
          secret: SECRET,
          runnerId: RUNNER,
          issuedAt: new Date(),
        }),
      },
      payload,
    });
    await app.close();
    return { claimed, asked };
  }

  it('gives preparations the room first, then probes, then runs', async () => {
    const { claimed, asked } = await claimWith({
      runnerId: RUNNER,
      capacity: 3,
    });
    expect(claimed.statusCode).toBe(200);
    expect(asked).toEqual(['preparations 3', 'probes 2', 'runs 1']);
    // A runner that does not say it inspects is never handed one, and its
    // strict parse never sees the key.
    expect(claimed.json()).not.toHaveProperty('inspections');
  });

  it('hands inspections out after probes to a runner that runs them', async () => {
    const { claimed, asked } = await claimWith({
      runnerId: RUNNER,
      capacity: 4,
      canInspect: true,
    });
    expect(claimed.statusCode).toBe(200);
    expect(asked).toEqual([
      'preparations 4',
      'probes 3',
      'inspections 2',
      'runs 1',
    ]);
    expect(claimed.json<{ inspections: unknown[] }>().inspections).toHaveLength(
      1,
    );
  });
});
