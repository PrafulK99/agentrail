import { Writable } from 'node:stream';

import { InngestTestEngine, mockCtx } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createSdkSetupDiscoverFunction } from '../../../../src/inngest/functions/sdk-setup/discover-repo.js';
import {
  SDK_SETUP_DISCOVER,
  type DiscoveryRead,
  type SdkSetupDiscovery,
  type SdkSetupDiscoverData,
} from '../../../../src/modules/sdk-setup/index.js';
import { createLogger } from '../../../../src/observability/logger.js';
import type { Telemetry } from '../../../../src/observability/reporter.js';
import { GithubRateLimitedError } from '../../../../src/ports/integration-vendor.js';

/**
 * `sdk-setup-discover-repo` through Inngest's test engine, with the
 * discovery service faked: what each step hands on, and what a failure
 * handler records. The service's own writes are proven against PostgreSQL
 * in `sdk-setup.integration.test.ts`.
 */

const DATA: SdkSetupDiscoverData = {
  schemaVersion: 1,
  orgId: '01a1f000-0000-7000-8000-000000000a01',
  workspaceId: '01a1f000-0000-7000-8000-000000000a02',
  planRepositoryId: '01a1f000-0000-7000-8000-000000000a03',
  requestId: '01a1f000-0000-7000-8000-000000000a04',
};
const TARGET = {
  installationId: '1000',
  githubRepositoryId: 1003,
  discoveredCommit: null,
};

const quiet = () =>
  new Inngest({ id: 'sdk-setup-test', logger: pino({ enabled: false }) });

