import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { readinessLookupsSchema } from '@agentrail/contracts';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it } from 'vitest';

import type { LookupSourceSettings } from '../../../../src/modules/agent-readiness/lookups-service.js';

import { createReadinessScoringFunctions } from '../../../../src/inngest/functions/agent-readiness/scoring.js';
import {
  readEvidence,
  storeOnce,
} from '../../../../src/modules/agent-readiness/evidence-store.js';
import {
  ASKED_LOOKUP_SOURCES,
  createReadinessLookupsService,
} from '../../../../src/modules/agent-readiness/lookups-service.js';
import { SCAN_REPORTED } from '../../../../src/modules/agent-readiness/scoring-events.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import { sameForBoth, unaskedSources } from '../../../support/readiness.js';

const SCAN = '01900000-0000-7000-8000-0000000000f1';
const PREFIX = `public/${SCAN}/`;

/** As many registry servers as "github" finds: over 30,000 (13 Dec 2026). */
const SERVERS = Array.from({ length: 30_000 }, (_, i) => ({
  name: `io.github.account-${String(i)}/mcp-server`,
  title: null,
  websiteUrl: `https://account-${String(i)}.example.com/`,
  remoteUrls: [],
  status: 'active',
}));

/** The scoring function over a filesystem store, every lookup unasked but the given ones. */
function scoringOver(root: string, sources: Partial<LookupSourceSettings>) {
  const store = createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('readiness'),
    rootDirectory: root,
  });
  const lookups = createReadinessLookupsService({
    store,
    productTerm: {
      model: 'anthropic:claude-haiku-5-5',
      writer: { notSet: 'ANTHROPIC_API_KEY' },
    },
    sources: { ...unaskedSources(), ...sources },
  });
  const inngest = new Inngest({
    id: 'readiness-scoring-test',
    logger: pino({ enabled: false }),
  });
  const evidence = {
    site: 'readiness.example.com',
    homepage: { readable: false, cause: 'the homepage was not read' },
  };
  const [, scoringFunction] = createReadinessScoringFunctions(
    inngest,
    {
      scoring: {
        isBeingScored: () => Promise.resolve(true),
        reached: () => Promise.resolve(),
      },
      siteFacts: {
        read: () => Promise.resolve(evidence),
        plan: () => null,
        write: () => Promise.resolve({}),
      },
      checkAnswers: {
        plan: () => null,
        write: () => Promise.resolve(),
      },
      lookups: sameForBoth(lookups),
      summary: sameForBoth({}),
      companyCategory: {},
    } as unknown as Parameters<typeof createReadinessScoringFunctions>[1],
    createNoopTelemetry(),
  );
  return { store, lookups, scoringFunction };
}

const REPORTED = [
  {
    name: SCAN_REPORTED,
    data: { schemaVersion: 1, owner: 'public', scanId: SCAN },
  },
] as const;

async function writtenLookups(store: ReturnType<typeof createBlobStore>) {
  return readinessLookupsSchema.parse(
    JSON.parse(await readEvidence(await store, `${PREFIX}lookups.json`)),
  );
}

