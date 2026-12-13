import { BODY_FROM, evidenceLine } from '@agentrail/agent-readiness';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { agentReadinessObservationSchema } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  evidencePrefix,
  evidenceStoreConfiguration,
} from '../../src/modules/agent-readiness/index.js';
import {
  readObservations,
  readResult,
  readSiteFactsEvidence,
  readStoredObservations,
  ReadinessEvidenceMissingError,
} from '../../src/modules/agent-readiness/evidence-store.js';
import {
  readinessConfig,
  storeEvidence,
  syntheticEvidence,
} from '../support/readiness.js';

/**
 * Reading `observations.jsonl` back from the blob store a line at a time, as
 * the store streams it in chunks. Synthetic evidence: these prove the line
 * reading, not any check.
 */

const SCAN_ID = '019a0000-0000-7000-8000-0000000000aa';

describe('reading observations a line at a time', () => {
  // Fails if someone splits lines with readline again, or with anything else
  // that ends a line at U+2028 or U+2029: JSON keeps both raw inside a
  // string, so the page's observation is cut in two and does not parse
  // (paddle.com's pages hold U+2028, and its scans could never be scored).
  // Also fails if someone decodes each chunk on its own: the home page's
  // three-byte characters run across several read chunks, and one split
  // between two would come back as U+FFFD.
  it('keeps an observation whole when its page holds a Unicode line or paragraph separator, across read chunks', async () => {
    const config = await readinessConfig();
    const prefix = evidencePrefix({ owner: 'public', scanId: SCAN_ID });
    const homeText = `Payments\u2028for software\u2029companies ${'€'.repeat(100_000)}`;
    await storeEvidence(
      config,
      prefix,
      syntheticEvidence({
        scanId: SCAN_ID,
        websiteUrl: 'https://acme.example/',
        homeText,
        // Pages large enough that the file spans several read chunks.
        extraObservations: 3,
        pageBytes: 200_000,
      }),
    );
    const store = await createBlobStore(evidenceStoreConfiguration(config));

    const siteFacts = await readSiteFactsEvidence(store, prefix);
    const found = await readObservations(
      store,
      prefix,
      new Set(['home', 'page-2']),
    );

    const textOf = (observation: unknown) =>
      (observation as { response: { text: string } }).response.text;
    expect(siteFacts.observations.map((one) => one.id)).toEqual(['home']);
    expect(textOf(siteFacts.observations[0])).toContain(homeText);
    expect([...found.keys()].sort()).toEqual(['home', 'page-2']);
    expect(textOf(found.get('home'))).toContain(homeText);
  });

  // Fails if someone reads a record that shares another's body without the
  // record it names: the customer's evidence view and remediation ask for
  // records by id, and a page's record of a shared file would come back with
  // no body.
  it("gives a record that shares another's body that body, when only it is asked for", async () => {
    const config = await readinessConfig();
    const prefix = evidencePrefix({ owner: 'public', scanId: SCAN_ID });
    const files = syntheticEvidence({
      scanId: SCAN_ID,
      websiteUrl: 'https://acme.example/',
      homeText: 'Payments for software companies',
    });
    const home = agentReadinessObservationSchema.parse(
      JSON.parse(files['observations.jsonl']!.split('\n')[0]!),
    );
    const copy = agentReadinessObservationSchema.parse({
      ...home,
      id: 'home-again',
      payload: { [BODY_FROM]: 'home' },
    });
    await storeEvidence(config, prefix, {
      ...files,
      'observations.jsonl': files['observations.jsonl'] + evidenceLine(copy),
    });
    const store = await createBlobStore(evidenceStoreConfiguration(config));

    const found = await readObservations(
      store,
      prefix,
      new Set(['home-again']),
    );

    expect([...found.keys()]).toEqual(['home-again']);
    expect(found.get('home-again')?.response.text).toBe(home.response.text);
  });
});

