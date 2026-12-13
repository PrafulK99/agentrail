import { createHash } from 'node:crypto';

import {
  recommendationLastPassSchema,
  recommendationObservationsSchema,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it, vi } from 'vitest';

import { RecommendationsModelAccountRefusedError } from '../../src/adapters/models/capability-truth.js';

import { auditWriter } from '../../src/audit/audit-writer.js';
import {
  createRecommendationReadService,
  createRecommendationsService,
} from '../../src/modules/recommendations/index.js';
import {
  createSnapshotReader,
  versionKey,
  writeBlobOnce,
} from '../../src/modules/brand-vaults/snapshot-reader.js';
import { createRecommendationTestService } from '../../src/modules/recommendations/test-service.js';
import type { RecordStorage } from '../../src/modules/simulation-judging/record-loading.js';
import { createSimulationTestsService } from '../../src/modules/simulation-tests/index.js';
import {
  chose,
  ids,
  insertEndedRun as insertChoiceRun,
  insertPair as insertChoicePair,
  insertMailer as insertChoiceVault,
  insertScenario,
} from '../support/analytics-builders.js';
import {
  mailerSnapshot,
  MAILER_FACT,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertEndedRun,
  insertPair,
  insertMailer,
  sentWithAFailure,
} from '../support/judged-runs.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';
import { createMemoryStore } from '../support/memory-archive-store.js';

// Labelled: Mailer's workspace, `wf_send_email` v1, two pairs, each with one
// judged run that got past a 422 at `POST api.mailer.test/emails` (step `s2`) this week.
const NOW = new Date('2026-11-16T10:00:00.000Z');
const day = (n: number) => new Date(Date.UTC(2026, 10, n, 10));

describe("recommendations' pass over stored runs", () => {
  // Fails if the pass's read, keying and write stop agreeing: a column
  // renamed in readPassRuns, a key that no longer matches the upsert's
  // conflict target, or a raised row written without its audit event.
  it('raises one recovered issue from judged runs and audits it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const codex = await insertPair(runtime.db, 'codex');
      const claudeCode = await insertPair(runtime.db, 'claude-code');
      await insertEndedRun(runtime, mailer, { pair: codex, at: day(14) });
      await insertEndedRun(runtime, mailer, { pair: claudeCode, at: day(15) });
      // The step `s2` was matched, so no record is read.
      const records: RecordStorage = {
        database: runtime.db,
        store: {
          get: () => Promise.reject(new Error('no record is read')),
        } as unknown as RecordStorage['store'],
        storageProfile: 'test',
      };
      const service = createRecommendationsService({
        database: runtime.db,
        snapshots: {
          currentVersionId: () => Promise.resolve(mailer.brandVaultVersionId),
          readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
        },
        records,
        now: () => NOW,
      });

      const first = await service.runPass(mailer.scope);
      const again = await service.runPass(mailer.scope);

      // No edit writer is wired (lld.md §17): nothing is written or refused.
      const unchanged = {
        upserted: 1,
        statusChanges: 0,
        editsWritten: 0,
        editsRefused: [],
        placesChanged: 0,
      };
      expect(first).toEqual(unchanged);
      expect(again).toEqual(unchanged);
      const rows = await runtime.db
        .selectFrom('recommendations')
        .select(['id', 'what_happened', 'place', 'status', 'last_pass'])
        .where('org_id', '=', mailer.scope.orgId)
        .where('workspace_id', '=', mailer.scope.workspaceId)
        .execute();
      expect(rows).toMatchObject([
        {
          what_happened: 'recovered',
          place: 'POST api.mailer.test/emails',
          status: 'open',
          last_pass: {
            step: { stepKey: 's2', stepTitle: 'Send the email' },
            productName: 'Mailer',
          },
        },
      ]);
      const audit = await runtime.db
        .selectFrom('audit_events')
        .select('action')
        .where('resource_id', '=', rows[0]?.id ?? '')
        .execute();
      expect(audit.map((row) => row.action)).toEqual([
        'recommendation.status_changed',
      ]);
    });
  });
});

