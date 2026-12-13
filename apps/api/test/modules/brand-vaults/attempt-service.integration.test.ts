import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BlobNotFoundError, type BlobStore } from '@agentrail/blob-storage';
import { describe, expect, it } from 'vitest';

import { ATTEMPT_CAUSES } from '../../../src/modules/brand-vaults/attempts/attempt-service.js';
import { workspaceBuilder } from '../../support/auth-tenancy-builders.js';
import {
  BUDGET_MS,
  envelope,
  harness,
  jobReport,
  MARGIN_SECONDS,
  minutes,
  T0,
  withHarness,
} from '../../support/brand-attempts.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * An attempt's row from `open` to its ending. The `held` rule, the overdue
 * pass, the one-ending race and the workspace filter are PostgreSQL's to
 * decide, so this runs on a real database and a folder store. The sandbox
 * is a recording fake; the record's stream is a stored Claude Code run's.
 */

describe('brand attempts: open', () => {
  it.each([
    {
      case: 'the same job on the same surface is held',
      holder: { kind: 'job', capabilityKey: 'send-email', surface: 'api' },
      next: { kind: 'job', capabilityKey: 'send-email', surface: 'api' },
      held: true,
    },
    {
      case: 'another job on the API runs beside it',
      holder: { kind: 'job', capabilityKey: 'send-email', surface: 'api' },
      next: { kind: 'job', capabilityKey: 'add-domain', surface: 'api' },
      held: false,
    },
    {
      case: 'a web-app job waits for a keys attempt (the signed-in browser)',
      holder: { kind: 'keys', capabilityKey: null, surface: 'api' },
      next: { kind: 'job', capabilityKey: 'add-domain', surface: 'web_app' },
      held: true,
    },
    {
      case: 'an API job with a key runs beside a keys attempt',
      holder: { kind: 'keys', capabilityKey: null, surface: 'api' },
      next: { kind: 'job', capabilityKey: 'add-domain', surface: 'api' },
      held: false,
    },
    {
      // Fails if someone lets a CLI job run beside getting in: both may
      // read the workspace inbox, and one could take the other's code.
      case: 'a CLI job waits for a keys attempt (the login and the inbox)',
      holder: { kind: 'keys', capabilityKey: null, surface: 'api' },
      next: { kind: 'job', capabilityKey: 'add-domain', surface: 'cli' },
      held: true,
    },
  ] as const)('$case', async ({ holder, next, held }) => {
    await withHarness(async ({ attempts, scope }) => {
      const first = await attempts.open(
        scope,
        {
          kind: holder.kind,
          role: holder.kind === 'keys' ? 'keyMaker' : 'attemptAgent',
          productKey: 'email',
          capabilityKey: holder.capabilityKey,
          surface: holder.surface,
        },
        'opener-run',
      );
      const second = await attempts.open(
        scope,
        {
          kind: next.kind,
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: next.capabilityKey,
          surface: next.surface,
        },
        'opener-run',
      );
      expect(first.kind).toBe('opened');
      if (held)
        expect(second).toEqual(
          first.kind === 'opened' ? { kind: 'held', by: first.attemptId } : {},
        );
      else expect(second.kind).toBe('opened');
    });
  });

  it('ends a started attempt past its budget and two margins, never one still waiting on Vercel', async () => {
    await withHarness(async ({ attempts, scope, clock, rowOf, published }) => {
      const silent = await attempts.open(
        scope,
        {
          kind: 'job',
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: 'send-email',
          surface: 'api',
        },
        'opener-run',
      );
      const waiting = await attempts.open(
        scope,
        {
          kind: 'job',
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: 'add-domain',
          surface: 'api',
        },
        'opener-run',
      );
      if (silent.kind !== 'opened' || waiting.kind !== 'opened')
        throw new Error('held');
      await attempts.start(scope, silent.attemptId);

      clock.now = new Date(
        T0.getTime() + BUDGET_MS + 2 * MARGIN_SECONDS * 1000 + minutes(1),
      );
      await attempts.open(
        scope,
        {
          kind: 'job',
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: 'list-emails',
          surface: 'api',
        },
        'opener-run',
      );

      expect((await rowOf(silent.attemptId)).failure_cause).toBe(
        ATTEMPT_CAUSES.overdue,
      );
      expect((await rowOf(waiting.attemptId)).ended_at).toBeNull();
      expect(published.map(({ data }) => data.attemptId)).toEqual([
        silent.attemptId,
      ]);
    });
  });
});

