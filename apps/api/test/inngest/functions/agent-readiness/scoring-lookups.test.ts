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

import { createReadinessScoringFunctions } from '../../../../src/inngest/functions/agent-readiness/scoring.js';
import { readEvidence } from '../../../../src/modules/agent-readiness/evidence-store.js';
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

/**
 * Scoring a scan whose MCP Registry answer is larger than a step may return
 * (Inngest refuses a step output over 4 MB: `output_too_large`). Every
 * source's outcome is stored beside the evidence; no lookup step returns it.
 *
 * Fails if someone returns a source's answer from its step again, or returns
 * the assembled lookups from `lookups:write`: a company whose name the
 * registry matches by the thousand (github.com, hub.xyz) fails to score.
 */
it("stores each lookup's answer beside the evidence and returns none from its step", async () => {
  const root = await mkdtemp(join(tmpdir(), 'readiness-lookups-'));
  try {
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
      sources: {
        ...unaskedSources(),
        'mcp-registry': (query) =>
          Promise.resolve({ search: query.brand, servers: SERVERS }),
      },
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
    const engine = new InngestTestEngine({
      function: scoringFunction,
      events: [
        {
          name: SCAN_REPORTED,
          data: { schemaVersion: 1, owner: 'public', scanId: SCAN },
        },
      ],
      steps: [{ id: 'score', handler: () => ({ kind: 'skipped' }) }],
    });

    const { result, state } = await engine.execute();

    expect(result).toEqual({ kind: 'skipped' });
    for (const id of [
      ...ASKED_LOOKUP_SOURCES.map((source) => `lookup:${source}`),
      'lookup:npm-bin',
      'lookups:write',
    ])
      // The test engine keys each step's saved output by its hashed id; a
      // step that returns nothing saves null.
      await expect(
        state[createHash('sha1').update(id).digest('hex')],
        id,
      ).resolves.toBeNull();
    const written = readinessLookupsSchema.parse(
      JSON.parse(await readEvidence(await store, `${PREFIX}lookups.json`)),
    );
    expect(written.sources['mcp-registry']).toEqual({
      status: 'answered',
      answer: { search: 'example', servers: SERVERS },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
