import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { storageProfileId, type BlobStore } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { DatabaseRuntime } from '@agentrail/db';

import type { AttemptReportedEvent } from '../../src/modules/brand-vaults/attempts/attempt-events.js';
import { createAttemptService } from '../../src/modules/brand-vaults/attempts/attempt-service.js';
import type {
  AttemptKinds,
  AttemptTask,
} from '../../src/modules/brand-vaults/attempts/attempt-tasks.js';
import { insertActiveOrganizationGraph } from './auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from './database.js';
import { fakeDiscoverySandboxes } from './discovery-sandboxes.js';

/**
 * Brand discovery's attempt service on a real database and a folder store,
 * with one fixed job task (Mailer's API) and a recording fake for the
 * sandboxes, for the service's and the routes' tests. The record's stream is
 * a stored Claude Code run's, seq 1 to 7.
 */

export const ATTEMPT_TOKEN_SECRET =
  'the-attempt-token-secret-for-these-tests-only';
export const T0 = new Date('2026-11-20T12:00:00.000Z');
export const BUDGET_MS = 15 * 60_000;
export const MARGIN_SECONDS = 300;
export const minutes = (n: number) => n * 60_000;

const TASK: AttemptTask = {
  prompt: 'Find how to send an email with Mailer’s API.',
  maxTurns: 20,
  browser: false,
  productHosts: ['mailer.test', 'api.mailer.test'],
  tools: ['report'],
  secrets: [],
  saveBrowserState: false,
  environment: {},
  mcpServers: [],
};

/** A real Claude Code stream, as a run stored it: seq 1 to 7. */
export const STREAM = readFile(
  new URL('../fixtures/simulations/claude-code-stream.jsonl', import.meta.url),
);

export function jobReport(overrides: Record<string, unknown> = {}) {
  return {
    result: 'done',
    steps: [
      {
        action: 'Read the API reference',
        where: 'https://mailer.test/docs/api-reference/emails/send-email',
        saw: 'POST /emails sends an email',
        event: { file: 'stream', seq: 2 },
        found: null,
      },
    ],
    outcome: {
      text: 'The send call is POST /emails',
      event: { file: 'stream', seq: 2 },
    },
    stoppedReason: null,
    stoppedBy: null,
    notMadeReason: null,
    notMadeBecause: null,
    endedEvent: null,
    neededFirst: null,
    leftBehind: [],
    waitUntil: null,
    ...overrides,
  };
}

export function envelope(input: {
  readonly agent: unknown;
  readonly network?: 'complete' | 'incomplete';
  readonly by?: 'interrupted';
}) {
  return {
    ended: {
      by: input.by ?? (input.agent === null ? 'turn_limit' : 'agent'),
      exitCode: 0,
      agentVersion: '2.3.1',
      costUsd: 0.42,
      agentStartedAt: '2026-09-21T07:37:00.000Z',
      agentEndedAt: '2026-09-21T07:40:00.000Z',
    },
    recordParts: {
      stream: { state: 'complete' },
      stderr: { state: 'complete' },
      network:
        input.network === 'incomplete'
          ? { state: 'incomplete', note: 'The proxy stopped early.' }
          : { state: 'complete' },
      setup: { state: 'not_applicable' },
      browser: { state: 'not_applicable' },
      session: { state: 'complete' },
    },
    saved: [],
    agent: input.agent,
  };
}