function telemetryOf(reported: unknown[]): Telemetry {
  return {
    captureException: (error) => {
      reported.push(error);
    },
    startCheckIn: () => 'check-in',
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
}

interface Seen {
  recorded: DiscoveryRead[];
  gaveUp: string[];
  /** The run id each write named. */
  runs: string[];
}

const seenOf = (): Seen => ({ recorded: [], gaveUp: [], runs: [] });

function discoveryOf(
  read: SdkSetupDiscovery['read'],
  seen: Seen,
): SdkSetupDiscovery {
  return {
    begin: (_data, runId) => {
      seen.runs.push(runId);
      return Promise.resolve({ kind: 'begun', target: TARGET });
    },
    read,
    record: (_data, value, runId) => {
      seen.recorded.push(value);
      seen.runs.push(runId);
      return Promise.resolve(true);
    },
    giveUp: (_data, failure, runId) => {
      seen.gaveUp.push(failure);
      seen.runs.push(runId);
      return Promise.resolve(true);
    },
  };
}

const FAILED_RUN = '01KB000000000000000000000';

/**
 * The function's failure handler as a function of its own, as Inngest runs
 * it: Inngest deserializes the failed run's last error into an `Error` and
 * hands it over as `error`; the test engine does not, so it is put in the
 * context here, as Inngest would.
 */
async function runFailure(
  discovery: SdkSetupDiscovery,
  failed: { name: string; message: string },
  inngest = quiet(),
) {
  const { onFailure } = createSdkSetupDiscoverFunction(
    inngest,
    discovery,
    telemetryOf([]),
  ).opts;
  if (onFailure === undefined) throw new Error('no failure handler');
  const error = Object.assign(new Error(failed.message), { name: failed.name });
  return new InngestTestEngine({
    function: inngest.createFunction(
      {
        id: 'sdk-setup-discover-repo-failure',
        triggers: [{ event: 'inngest/function.failed' }],
      },
      onFailure,
    ),
    transformCtx: (ctx) => ({ ...mockCtx(ctx), error }),
  }).execute({
    events: [
      {
        name: 'inngest/function.failed',
        data: {
          function_id: 'sdk-setup-test-sdk-setup-discover-repo',
          run_id: FAILED_RUN,
          error: failed,
          event: { name: SDK_SETUP_DISCOVER, data: DATA },
        },
      },
    ],
  });
}

describe('sdk-setup-discover-repo', () => {
  // Fails if someone records what the read found under another value than
  // it gave, reports a customer's own state (a gone repository, a warn) to
  // Sentry beside the failures that need it, or begins or records under
  // another id than the run's own.
  it('records what the read found, and reports only its errors', async () => {
    const seen = seenOf();
    const reported: unknown[] = [];
    const failed: DiscoveryRead = { kind: 'failed', failure: 'github_refused' };
    const refused = new Error('a synthetic refusal');
    const gone = new Error('a synthetic gone repository');
    const { result } = await new InngestTestEngine({
      function: createSdkSetupDiscoverFunction(
        quiet(),
        discoveryOf((_data, _target, report) => {
          report({ level: 'warn', error: gone });
          report({ level: 'error', error: refused });
          return Promise.resolve(failed);
        }, seen),
        telemetryOf(reported),
      ),
      // Inngest's run id stays one across a run's calls; the test engine
      // mints one per call unless given it.
      transformCtx: (ctx) => ({ ...mockCtx(ctx), runId: 'run-1' }),
    }).execute({
      events: [{ name: SDK_SETUP_DISCOVER, data: DATA }],
    });
    expect(result).toEqual({ kind: 'failed', recorded: true });
    expect(seen.recorded).toEqual([failed]);
    expect(reported).toEqual([refused]);
    // The run that began is the one that records.
    expect(seen.runs).toEqual(['run-1', 'run-1']);
  });

  // Fails if someone catches GitHub's rate limit inside the read's step:
  // Inngest would never wait it out, and the scan would end failed at once.
  it("lets GitHub's rate limit out of the read's step", async () => {
    const seen = seenOf();
    const limited = new GithubRateLimitedError('GitHub asked to wait', 60_000, {
      cause: new Error('a synthetic 429'),
      status: 429,
    });
    const { error } = await new InngestTestEngine({
      function: createSdkSetupDiscoverFunction(
        quiet(),
        discoveryOf(() => Promise.reject(limited), seen),
        telemetryOf([]),
      ),
    }).execute({ events: [{ name: SDK_SETUP_DISCOVER, data: DATA }] });
    expect(error).toMatchObject({ name: 'GithubRateLimitedError' });
    expect(seen.recorded).toEqual([]);
  });

  // Fails if someone gives every ending GitHub's cause: a database that did
  // not answer, or a bug of ours, would read as GitHub down, and the page
  // would blame GitHub for a scan Agentrail could not finish.
  it.each([
    ['IntegrationReadUnavailableError', 'github_unavailable'],
    ['GithubRateLimitedError', 'github_unavailable'],
    ['DatabaseQueryError', 'could_not_finish'],
    ['TypeError', 'could_not_finish'],
  ])('ends a run that failed with %s as %s', async (name, failure) => {
    const seen = seenOf();
    const { result, error } = await runFailure(
      discoveryOf(() => Promise.reject(new Error('unused')), seen),
      { name, message: 'a synthetic failure' },
    );
    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: failure });
    expect(seen.gaveUp).toEqual([failure]);
    // Only the failed run's own row: a Scan again since owns it otherwise.
    expect(seen.runs).toEqual([FAILED_RUN]);
  });

  // Fails if someone logs the failed run's error as Inngest's plain object:
  // the logger serializes only an Error, so the record would carry
  // "[object Object]" and no name, and nobody could tell a bug of ours from
  // a database that did not answer.
  it("logs a run Agentrail could not finish with the failed run's error", async () => {
    const records: Record<string, unknown>[] = [];
    const logger = createLogger(
      { appEnv: 'dev' },
      new Writable({
        write(chunk, _encoding, callback) {
          records.push(JSON.parse((chunk as Buffer).toString()) as never);
          callback();
        },
      }),
    );
    const { result } = await runFailure(
      discoveryOf(() => Promise.reject(new Error('unused')), seenOf()),
      { name: 'DatabaseQueryError', message: 'a synthetic failure' },
      new Inngest({ id: 'sdk-setup-test', logger }),
    );
    expect(result).toEqual({ kind: 'could_not_finish' });
    const logged = records.find(
      (record) => record.msg === 'SDK setup discovery could not finish',
    );
    expect(logged).toMatchObject({
      level: 50,
      planRepositoryId: DATA.planRepositoryId,
      err: { name: 'DatabaseQueryError', message: 'a synthetic failure' },
    });
  });
});