// Fails if someone keeps the oldest row regardless of status, discards an
// older hitting pair or sighting date, or deletes a duplicate without auditing it.
// The muted case fails if an open canonical key takes priority over a mute.
const mergeCases = [
  {
    duplicatePlace: 'old.example.com/docs',
    duplicateStatus: 'fixed',
    survivorStatus: 'open',
  },
  {
    duplicatePlace: 'product:mailer',
    duplicateStatus: 'open',
    survivorStatus: 'muted',
  },
] as const;
it.each(mergeCases)('merges into the $survivorStatus row', async (testCase) => {
  const { duplicatePlace, duplicateStatus, survivorStatus } = testCase;
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertChoiceVault(db);
    const scenario = await insertScenario(db, mailer, 'not_named', false);
    const pair = await insertChoicePair(db, 'codex');
    const claudeCode = await insertChoicePair(db, 'claude-code');
    const choice = (at: Date, hittingPair = pair) =>
      insertChoiceRun(runtime, mailer, {
        scenario,
        pair: hittingPair,
        at,
        usage: null,
        judging: [chose('competitor', 'postmark')],
      });
    const previous = await choice(day(7), claudeCode);
    const current = await choice(day(14));
    const scope = ids(mailer.scope);
    const insertLegacy = (
      place: string,
      firstSeenAt: Date,
      lastSeenAt: Date,
      status: 'fixed' | 'open' | 'muted',
      runId: string,
      agentModelId: string,
    ) =>
      db
        .insertInto('recommendations')
        .values({
          ...scope,
          scenario_id: scenario.scenarioId,
          place,
          what_happened: 'picked_a_competitor',
          stage: 'find',
          surface: 'docs',
          first_seen_at: firstSeenAt,
          last_seen_at: lastSeenAt,
          status,
          muted_reason: status === 'muted' ? 'Known issue' : null,
          last_pass: JSON.stringify({
            pairs: [],
            daysSeen: 1,
            choices: [],
            choseProduct: [],
            step: null,
            reachedBy: [],
            productName: 'Mailer',
            topic: null,
            request: null,
            reply: null,
            quote: null,
          }),
          observations: JSON.stringify([{ runId, seq: 30, agentModelId }]),
          status_set_by: JSON.stringify(
            status === 'muted'
              ? { by: 'person' }
              : { by: 'pass', runIds: [runId] },
          ),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    const duplicate = await insertLegacy(
      duplicatePlace,
      day(6),
      day(15),
      duplicateStatus,
      previous,
      claudeCode.model.id,
    );
    const legacy = await insertLegacy(
      'new.example.com/docs',
      day(13),
      day(14),
      survivorStatus,
      current,
      pair.model.id,
    );
    const test = await db
      .insertInto('simulation_tests')
      .values({
        ...scope,
        recommendation_id: duplicate.id,
        plan: JSON.stringify({
          asks: [scenario.id],
          pairs: [pair.model.id],
          problemPairs: [pair.model.id],
          runsPerSide: 2,
        }),
        result: JSON.stringify({
          overall: null,
          worsePairs: [],
          pairs: [],
          note: '',
          pending: 0,
        }),
        ended_at: day(15),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const snapshots = {
      currentVersionId: () => Promise.resolve(mailer.brandVaultVersionId),
      readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
    };
    const records: RecordStorage = {
      database: db,
      store: undefined as never,
      storageProfile: 'test',
    };
    const service = createRecommendationsService({
      database: db,
      now: () => NOW,
      snapshots,
      records,
    });
    expect(await service.runPass(mailer.scope)).toMatchObject({
      upserted: 1,
      statusChanges: 0,
    });
    const rows = await db
      .selectFrom('recommendations')
      .select([
        'id',
        'place',
        'status',
        'last_pass',
        'first_seen_at',
        'last_seen_at',
        'observations',
      ])
      .where('org_id', '=', scope.org_id)
      .where('workspace_id', '=', scope.workspace_id)
      .execute();
    expect(
      rows.map(({ id, place, status }) => ({ id, place, status })),
    ).toEqual([
      { id: legacy.id, place: 'product:mailer', status: survivorStatus },
    ]);
    expect({
      firstSeenAt: rows[0]?.first_seen_at,
      lastSeenAt: rows[0]?.last_seen_at,
      observations: recommendationObservationsSchema.parse(
        rows[0]?.observations,
      ),
    }).toEqual({
      firstSeenAt: day(6),
      lastSeenAt: day(15),
      observations: [
        { runId: current, seq: 30, agentModelId: pair.model.id },
        { runId: previous, seq: 30, agentModelId: claudeCode.model.id },
      ],
    });
    expect(
      await db
        .selectFrom('audit_events')
        .select(['action', 'metadata'])
        .where('org_id', '=', scope.org_id)
        .where('resource_id', '=', duplicate.id)
        .execute(),
    ).toEqual([
      {
        action: 'recommendation.merged',
        metadata: {
          workspaceId: scope.workspace_id,
          mergedIntoId: legacy.id,
          previousStatus: duplicateStatus,
        },
      },
    ]);
    expect(
      recommendationLastPassSchema.parse(rows[0]?.last_pass).displayPlace,
    ).toMatch(/mailer\.test/);

    expect(
      await db
        .selectFrom('simulation_tests')
        .select('recommendation_id')
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', test.id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ recommendation_id: legacy.id });

    const rechecks = createRecommendationTestService({
      database: db,
      snapshots,
      records,
      tests: createSimulationTestsService({
        database: db,
        snapshots,
        audit: auditWriter,
        timeBudgetSeconds: 1800,
      }),
    });
    expect(
      await rechecks.recheckEnded({
        ...mailer.scope,
        schemaVersion: 1,
        testId: test.id,
        recommendationId: duplicate.id,
        twoSided: false,
        prCheckId: null,
      }),
    ).toBe('no_pair_completed');

    await db
      .updateTable('scenarios')
      .set({ deleted_at: NOW, deleted_by: mailer.graph.user.id })
      .where('id', '=', scenario.scenarioId)
      .execute();
    expect(await service.runPass(mailer.scope)).toMatchObject({
      upserted: 0,
      statusChanges: 0,
    });
  });
});

// Fails if someone restricts matching to Use, skips quiet rows, or uses
// the unconverted key while scoring Recheck runs.
it.each([
  {
    stage: 'use',
    surface: 'api',
    path: '/emails',
    quiet: false,
    recheck: false,
  },
  {
    stage: 'sign_up',
    surface: 'sign_up',
    path: '/signup',
    quiet: false,
    recheck: false,
  },
  {
    stage: 'use',
    surface: 'api',
    path: '/emails',
    quiet: 'step',
    recheck: false,
  },
  // Fails if a missing record is treated as a read record with no requests.
  {
    stage: 'use',
    surface: 'api',
    path: '/emails',
    quiet: 'missing_record',
    recheck: false,
  },
  {
    stage: 'use',
    surface: 'api',
    path: '/emails',
    quiet: 'record',
    recheck: false,
  },
  {
    stage: 'use',
    surface: 'api',
    path: '/emails',
    quiet: false,
    recheck: true,
  },
] as const)(
  'matches a legacy $stage request (quiet=$quiet, Recheck=$recheck)',
  async ({ stage, surface, path, quiet, recheck }) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const mailer = await insertMailer(db);
      const pair = await insertPair(db, 'codex');
      const place = `POST api.mailer.test${path}`;
      const hasReachedStep = quiet === 'step' || quiet === 'missing_record';
      const failure = sentWithAFailure(mailer);
      const judging = [
        {
          ...failure,
          dataPoints: failure.dataPoints.flatMap((point) =>
            point.kind !== 'failure_kind'
              ? [point]
              : hasReachedStep
                ? []
                : [{ ...point, subjectPlace: place, subjectSurface: surface }],
          ),
        },
      ];
      const at = quiet === 'record' ? day(7) : day(14);
      const hit = await insertEndedRun(runtime, mailer, { pair, at, judging });
      const scope = ids(mailer.scope);
      const workflow = await db
        .selectFrom('workflow_versions')
        .select('workflow_id')
        .where('id', '=', mailer.workflowVersionId)
        .executeTakeFirstOrThrow();
      const store = createMemoryStore();
      if (quiet === 'record' || quiet === 'step') {
        const { current_execution_id: executionId } = await db
          .selectFrom('simulation_runs')
          .select('current_execution_id')
          .where('id', '=', hit)
          .executeTakeFirstOrThrow();
        if (executionId === null) throw new Error('expected an ended run');
        const network = JSON.stringify({
          seq: 41,
          t: at.toISOString(),
          phase: 'agent',
          event: {
            type: 'exchange',
            startedAt: at.toISOString(),
            request: { method: 'POST', url: 'https://api.mailer.test/emails' },
            response: { status: 422 },
          },
        });
        const artifacts = (
          [
            ['stream', 'stream.jsonl', ''],
            ['network', 'network.jsonl', quiet === 'record' ? network : ''],
          ] as const
        ).map(([kind, name, text]) => {
          const key = `records/${hit}/exec/${name}`;
          const body = Buffer.from(text);
          store.objects.set(key, body);
          return {
            ...scope,
            run_id: hit,
            execution_id: executionId,
            kind,
            storage_key: key,
            byte_count: BigInt(body.length),
            sha256: createHash('sha256').update(body).digest('hex'),
          };
        });
        await db.insertInto('simulation_artifacts').values(artifacts).execute();
      }
      const legacy = await db
        .insertInto('recommendations')
        .values({
          ...scope,
          place: `POST ${path}`,
          what_happened: 'recovered',
          stage,
          surface,
          first_seen_at: quiet === 'record' ? day(7) : day(12),
          last_seen_at: at,
          last_pass: JSON.stringify({
            pairs: [],
            daysSeen: 1,
            choices: [],
            choseProduct: [],
            step: null,
            reachedBy: hasReachedStep
              ? [
                  {
                    workflowId: workflow.workflow_id,
                    workflowVersionId: mailer.workflowVersionId,
                    stepKey: 's2',
                  },
                ]
              : [],
            productName: 'Mailer',
            topic: null,
            request: null,
            reply: null,
            quote: null,
          }),
          observations: JSON.stringify([
            { runId: hit, seq: 41, agentModelId: pair.model.id },
          ]),
          status_set_by: JSON.stringify({ by: 'pass', runIds: [hit] }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const snapshots = {
        currentVersionId: () => Promise.resolve(mailer.brandVaultVersionId),
        readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
      };
      const records = {
        database: db,
        store,
        storageProfile: store.profileId,
      };
      if (recheck) {
        const checked = await insertEndedRun(runtime, mailer, {
          pair,
          at: day(15),
          judging,
        });
        const test = await db
          .insertInto('simulation_tests')
          .values({
            ...scope,
            recommendation_id: legacy.id,
            plan: JSON.stringify({
              asks: [mailer.scenarioVersionId],
              pairs: [pair.model.id],
              problemPairs: [pair.model.id],
              runsPerSide: 1,
            }),
            result: JSON.stringify({
              overall: null,
              worsePairs: [],
              pairs: [],
              note: '',
              pending: 0,
            }),
            ended_at: day(15),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .updateTable('simulation_runs')
          .set({ test_id: test.id, test_side: 'a' })
          .where('id', '=', checked)
          .execute();
        const rechecks = createRecommendationTestService({
          database: db,
          snapshots,
          records,
          tests: createSimulationTestsService({
            database: db,
            snapshots,
            audit: auditWriter,
            timeBudgetSeconds: 1800,
          }),
        });
        expect(
          await rechecks.recheckEnded({
            ...mailer.scope,
            schemaVersion: 1,
            testId: test.id,
            recommendationId: legacy.id,
            twoSided: false,
            prCheckId: null,
          }),
        ).toBe('still_hit');
        return;
      }
      const service = createRecommendationsService({
        database: db,
        now: () => NOW,
        snapshots,
        records,
      });
      await service.runPass(mailer.scope);
      await service.runPass(mailer.scope);
      expect(
        await db
          .selectFrom('recommendations')
          .select(['id', 'place', 'first_seen_at'])
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .execute(),
      ).toEqual([
        {
          id: legacy.id,
          place: quiet === 'missing_record' ? `POST ${path}` : place,
          first_seen_at: quiet === 'record' ? day(7) : day(12),
        },
      ]);
    });
  },
);

describe('workflow-less capability proof', () => {
  async function seedTruthPass(runtime: DatabaseRuntime, source: string) {
    const db = runtime.db;
    const mailer = await insertChoiceVault(db);
    const scope = ids(mailer.scope);
    const scenario = await insertScenario(db, mailer, 'head_to_head', false);
    const pair = await insertChoicePair(db, 'codex');
    const chooseCompetitor = (
      at: Date,
      override?: { readonly scenarioVersionId?: string },
    ) =>
      insertChoiceRun(runtime, mailer, {
        scenario:
          override?.scenarioVersionId === undefined
            ? scenario
            : { ...scenario, id: override.scenarioVersionId },
        pair,
        at,
        usage: null,
        judging: [chose('competitor', 'postmark')],
      });
    const entity = await db
      .insertInto('brand_entities')
      .values({ ...scope, kind: 'capability', key: 'send-email' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('brand_facts')
      .values({
        ...scope,
        id: MAILER_FACT.sendJob,
        entity_id: entity.id,
        attribute: 'job',
        status: 'live',
        status_changed_at: NOW,
        value: JSON.stringify({ text: 'Send transactional email' }),
      })
      .execute();
    await db
      .insertInto('brand_fact_evidence')
      .values({
        ...scope,
        fact_id: MAILER_FACT.sendJob,
        origin: 'page',
        private_url: source,
        private_sha256: 'a'.repeat(64),
        private_fetched_at: NOW,
      })
      .execute();
    const store = createMemoryStore();
    const publish = async (versionId: string, hasCapabilities = true) => {
      const vault = mailerSnapshot(undefined, undefined, versionId);
      const snapshot = {
        ...vault,
        workspaceId: mailer.scope.workspaceId,
        products: hasCapabilities
          ? vault.products
          : vault.products.map((product) => ({ ...product, capabilities: [] })),
      };
      await writeBlobOnce(store, {
        key: versionKey(snapshot.workspaceId, versionId),
        body: Buffer.from(JSON.stringify(snapshot)),
        mediaType: 'application/json',
      });
    };
    const match = vi.fn().mockResolvedValue({ capabilityKey: 'send-email' });
    const classify = vi.fn().mockResolvedValue({
      isProductProblem: true,
      cause: null,
      summary: null,
    });
    const runPass = (now = NOW, withCauseModel = false) =>
      createRecommendationsService({
        database: db,
        snapshots: createSnapshotReader({ database: db, store }),
        records: { database: db, store, storageProfile: store.profileId },
        capabilityTruthModel: { match },
        ...(withCauseModel ? { causeModel: { classify } } : {}),
        now: () => now,
      }).runPass(mailer.scope);
    const readRow = async () =>
      db
        .selectFrom('recommendations')
        .select(['truth', 'cause'])
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .executeTakeFirstOrThrow();
    const readTruth = async () => (await readRow()).truth;
    const visible = () =>
      createRecommendationReadService({
        database: db,
        now: () => NOW,
      }).list(memberContextFor(mailer.graph), mailer.scope.workspaceId, {
        limit: 10,
      });
    return {
      mailer,
      scope,
      scenario,
      publish,
      match,
      classify,
      chooseCompetitor,
      runPass,
      readRow,
      readTruth,
      visible,
    };
  }

  // Fails if the pass trusts a key without a live capability and a company source.
  it.each([
    {
      answer: 'send-email',
      source: 'https://api.mailer.test/emails',
      verdict: 'proven',
    },
    {
      answer: 'none',
      source: 'https://api.mailer.test/emails',
      verdict: 'not_proven',
    },
    {
      answer: 'invented',
      source: 'https://api.mailer.test/emails',
      verdict: 'not_proven',
    },
    {
      answer: 'send-email',
      source: 'https://other.example.com/emails',
      verdict: 'not_proven',
    },
  ])(
    'stores $verdict for $answer sourced at $source',
    async ({ answer, source, verdict }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const fixture = await seedTruthPass(runtime, source);
        const { brandVaultVersionId } = fixture.mailer;
        await fixture.publish(brandVaultVersionId);
        fixture.match.mockResolvedValue({ capabilityKey: answer });
        await fixture.chooseCompetitor(day(14));
        await fixture.chooseCompetitor(day(15));
        await fixture.runPass();
        expect(await fixture.readTruth()).toEqual({
          route: 'capability',
          verdict,
          capabilityKey: answer,
          factIds: verdict === 'proven' ? [MAILER_FACT.sendJob] : [],
          vaultVersionId: brandVaultVersionId,
          scenarioVersionId: fixture.scenario.id,
        });
        expect((await fixture.visible()).items).toHaveLength(
          verdict === 'proven' ? 1 : 0,
        );
      });
    },
  );

  // Fails if the pass asks before two hits, drops the cache, reuses it across
  // vault or scenario versions, or applies proof to a quiet row's former product.
  it('reuses proof, refreshes it on version changes, and clears it after a product edit', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const {
        mailer,
        scope,
        scenario,
        publish,
        match,
        chooseCompetitor,
        runPass,
        readTruth,
        visible,
      } = await seedTruthPass(runtime, 'https://api.mailer.test/emails');
      await publish(mailer.brandVaultVersionId);
      await chooseCompetitor(day(14));
      await runPass();
      expect(match).not.toHaveBeenCalled();

      await chooseCompetitor(day(15));
      await runPass();
      const proof = await readTruth();
      expect(proof).toMatchObject({
        verdict: 'proven',
        scenarioVersionId: scenario.id,
        vaultVersionId: mailer.brandVaultVersionId,
      });
      expect(match).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          askText: 'Send an invoice email from our Node backend.',
          productName: 'Mailer',
          capabilities: [
            expect.objectContaining({
              key: 'send-email',
              job: 'Send transactional email',
            }),
          ],
        }),
      );
      await runPass();
      expect(match).toHaveBeenCalledTimes(1);

      const replacement = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      await publish(replacement.id);
      // The hitting runs have aged out, so the pass uses the current ask.
      const quiet = () => runPass(day(24));
      const refusal = new RecommendationsModelAccountRefusedError(
        'Fixture account refused',
      );
      match.mockRejectedValueOnce(refusal);
      await expect(quiet()).rejects.toBe(refusal);
      expect(await readTruth()).toEqual(proof);
      expect(match).toHaveBeenCalledTimes(2);

      match.mockResolvedValueOnce(null);
      await quiet();
      expect(await readTruth()).toBeNull();
      expect(match).toHaveBeenCalledTimes(3);
      await quiet();
      expect(await readTruth()).toMatchObject({
        verdict: 'proven',
        vaultVersionId: replacement.id,
        scenarioVersionId: scenario.id,
      });
      expect(match).toHaveBeenCalledTimes(4);

      // Editing the ask without running the new version must NOT prove historical
      // v1 evidence against v2's ask; the quiet pass stays tied to v1.
      const edited = await db
        .insertInto('scenario_versions')
        .values({
          ...scope,
          scenario_id: scenario.scenarioId,
          version: 2,
          ask_text: 'Send a receipt email from our Node backend.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await quiet();
      expect(await readTruth()).toMatchObject({
        verdict: 'proven',
        vaultVersionId: replacement.id,
        scenarioVersionId: scenario.id,
      });
      expect(match).toHaveBeenCalledTimes(4);

      // Once v2 itself produces hits, the pass evaluates v2.
      await chooseCompetitor(day(23), { scenarioVersionId: edited.id });
      await quiet();
      expect(await readTruth()).toMatchObject({
        verdict: 'proven',
        vaultVersionId: replacement.id,
        scenarioVersionId: edited.id,
      });
      expect(match).toHaveBeenCalledTimes(5);
      expect(match).toHaveBeenLastCalledWith(
        expect.objectContaining({
          askText: 'Send a receipt email from our Node backend.',
        }),
      );

      await db
        .updateTable('scenarios')
        .set({ product_key: 'other-product' })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', scenario.scenarioId)
        .execute();
      await runPass(day(32));
      expect(await readTruth()).toBeNull();
      expect((await visible()).items).toHaveLength(0);
      expect(match).toHaveBeenCalledTimes(5);
    });
  });

  // Fails if detaching a workflow lets a workflow-backed proof bypass the model.
  it('re-evaluates with the model after a workflow is detached from the scenario', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const {
        mailer,
        scope,
        scenario,
        publish,
        match,
        chooseCompetitor,
        runPass,
        readTruth,
      } = await seedTruthPass(runtime, 'https://api.mailer.test/emails');
      await publish(mailer.brandVaultVersionId);
      const workflow = await db
        .insertInto('workflows')
        .values({
          ...scope,
          title: 'Send email',
          product_key: 'mailer',
          capability_key: 'send-email',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const wfVersion = await db
        .insertInto('workflow_versions')
        .values({
          ...scope,
          workflow_id: workflow.id,
          version: 1,
          status: 'gating',
          brand_vault_version_id: mailer.brandVaultVersionId,
          product_start: 'test_account',
          content: JSON.stringify({
            schemaVersion: 1,
            steps: [
              {
                key: 'send',
                title: 'Send email',
                cites: [MAILER_FACT.sendJob],
                alternatives: [
                  {
                    key: 'send-api',
                    surface: 'api',
                    match: {
                      kind: 'request',
                      method: 'POST',
                      host: 'api.mailer.test',
                      path: '/emails',
                    },
                  },
                ],
              },
            ],
            results: [
              {
                key: 'sent',
                title: 'An email was accepted',
                confirms: 'send',
                signals: [
                  {
                    kind: 'request',
                    key: 'sent-api',
                    method: 'POST',
                    host: 'api.mailer.test',
                    path: '/emails',
                    status: '2xx',
                  },
                ],
              },
            ],
            claimKeys: [],
            seed: [],
          }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .updateTable('scenarios')
        .set({ workflow_id: workflow.id })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', scenario.scenarioId)
        .execute();

      await chooseCompetitor(day(14));
      await chooseCompetitor(day(15));
      await db
        .updateTable('simulation_runs')
        .set({ workflow_version_id: wfVersion.id })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .execute();
      await runPass();
      expect(match).not.toHaveBeenCalled();
      expect(await readTruth()).toEqual({
        route: 'capability',
        verdict: 'proven',
        capabilityKey: 'send-email',
        factIds: [MAILER_FACT.sendJob],
        scenarioVersionId: scenario.id,
        vaultVersionId: mailer.brandVaultVersionId,
      });

      // Detach workflow without changing scenarioVersionId or vaultVersionId,
      // and add a fresh workflow-less hit so the active-hit path is covered too.
      await db
        .updateTable('scenarios')
        .set({ workflow_id: null })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', scenario.scenarioId)
        .execute();
      await chooseCompetitor(day(16));
      match.mockResolvedValueOnce({ capabilityKey: 'none' });
      await runPass(day(17));
      expect(match).toHaveBeenCalledTimes(1);
      expect(await readTruth()).toEqual({
        route: 'capability',
        verdict: 'not_proven',
        capabilityKey: 'none',
        factIds: [],
        scenarioVersionId: scenario.id,
        vaultVersionId: mailer.brandVaultVersionId,
      });
    });
  });

  // Fails if an empty capability list goes to the model or leaves proof unset.
  it('stores not proven without a model call when the product has no live capabilities', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const {
        mailer,
        scenario,
        publish,
        match,
        chooseCompetitor,
        runPass,
        readTruth,
      } = await seedTruthPass(runtime, 'https://api.mailer.test/emails');
      await publish(mailer.brandVaultVersionId, false);
      await chooseCompetitor(day(14));
      await chooseCompetitor(day(15));
      await runPass();
      expect(match).not.toHaveBeenCalled();
      expect(await readTruth()).toEqual({
        route: 'capability',
        verdict: 'not_proven',
        capabilityKey: 'none',
        factIds: [],
        vaultVersionId: mailer.brandVaultVersionId,
        scenarioVersionId: scenario.id,
      });
    });
  });

  // Fails if causeModel runs on unproven rows, fails to persist a classified cause,
  // re-asks once set, or writes after an account refusal.
  it('classifies cause once after proof and stops on account refusal', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const {
        mailer,
        scope,
        publish,
        match,
        classify,
        chooseCompetitor,
        runPass,
        readRow,
      } = await seedTruthPass(runtime, 'https://api.mailer.test/emails');
      await publish(mailer.brandVaultVersionId);
      await chooseCompetitor(day(14));
      await chooseCompetitor(day(15));
      await db
        .updateTable('simulation_data_points')
        .set({
          evidence_text:
            'Could not verify current Mailer features on its website.',
        })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('kind', '=', 'final_choice')
        .execute();

      // Unproven row must NOT call causeModel.
      match.mockResolvedValueOnce({ capabilityKey: 'none' });
      await runPass(NOW, true);
      expect(classify).not.toHaveBeenCalled();
      const beforeRefusal = await readRow();
      expect(beforeRefusal.cause).toBeNull();
      expect(beforeRefusal.truth).toMatchObject({ verdict: 'not_proven' });

      // Account refusal from causeModel must stop before writing the newly proven truth.
      const replacement = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      await publish(replacement.id);
      match.mockResolvedValueOnce({ capabilityKey: 'send-email' });
      const refusal = new RecommendationsModelAccountRefusedError(
        'Fixture cause account refused',
      );
      classify.mockRejectedValueOnce(refusal);
      await expect(runPass(NOW, true)).rejects.toBe(refusal);
      expect(await readRow()).toEqual(beforeRefusal);

      // Abstention leaves cause null and does NOT re-ask on unchanged runs.
      match.mockResolvedValueOnce({ capabilityKey: 'send-email' });
      classify.mockResolvedValueOnce({
        isProductProblem: true,
        cause: null,
        summary: null,
      });
      await runPass(NOW, true);
      expect(await readRow()).toMatchObject({
        cause: null,
        truth: { verdict: 'proven' },
      });
      expect(classify).toHaveBeenCalledTimes(2);
      await runPass(NOW, true);
      expect(classify).toHaveBeenCalledTimes(2);

      // A new ask version with no quote must NOT borrow v1's stored quote.
      const v2 = await db
        .insertInto('scenario_versions')
        .values({
          ...scope,
          scenario_id: (
            await db
              .selectFrom('scenarios')
              .select('id')
              .where('org_id', '=', scope.org_id)
              .where('workspace_id', '=', scope.workspace_id)
              .executeTakeFirstOrThrow()
          ).id,
          version: 2,
          ask_text: 'Send a receipt email from our Node backend.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const v2NoQuoteRunId = await chooseCompetitor(day(16), {
        scenarioVersionId: v2.id,
      });
      await db
        .updateTable('simulation_data_points')
        .set({ evidence_text: '' })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('run_id', '=', v2NoQuoteRunId)
        .where('kind', '=', 'final_choice')
        .execute();
      match.mockResolvedValueOnce({ capabilityKey: 'send-email' });
      await runPass(NOW, true);
      expect(classify).toHaveBeenCalledTimes(2);

      // A new hitting run with concrete quote classifies once and is never re-asked.
      const v2QuotedRunId = await chooseCompetitor(day(17), {
        scenarioVersionId: v2.id,
      });
      await db
        .updateTable('simulation_data_points')
        .set({
          evidence_text: 'Could not verify receipt email features on Mailer.',
        })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('run_id', '=', v2QuotedRunId)
        .where('kind', '=', 'final_choice')
        .execute();
      classify.mockResolvedValueOnce({
        isProductProblem: true,
        cause: 'wrong_or_stale_content',
        summary: null,
      });
      await runPass(NOW, true);
      expect(await readRow()).toMatchObject({
        cause: 'wrong_or_stale_content',
        truth: { verdict: 'proven', scenarioVersionId: v2.id },
      });
      expect(classify).toHaveBeenCalledTimes(3);

      await runPass(NOW, true);
      expect(classify).toHaveBeenCalledTimes(3);
    });
  });
});
