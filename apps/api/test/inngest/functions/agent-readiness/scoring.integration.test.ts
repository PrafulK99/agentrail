import { randomUUID } from 'node:crypto';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../../../src/app.js';
import { createReadinessScoringFunctions } from '../../../../src/inngest/functions/agent-readiness/scoring.js';
import { createReadinessExecutionService } from '../../../../src/modules/agent-readiness/execution-service.js';
import { createBlobStore } from '@agentrail/blob-storage/construction';

import { evidenceStoreConfiguration } from '../../../../src/modules/agent-readiness/evidence-store.js';
import { createReadinessScoringService } from '../../../../src/modules/agent-readiness/scoring-service.js';
import { createReadinessCheckAnswersService } from '../../../../src/modules/agent-readiness/check-answers-service.js';
import { createReadinessSiteFactsService } from '../../../../src/modules/agent-readiness/site-facts-service.js';
import { createReadinessSummaryService } from '../../../../src/modules/agent-readiness/summary-service.js';
import { createReadinessCompanyCategoryService } from '../../../../src/modules/agent-readiness/company-category-service.js';
import { createReadinessLookupsService } from '../../../../src/modules/agent-readiness/lookups-service.js';
import { SCAN_REPORTED } from '../../../../src/modules/agent-readiness/scoring-events.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import type { ApiConfig } from '../../../../src/plugins/config.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';
import { withInngestDevServer } from '../../../support/inngest-dev-server.js';
import {
  readinessConfig,
  sameForBoth,
  SCORING_THREAD,
  storeEvidence,
  syntheticEvidence,
  unaskedSources,
} from '../../../support/readiness.js';

/**
 * Scoring through a real Inngest Dev Server, because what is under test is
 * Inngest's own behaviour: a run that fails for good starts the function's
 * `onFailure` handler as a run of its own. The in-memory test engine does not
 * run failure handlers.
 */

const NOW = new Date('2026-10-05T12:00:00.000Z');

const testConfig: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  corsAllowedOrigins: ['http://localhost:3000'],
  inngest: { isDev: false },
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

/**
 * A workspace scan reported with `files` as its evidence, scored through a
 * real Dev Server by an API serving the scoring job and its engine, whose
 * thread is `threadUrl`; resolves once the scan has ended failed in our own
 * sentence.
 */
