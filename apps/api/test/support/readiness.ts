import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  blobIntegrity,
  blobKey,
  storageProfileId,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';

import { failedLookups } from '@agentrail/agent-readiness';
import {
  READINESS_CHECK_QUESTIONS,
  READINESS_SITE_FACTS,
  type ReadinessCheckAnswers,
  type ReadinessLookups,
  type ReadinessSiteFacts,
} from '@agentrail/contracts';

import {
  ASKED_LOOKUP_SOURCES,
  type LookupSourceSettings,
} from '../../src/modules/agent-readiness/lookups-service.js';
import type { ReadinessConfig } from '../../src/plugins/config.js';

/** A readiness configuration over a fresh evidence folder of its own. */
/** One service for both owners' scans, for a test that is not of model routing. */
export function sameForBoth<S>(service: S): { workspace: S; public: S } {
  return { workspace: service, public: service };
}

/** The model routes as config defaults them, and no provider's key. */
export const READINESS_TEST_MODELS: ReadinessConfig['models'] = {
  routes: {
    summary: { workspace: 'azure:gpt-6-luna', public: 'azure:gpt-6.1-terra' },
    productTerm: {
      workspace: 'anthropic:claude-haiku-5-5',
      public: 'azure:gpt-6.1-terra',
    },
    companyCategory: 'azure:gpt-6.1-terra',
  },
  providers: { requestTimeoutMs: 1_000 },
};

export async function readinessConfig(): Promise<ReadinessConfig> {
  return {
    workerSecret: 'a-readiness-secret-long-enough-0123456789',
    siteFacts: {
      models: {
        api: 'cloudflare:clef',
        style: 'cloudflare:clef',
        developer: 'cloudflare:clef',
        paid: 'cloudflare:clef',
      },
      requestTimeoutMs: 1_000,
    },
    checkQuestions: {
      models: {
        'public-api-docs': 'cloudflare:clef',
        'developer-portal': 'cloudflare:clef',
        'onboarding-signals': 'cloudflare:clef',
      },
    },
    lookups: { requestTimeoutMs: 1_000 },
    models: READINESS_TEST_MODELS,
    evidenceRoot: await mkdtemp(join(tmpdir(), 'argus-readiness-test-')),
    leaderboardRescanIntervalDays: 7,
  };
}

/** The compiled scoring thread; `test:file` builds it before the tests run. */
export const SCORING_THREAD = new URL(
  '../../dist/modules/agent-readiness/scoring-thread.js',
  import.meta.url,
);

/**
 * Stores files under a scan's prefix the way the readiness worker does:
 * through the blob store, with their digests.
 */
export async function storeEvidence(
  config: ReadinessConfig,
  prefix: string,
  files: Readonly<Record<string, string>>,
): Promise<Array<{ key: string; byteCount: string; sha256: string }>> {
  const store = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('worker'),
    rootDirectory: config.evidenceRoot,
  });
  const stored = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const sha256 = createHash('sha256').update(body).digest('hex');
    await store.create({
      blobKey: blobKey(prefix + name),
      body: Readable.from([body]),
      integrity: blobIntegrity({ sha256, byteCount: BigInt(body.byteLength) }),
      mediaType: 'application/octet-stream',
    });
    stored.push({
      key: prefix + name,
      byteCount: String(body.byteLength),
      sha256,
    });
  }
  return stored;
}

/**
 * A scan's three evidence files: one website, its home page answering with a
 * small HTML page. Synthetic, and labelled so: these tests prove the API's
 * plumbing around the engine, not a check's verdict.
 */
export function syntheticEvidence(input: {
  readonly scanId: string;
  readonly websiteUrl: string;
  readonly extraObservations?: number;
  /** Padding in each extra page, so the file spans several read chunks. */
  readonly pageBytes?: number;
  /** Text in the home page's paragraph. */
  readonly homeText?: string;
}): Record<string, string> {
  const capturedAt = '2026-10-05T10:00:00.000Z';
  const observation = (id: string, path: string, padding = 0, text = '') => ({
    id,
    attemptId: 'synthetic-api-test',
    resourceId: new URL(path, input.websiteUrl).href,
    surfaceIds: ['website'],
    requestedUrl: new URL(path, input.websiteUrl).href,
    finalUrl: new URL(path, input.websiteUrl).href,
    capturedAt,
    kind: 'http',
    request: { method: 'GET', headers: [], bodySha256: null },
    response: {
      status: 200,
      headers: [{ name: 'content-type', value: 'text/html' }],
      text: `<!doctype html><html lang="en"><head><title>${id}</title></head><body><main><h1>${id}</h1><p>${text}${'x'.repeat(padding)}</p></main></body></html>`,
    },
    state: 'complete',
    reasonCode: null,
    payload: { provenance: 'synthetic fixture' },
  });
  const observations = [
    observation('home', '/', 0, input.homeText),
    ...Array.from({ length: input.extraObservations ?? 0 }, (_, index) =>
      observation(
        `page-${String(index)}`,
        `/page-${String(index)}`,
        input.pageBytes,
      ),
    ),
  ];
  return {
    'scan.json': JSON.stringify({
      scanId: input.scanId,
      surfaces: [{ id: 'website', kind: 'website', url: input.websiteUrl }],
      referenceTime: capturedAt,
      deadlineAt: '2026-10-05T10:10:00.000Z',
      pageConcurrency: 4,
    }),
    'observations.jsonl':
      observations.map((one) => JSON.stringify(one)).join('\n') + '\n',
    'coverage.json': JSON.stringify({
      coverage: 'done',
      collectionVersion: 'synthetic-api-test',
      chromeVersion: null,
    }),
  };
}

/**
 * Site facts nobody decided: for tests of the plumbing around scoring, where
 * which checks apply does not matter.
 */
export function undecidedSiteFacts(): ReadinessSiteFacts {
  return {
    version: 1,
    facts: Object.fromEntries(
      READINESS_SITE_FACTS.map((fact) => [
        fact,
        {
          status: 'undecided',
          cause: 'not asked in this test',
          agentsRefused: false,
        },
      ]),
    ) as ReadinessSiteFacts['facts'],
  };
}

/** Check answers none of which was asked: their checks are couldn't-check. */
export function unansweredCheckAnswers(): ReadinessCheckAnswers {
  return {
    version: 1,
    answers: Object.fromEntries(
      READINESS_CHECK_QUESTIONS.map((question) => [
        question,
        { status: 'unanswered', cause: 'not asked in this test' },
      ]),
    ) as ReadinessCheckAnswers['answers'],
  };
}

/**
 * Lookups nobody made, for tests of the plumbing around scoring: every source
 * failed, as the hosted product stores lookups it could not make.
 */
export function unaskedLookups(): ReadinessLookups {
  return failedLookups(
    { domain: 'mailer.test', brand: 'mailer' },
    'not asked in this test',
  );
}

/** No source is asked: every lookup fails without a request. */
export function unaskedSources(): LookupSourceSettings {
  return Object.fromEntries(
    [...ASKED_LOOKUP_SOURCES, 'npm-bin'].map((source) => [
      source,
      { notSet: 'TEST_LOOKUP_SETTING' },
    ]),
  ) as LookupSourceSettings;
}