describe('brand attempts: start', () => {
  it('gives the recorder the bare API origin, and the token only on the attempt’s own routes', async () => {
    await withHarness(async ({ started, fake }) => {
      const attemptId = await started();
      const [start] = fake.starts;
      expect(start?.input.apiOrigin).toBe('https://api.attempts.test');
      expect(start?.credentialHeaders[0]).toMatchObject({
        host: 'api.attempts.test',
        pathPrefix: `/internal/brand-attempts/${attemptId}/`,
      });
      expect(start?.timeLimitMs).toBe(BUDGET_MS + MARGIN_SECONDS * 1000);
    });
  });
});

describe('brand attempts: start, cancelled while Vercel creates the sandbox', () => {
  it('stops the sandbox and keeps the cancel', async () => {
    await withHarness(async ({ attempts, scope, rowOf, fake, during }) => {
      const opened = await attempts.open(
        scope,
        {
          kind: 'job',
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: 'send-email',
          surface: 'api',
        },
        'opener-run',
      );
      if (opened.kind !== 'opened') throw new Error('held');
      during.onStart = async () => {
        await attempts.end(scope, opened.attemptId, ATTEMPT_CAUSES.cancelled);
      };
      expect(await attempts.start(scope, opened.attemptId)).toEqual({
        kind: 'ended',
      });
      expect(fake.stops).toContain(opened.attemptId);
      const row = await rowOf(opened.attemptId);
      expect(row.failure_cause).toBe(ATTEMPT_CAUSES.cancelled);
      expect(row.record_prefix).toBeNull();
    });
  });
});