export async function harness(
  runtime: DatabaseRuntime,
  root: string,
  options: {
    readonly checkReport?: string | null;
    /** A kind's real entry, for a test of what its task is built from. */
    readonly gettingIn?: (
      database: DatabaseRuntime['db'],
    ) => NonNullable<AttemptKinds['getting_in']>;
    /** The store the service writes through, made from the folder store. */
    readonly storeAs?: (store: BlobStore) => BlobStore;
  } = {},
) {
  const store = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('records'),
    rootDirectory: root,
  });
  const clock = { now: T0 };
  const published: AttemptReportedEvent[] = [];
  // A test that acts while Vercel is starting the sandbox sets this.
  const during: { onStart?: () => Promise<void> } = {};
  const fake = fakeDiscoverySandboxes([], during);
  const entry = {
    timeBudgetMs: BUDGET_MS,
    literalFields: [],
    build: () => Promise.resolve(TASK),
    productHostsOf: () => Promise.resolve(TASK.productHosts),
  };
  const kinds: AttemptKinds = {
    job: {
      ...entry,
      ...(options.checkReport === undefined
        ? {}
        : { checkReport: () => Promise.resolve(options.checkReport ?? null) }),
    },
    keys: entry,
    ...(options.gettingIn === undefined
      ? {}
      : { getting_in: options.gettingIn(runtime.db) }),
  };
  const attempts = createAttemptService({
    database: runtime.db,
    store: options.storeAs?.(store) ?? store,
    sandboxes: fake.sandboxes,
    kinds,
    models: {
      agentAccessFor: (route) => ({
        model: route.slice(route.indexOf(':') + 1),
        host: 'api.anthropic.com',
        headers: { 'x-api-key': 'unused' },
      }),
    },
    publisher: {
      publish: (event) => {
        published.push(event);
        return Promise.resolve();
      },
    },
    settings: {
      tokenSecret: ATTEMPT_TOKEN_SECRET,
      // As loadConfig keeps API_PUBLIC_URL: with a trailing slash.
      publicUrl: 'https://api.attempts.test/',
      marginSeconds: MARGIN_SECONDS,
      routes: {
        signUpAgent: 'anthropic:claude-sonnet-5-5',
        signInStep: 'anthropic:claude-sonnet-5-5',
        keyMaker: 'anthropic:claude-sonnet-5-5',
        explorer: 'anthropic:claude-opus-5-5',
        attemptAgent: 'anthropic:claude-opus-5-5',
      },
    },
    now: () => clock.now,
  });
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };

  /**
   * Opens a job attempt on Mailer's API and starts it, with its stream and
   * its network log stored: a part the report says is complete has its file.
   * The network log is empty, as a proxy that saw nothing leaves it.
   */
  const started = async (
    job: {
      readonly capabilityKey?: string;
      readonly surface?: 'api' | 'web_app';
    } = {},
  ) => {
    const opened = await attempts.open(
      scope,
      {
        kind: 'job',
        role: 'attemptAgent',
        productKey: 'email',
        capabilityKey: job.capabilityKey ?? 'send-email',
        surface: job.surface ?? 'api',
      },
      'opener-run',
    );
    if (opened.kind !== 'opened') throw new Error('the attempt was held');
    await attempts.start(scope, opened.attemptId);
    const bytes = await STREAM;
    await attempts.storeRecordFile(scope, opened.attemptId, {
      name: 'stream.jsonl',
      body: Readable.from([bytes]),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteCount: BigInt(bytes.byteLength),
      mediaType: 'application/octet-stream',
    });
    await attempts.storeRecordFile(scope, opened.attemptId, {
      name: 'network.jsonl',
      body: Readable.from([Buffer.alloc(0)]),
      sha256: createHash('sha256').update('').digest('hex'),
      byteCount: 0n,
      mediaType: 'application/octet-stream',
    });
    return opened.attemptId;
  };
  const rowOf = (attemptId: string) => attempts.find(scope, attemptId);
  return {
    attempts,
    scope,
    clock,
    published,
    fake,
    started,
    rowOf,
    graph,
    store,
    database: runtime.db,
    during,
  };
}

export async function withHarness(
  test: (h: Awaited<ReturnType<typeof harness>>) => Promise<void>,
  options?: Parameters<typeof harness>[2],
) {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const root = await mkdtemp(join(tmpdir(), 'brand-attempts-'));
    try {
      await test(await harness(runtime, root, options));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