describe('reading evidence stored under the old wire names', () => {
  // Fails if someone reads stored observations without `currentObservation`:
  // a DNS record stored as `argus-dns:v1:` before the rename no longer
  // parses, so every scan stored before it could not be scored or shown,
  // and a capture the collector marked incomplete would read as complete.
  it('reads them as the current names, for scoring and for the evidence view', async () => {
    const config = await readinessConfig();
    const prefix = evidencePrefix({
      owner: 'public',
      scanId: '019a0000-0000-7000-8000-0000000000ac',
    });
    const files = syntheticEvidence({
      scanId: '019a0000-0000-7000-8000-0000000000ac',
      websiteUrl: 'https://acme.example/',
    });
    const home = JSON.parse(files['observations.jsonl']!.split('\n')[0]!) as {
      response: { headers: unknown[] };
    };
    home.response.headers.push({
      name: 'x-argus-metadata-coverage',
      value: 'incomplete',
    });
    const dnsId = 'argus-dns:v1:_index._agents.acme.example.?types=64';
    const dns = {
      ...home,
      id: 'dns',
      resourceId: dnsId,
      requestedUrl: dnsId,
      finalUrl: dnsId,
      kind: 'dns',
      response: { status: null, headers: [], text: null },
      payload: {
        schemaVersion: 1,
        queryName: '_index._agents.acme.example.',
        queryTypes: [64],
        responses: [],
      },
    };
    await storeEvidence(config, prefix, {
      ...files,
      'observations.jsonl': [home, dns]
        .map((line) => JSON.stringify(line) + '\n')
        .join(''),
    });
    const store = await createBlobStore(evidenceStoreConfiguration(config));

    const scored = await readStoredObservations(
      store,
      prefix + 'observations.jsonl',
    );
    const shown = await readObservations(store, prefix, new Set(['dns']));

    const current = 'agentrail-dns:v1:_index._agents.acme.example.?types=64';
    expect(scored.map((o) => o.resourceId)).toEqual([
      'https://acme.example/',
      current,
    ]);
    expect(scored[0]?.response.headers).toContainEqual({
      name: 'x-agentrail-metadata-coverage',
      value: 'incomplete',
    });
    expect(shown.get('dns')?.requestedUrl).toBe(current);
  });
});

describe('reading a scored result', () => {
  // Fails if someone reads result.json without naming what is missing: a
  // public company's result.json was not in storage, and production's
  // leaderboard reported a bare BlobNotFoundError 25 times
  // (2026-11-12 to 11-15) without saying which scan.
  it('names the scan whose result.json storage does not have', async () => {
    const config = await readinessConfig();
    const store = await createBlobStore(evidenceStoreConfiguration(config));
    const prefix = evidencePrefix({
      owner: 'public',
      scanId: '019a0000-0000-7000-8000-0000000000ab',
    });

    await expect(readResult(store, prefix)).rejects.toMatchObject({
      name: ReadinessEvidenceMissingError.name,
      message: `the evidence file ${prefix}result.json is not in storage`,
    });
  });

  // Fails if someone reads only the current scoring method's results: a
  // workspace scan scored by the method before (2) would stop opening, or
  // one scored by a method no longer read (1) would open as if it were.
  it('reads a result scored by the previous method, and refuses an older one', async () => {
    const config = await readinessConfig();
    const store = await createBlobStore(evidenceStoreConfiguration(config));
    const scored = (method: number) =>
      JSON.stringify({
        method,
        scanKind: 'website',
        unscored: null,
        score: 54,
        layers: [],
        checks: [],
        findings: [],
        resources: {
          targets: [],
          observations: [],
          resources: [],
          relationships: [],
          graphComplete: true,
          captureInterval: { from: null, to: null },
          pageCoverage: {
            captured: 0,
            complete: 0,
            incomplete: 0,
            rendered: 0,
            wholeSiteTotal: null,
          },
        },
      });
    const prefixOf = (scanId: string) =>
      evidencePrefix({ owner: 'public', scanId });
    const previous = prefixOf('019a0000-0000-7000-8000-0000000000ac');
    const older = prefixOf('019a0000-0000-7000-8000-0000000000ad');
    await storeEvidence(config, previous, { 'result.json': scored(2) });
    await storeEvidence(config, older, { 'result.json': scored(1) });

    expect((await readResult(store, previous)).method).toBe(2);
    await expect(readResult(store, older)).rejects.toThrow();
  });
});