describe('brand attempts: the report', () => {
  it.each([
    {
      case: 'a done report sets the result',
      report: envelope({ agent: jobReport() }),
      row: { result: 'done', stopped_by: null, failure_cause: null },
    },
    {
      case: 'a stopped report keeps the product’s words',
      report: envelope({
        agent: jobReport({
          result: 'stopped',
          stoppedReason: 'paid_plan',
          stoppedBy: 'Upgrade to send from a custom domain',
          endedEvent: { file: 'stream', seq: 3 },
        }),
      }),
      row: {
        result: 'stopped',
        stopped_by: 'Upgrade to send from a custom domain',
        failure_cause: null,
      },
    },
    {
      case: 'no agent part ends it as ours',
      report: envelope({ agent: null }),
      row: {
        result: null,
        stopped_by: null,
        failure_cause: ATTEMPT_CAUSES.noReport,
      },
    },
    {
      case: 'an incomplete network part outweighs the agent’s result',
      report: envelope({ agent: jobReport(), network: 'incomplete' }),
      row: {
        result: null,
        stopped_by: null,
        failure_cause: ATTEMPT_CAUSES.incomplete,
      },
    },
    {
      case: 'the proxy died and the agent never reported: the record is incomplete',
      report: envelope({ agent: null, network: 'incomplete' }),
      row: {
        result: null,
        stopped_by: null,
        failure_cause: ATTEMPT_CAUSES.incomplete,
      },
    },
    {
      case: 'an agent the recorder stopped (interrupted) is ours',
      report: envelope({ agent: jobReport(), by: 'interrupted' }),
      row: {
        result: null,
        stopped_by: null,
        failure_cause: ATTEMPT_CAUSES.incomplete,
      },
    },
    {
      case: 'a cited event the record does not hold is ours',
      report: envelope({
        agent: jobReport({
          steps: [
            {
              action: 'Sent an email',
              where: 'api.mailer.test',
              saw: '200',
              event: { file: 'stream', seq: 900 },
              found: null,
            },
          ],
        }),
      }),
      row: {
        result: null,
        stopped_by: null,
        failure_cause: ATTEMPT_CAUSES.reportMismatch,
      },
    },
  ])('$case', async ({ report, row }) => {
    await withHarness(
      async ({ attempts, scope, started, rowOf, published }) => {
        const attemptId = await started();
        await attempts.report(scope, attemptId, report);
        const stored = await rowOf(attemptId);
        expect({
          result: stored.result,
          stopped_by: stored.stopped_by,
          failure_cause: stored.failure_cause,
        }).toEqual(row);
        expect(stored.report).toEqual(report);
        expect(published.map(({ data }) => data.attemptId)).toEqual([
          attemptId,
        ]);
      },
    );
  });

  // Fails if someone defaults a missing stream or network file to an empty
  // log again: the check would then end the attempt as reportMismatch,
  // blaming the agent's citations for a record we lost.
  it.each(['stream.jsonl', 'network.jsonl'])(
    'fails on a complete part whose %s is not stored, and ends nothing',
    async (missing) => {
      const losing = (store: BlobStore): BlobStore => ({
        ...store,
        read: (input) =>
          input.blobKey.endsWith(missing)
            ? Promise.reject(new BlobNotFoundError())
            : store.read(input),
      });
      await withHarness(
        async ({ attempts, scope, started, rowOf }) => {
          const attemptId = await started();
          await expect(
            attempts.report(scope, attemptId, envelope({ agent: jobReport() })),
          ).rejects.toMatchObject({ name: 'InvariantViolationError' });
          expect((await rowOf(attemptId)).ended_at).toBeNull();
        },
        { storeAs: losing },
      );
    },
  );

  it('ends with the kind’s own cause when its check refuses the report', async () => {
    await withHarness(
      async ({ attempts, scope, started, rowOf }) => {
        const attemptId = await started();
        await attempts.report(
          scope,
          attemptId,
          envelope({ agent: jobReport() }),
        );
        const stored = await rowOf(attemptId);
        expect(stored.result).toBeNull();
        expect(stored.failure_cause).toBe('Said done and saved no login.');
      },
      { checkReport: 'Said done and saved no login.' },
    );
  });

  it('keeps exactly one ending: the same report twice, a cancel after a report, a report after overdue', async () => {
    await withHarness(
      async ({ attempts, scope, started, rowOf, published }) => {
        const reported = await started();
        const report = envelope({ agent: jobReport() });
        await attempts.report(scope, reported, report);
        expect(await attempts.report(scope, reported, report)).toEqual({
          kind: 'same',
        });
        // A cancel that lands after the report keeps the report's ending.
        expect(
          await attempts.end(scope, reported, ATTEMPT_CAUSES.cancelled),
        ).toBe(false);
        expect((await rowOf(reported)).result).toBe('done');

        const late = await started({ capabilityKey: 'add-domain' });
        expect(await attempts.settle(scope, late)).toBe('overdue');
        // The overdue ending wakes whoever waits on the attempt, as a report does.
        expect(published.at(-1)?.data.attemptId).toBe(late);
        expect(await attempts.report(scope, late, report)).toEqual({
          kind: 'ended',
        });
        const row = await rowOf(late);
        expect(row.failure_cause).toBe(ATTEMPT_CAUSES.overdue);
        expect(row.result).toBeNull();
      },
    );
  });

  it('never reads or ends another workspace’s attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await mkdtemp(join(tmpdir(), 'brand-attempts-'));
      try {
        const own = await harness(runtime, root);
        // Another workspace of the same organization: only the workspace
        // filter tells the two apart.
        const other = await workspaceBuilder({
          orgId: own.graph.organization.id,
          createdBy: own.graph.user.id,
        }).insert(runtime.db);
        const attemptId = await own.started();
        const foreign = {
          orgId: own.graph.organization.id,
          workspaceId: other.id,
        };
        await expect(
          own.attempts.report(
            foreign,
            attemptId,
            envelope({ agent: jobReport() }),
          ),
        ).rejects.toThrow('is not in its workspace');
        expect(await own.attempts.end(foreign, attemptId, 'x')).toBe(false);
        expect((await own.rowOf(attemptId)).ended_at).toBeNull();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