async function endsFailed(
  files: (scanId: string, websiteUrl: string) => Record<string, string>,
  threadUrl: URL,
) {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const readiness = await readinessConfig();
    const graph = await insertActiveOrganizationGraph(runtime.db);
    const scan = await runtime.db
      .insertInto('agent_readiness_scans')
      .values({
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
        state: 'waiting',
        trigger: 'scheduled',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const execution = createReadinessExecutionService({
      capturePath: 'worker',
      capturePublisher: { publish: () => Promise.resolve() },
      database: runtime.db,
      publisher: { publish: () => Promise.resolve() },
      endedPublisher: { publish: () => Promise.resolve() },
      now: () => NOW,
    });
    const [assignment] = await execution.claim({
      workerId: 'worker-a',
      capacity: 1,
      claimKey: randomUUID(),
    });
    if (!assignment) throw new Error('nothing was claimed');
    await execution.report({
      workerId: 'worker-a',
      scanId: scan.id,
      ending: 'finished',
      endingCause: 'the collector covered its scope',
      endedAt: NOW.toISOString(),
      ran: {
        collectorImage: 'collector@sha256:0',
        collectionVersion: null,
        chromeVersion: null,
      },
      evidence: await storeEvidence(
        readiness,
        assignment.evidencePrefix,
        files(scan.id, graph.workspace.website_url),
      ),
    });

    await withInngestDevServer(
      async (hostPort) => {
        const client = new Inngest({
          id: 'argus-api',
          isDev: true,
          baseUrl: `http://127.0.0.1:${String(hostPort)}`,
        });
        const scoring = createReadinessScoringService({
          database: runtime.db,
          endedPublisher: { publish: () => Promise.resolve() },
          readiness,
          threadUrl,
          now: () => NOW,
        });
        const app = await buildApp({
          config: testConfig,
          database: { ...runtime, close: () => Promise.resolve() },
          logger: pino({ enabled: false }),
          telemetry: createNoopTelemetry(),
          inngestClient: client,
          inngestFunctions: [
            ...createReadinessScoringFunctions(
              client,
              {
                scoring,
                siteFacts: createReadinessSiteFactsService({
                  store: createBlobStore(evidenceStoreConfiguration(readiness)),
                  models: readiness.siteFacts.models,
                  decider: undefined,
                }),
                checkAnswers: createReadinessCheckAnswersService({
                  store: createBlobStore(evidenceStoreConfiguration(readiness)),
                  models: readiness.checkQuestions.models,
                  decider: undefined,
                }),
                lookups: sameForBoth(
                  createReadinessLookupsService({
                    productTerm: {
                      model: 'anthropic:claude-haiku-5-5',
                      writer: { notSet: 'ANTHROPIC_API_KEY' },
                    },
                    store: createBlobStore(
                      evidenceStoreConfiguration(readiness),
                    ),
                    sources: unaskedSources(),
                  }),
                ),
                summary: sameForBoth(
                  createReadinessSummaryService({
                    model: readiness.models.routes.summary.workspace,
                    writer: { notSet: 'AZURE_OPENAI_BASE_URL' },
                  }),
                ),
                companyCategory: createReadinessCompanyCategoryService({
                  database: runtime.db,
                  model: readiness.models.routes.companyCategory,
                  writer: { notSet: 'AZURE_OPENAI_BASE_URL' },
                }),
              },
              createNoopTelemetry(),
            ),
          ],
        });
        await app.listen({ host: '127.0.0.1', port: 0 });
        const address = app.server.address();
        if (!address || typeof address === 'string')
          throw new Error('Expected the API to bind a TCP port');
        return { appPort: address.port, close: () => app.close() };
      },
      async (_attempt, devServer) => {
        const sent = await fetch(`${devServer.url}/e/test-key`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: SCAN_REPORTED,
            data: {
              schemaVersion: 1,
              owner: 'workspace',
              orgId: graph.organization.id,
              workspaceId: graph.workspace.id,
              scanId: scan.id,
            },
          }),
        });
        expect(sent.ok).toBe(true);

        await expect
          .poll(
            async () =>
              runtime.db
                .selectFrom('agent_readiness_scans')
                .select(['state', 'ending', 'ending_cause', 'score'])
                .where('id', '=', scan.id)
                .executeTakeFirstOrThrow(),
            { timeout: 60_000, interval: 500 },
          )
          .toEqual({
            state: 'ended',
            ending: 'failed',
            ending_cause:
              'The scan could not be scored because of a problem on our side. Try scanning again.',
            score: null,
          });
      },
    );
  });
}

describe('readiness scoring through Inngest', () => {
  it('ends a scan whose run failed for good, in our own sentence, from the failure handler', async () => {
    // The worker reported coverage.json, and storage does not have it: a
    // failure that cannot change on a second try.
    await endsFailed((scanId, websiteUrl) => {
      const files = syntheticEvidence({ scanId, websiteUrl });
      delete files['coverage.json'];
      return files;
    }, SCORING_THREAD);
  }, 180_000);

  // Fails if someone catches the engine's failure in the scoring job, or
  // scores outside the engine's job again without its failure ending the
  // scan: the scan would stay scoring until the hourly job sends it again.
  it("ends a scan whose engine's job failed for good, from the scoring job's failure handler", async () => {
    await endsFailed(
      (scanId, websiteUrl) => syntheticEvidence({ scanId, websiteUrl }),
      new URL('../../../support/failing-scoring-thread.ts', import.meta.url),
    );
  }, 180_000);
});
