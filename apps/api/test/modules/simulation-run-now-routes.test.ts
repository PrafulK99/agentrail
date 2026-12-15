import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import type { OrganizationAccessContext } from '../../src/access/access-context-service.js';
import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import { simulationRunNowRoutes } from '../../src/modules/simulations/run-now-routes.js';
import type {
  RunNowInput,
  RunNowOutcome,
} from '../../src/modules/simulations/run-now-service.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import { requestContextPlugin } from '../../src/plugins/request-context.js';

/**
 * Running a scenario now at its HTTP boundary: what the request's MCP setting
 * reaches the service as, and what a refusal is answered with. The launch
 * itself is proven over a real database in
 * `simulation-run-now.integration.test.ts`.
 */

// Labelled: Mailer's workspace, its "Send an email" scenario, and Claude
// Code's Sonnet.
const WORKSPACE = '01960000-0000-7000-8000-00000000b001';
const SCENARIO = '01960000-0000-7000-8000-00000000b002';
const AGENT_MODEL = '01960000-0000-7000-8000-00000000b003';
const URL = `/v1/workspaces/${WORKSPACE}/scenarios/${SCENARIO}/runs`;

const telemetry: Telemetry = {
  captureException: () => undefined,
  startCheckIn: () => 'check-in',
  checkIn: () => undefined,
  flush: () => Promise.resolve(true),
};

async function runNowApp(outcome: RunNowOutcome) {
  const asked: RunNowInput[] = [];
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry });
  app.decorateRequest('organizationContext', null);
  // Membership passes, as it does for any member of the workspace.
  app.decorate('requireOrganizationMember', (request) => {
    request.organizationContext = {
      orgId: 'org_route_test',
      role: 'member',
    } as OrganizationAccessContext;
    return Promise.resolve();
  });
  await app.register(simulationRunNowRoutes, {
    runNow: {
      launchBulk: () => Promise.reject(new Error('no bulk launch here')),
      preview: () => Promise.reject(new Error('no preview here')),
      launch: (_context, _workspaceId, input) => {
        asked.push(input);
        return Promise.resolve(outcome);
      },
    },
  });
  await app.ready();
  return { app, asked };
}

describe('running a scenario now over HTTP', () => {
  // Fails if someone drops the request's default, or makes it preinstalled:
  // every caller that names only the agent model would start a run unlike
  // the schedule's, and it would not count toward the period's samples.
  it('leaves the MCP server to be found when the request does not say', async () => {
    const { app, asked } = await runNowApp({
      kind: 'launched',
      value: { runs: [] },
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: URL,
        payload: { agentModelId: AGENT_MODEL },
      });
      expect(response.statusCode, response.body).toBe(201);
      const preinstalled = await app.inject({
        method: 'POST',
        url: URL,
        payload: { agentModelId: AGENT_MODEL, mcpSetting: 'preinstalled' },
      });
      expect(preinstalled.statusCode, preinstalled.body).toBe(201);
      expect(asked.map(({ mcpSetting }) => mcpSetting)).toEqual([
        'found',
        'preinstalled',
      ]);
    } finally {
      await app.close();
    }
  });

  // Fails if someone answers a server that cannot be preinstalled as a
  // failure of ours, or without saying what to do instead.
  it('answers a server that cannot be preinstalled with 409 and what to do', async () => {
    const { app } = await runNowApp({
      kind: 'mcp_not_preinstallable',
      problem: {
        kind: 'oauth',
        server: 'https://mcp.mailer.test/mcp',
        name: 'mailer',
      },
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: URL,
        payload: { agentModelId: AGENT_MODEL, mcpSetting: 'preinstalled' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        message:
          'The MCP server mailer signs in with OAuth, which cannot be preinstalled yet. Run it without preinstalling, and the agent has to find and add the server itself.',
      });
    } finally {
      await app.close();
    }
  });
});

describe('bulk run validation over HTTP', () => {
  // Fails if someone makes Idempotency-Key optional or accepts a mixed selection.
  it('requires an idempotency key and exactly one non-empty selector', async () => {
    const { app } = await runNowApp({ kind: 'launched', value: { runs: [] } });
    const url = `/v1/workspaces/${WORKSPACE}/simulations/runs/bulk`;
    try {
      const missingKey = await app.inject({
        method: 'POST',
        url,
        payload: { scenarioIds: [SCENARIO] },
      });
      expect(missingKey.statusCode, missingKey.body).toBe(400);
      expect(missingKey.body).toContain('idempotency-key');
      const headers = { 'idempotency-key': 'mailer-bulk-retry' };
      const mixed = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { workflowIds: [WORKSPACE], scenarioIds: [SCENARIO] },
      });
      expect(mixed.statusCode, mixed.body).toBe(400);
      expect(mixed.body).toContain('Provide either workflowIds or scenarioIds');
      const empty = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { scenarioIds: [] },
      });
      expect(empty.statusCode, empty.body).toBe(400);
    } finally {
      await app.close();
    }
  });
});