async function inTemporaryRoot(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'readiness-lookups-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Scoring a scan whose MCP Registry answer is larger than a step may return
 * (Inngest refuses a step output over 4 MB: `output_too_large`). Every
 * source's outcome is stored beside the evidence; no lookup step returns it.
 *
 * Fails if someone returns a source's answer from its step again, or returns
 * the assembled lookups from `lookups:store`: a company whose name the
 * registry matches by the thousand fails to score.
 */
it("stores each lookup's answer beside the evidence and returns none from its step", async () => {
  await inTemporaryRoot(async (root) => {
    const { store, scoringFunction } = scoringOver(root, {
      'mcp-registry': (query) =>
        Promise.resolve({ search: query.brand, servers: SERVERS }),
    });
    const engine = new InngestTestEngine({
      function: scoringFunction,
      events: [...REPORTED],
      steps: [{ id: 'score', handler: () => ({ kind: 'skipped' }) }],
    });

    const { result, state } = await engine.execute();

    expect(result).toEqual({ kind: 'skipped' });
    for (const id of [
      ...ASKED_LOOKUP_SOURCES.map((source) => `lookup-store:${source}`),
      'lookup-store:npm-bin',
      'lookups:store',
    ])
      // The test engine keys each step's saved output by its hashed id; a
      // step that returns nothing saves null.
      await expect(
        state[createHash('sha1').update(id).digest('hex')],
        id,
      ).resolves.toBeNull();
    expect((await writtenLookups(store)).sources['mcp-registry']).toEqual({
      status: 'answered',
      answer: { search: 'example', servers: SERVERS },
    });
  });
}, 60_000);

/**
 * A run started before the lookup steps stored their answers: Inngest
 * replays its finished `lookup:<source>` steps from what they returned, so
 * their handlers never run and nothing is stored under those ids.
 *
 * Fails if someone gives the storing steps the old ids again: the replayed
 * steps store nothing, and reading the npm answer throws, ending the scan
 * failed.
 */
it('scores a run whose lookup steps finished before their answers were stored', async () => {
  await inTemporaryRoot(async (root) => {
    const { store, scoringFunction } = scoringOver(root, {});
    const engine = new InngestTestEngine({
      function: scoringFunction,
      events: [...REPORTED],
      steps: [
        ...ASKED_LOOKUP_SOURCES.map((source) => ({
          id: `lookup:${source}`,
          handler: () => ({ status: 'failed', cause: 'returned before' }),
        })),
        { id: 'score', handler: () => ({ kind: 'skipped' }) },
      ],
    });

    const { result } = await engine.execute();

    expect(result).toEqual({ kind: 'skipped' });
    expect(Object.keys((await writtenLookups(store)).sources)).toEqual(
      expect.arrayContaining([...ASKED_LOOKUP_SOURCES, 'npm-bin']),
    );
  });
}, 60_000);

/**
 * A retried run whose source's answer a failed try already stored.
 *
 * Fails if someone drops the stored-answer check: the source is asked
 * again, and the lookups file can disagree with what that try reported.
 */
it('does not ask a source again once its answer is stored', async () => {
  await inTemporaryRoot(async (root) => {
    let asked = 0;
    const { store, lookups, scoringFunction } = scoringOver(root, {
      'mcp-registry': (query) => {
        asked += 1;
        return Promise.resolve({ search: query.brand, servers: [] });
      },
    });
    await lookups.keep(PREFIX, 'mcp-registry', {
      status: 'answered',
      answer: { search: 'stored', servers: [] },
    });
    const engine = new InngestTestEngine({
      function: scoringFunction,
      events: [...REPORTED],
      steps: [{ id: 'score', handler: () => ({ kind: 'skipped' }) }],
    });

    await engine.execute();

    expect(asked).toBe(0);
    expect((await writtenLookups(store)).sources['mcp-registry']).toEqual({
      status: 'answered',
      answer: { search: 'stored', servers: [] },
    });
  });
}, 60_000);

/**
 * A run that wrote its lookups file before the storing steps were renamed,
 * and was past them (waiting on the engine, or scoring) at the deploy: it
 * replays the new steps from the top.
 *
 * Fails if someone drops the written-file check: every source is asked
 * again, and storing a lookups file that differs by one byte from the one
 * already scored throws, failing the scan on every retry.
 */
it('neither asks again nor rewrites the lookups of a run that already wrote them', async () => {
  await inTemporaryRoot(async (root) => {
    let asked = 0;
    const { store, scoringFunction } = scoringOver(root, {
      'mcp-registry': (query) => {
        asked += 1;
        return Promise.resolve({ search: query.brand, servers: [] });
      },
    });
    const before = JSON.stringify({ written: 'before the deploy' });
    const blobs = await store;
    await storeOnce(
      blobs,
      `${PREFIX}lookups.json`,
      Buffer.from(before, 'utf8'),
    );
    const engine = new InngestTestEngine({
      function: scoringFunction,
      events: [...REPORTED],
      steps: [{ id: 'score', handler: () => ({ kind: 'skipped' }) }],
    });

    const { result } = await engine.execute();

    expect(result).toEqual({ kind: 'skipped' });
    expect(asked).toBe(0);
    expect(await readEvidence(blobs, `${PREFIX}lookups.json`)).toBe(before);
  });
}, 60_000);
