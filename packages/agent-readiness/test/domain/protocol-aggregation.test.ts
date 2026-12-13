import { expect, it } from 'vitest';
import type { Finding } from '@agentrail/readiness-contracts';
import { mergeProtocolFindings } from '../../src/domain/protocol-aggregation.js';
function captured(
  outcome: 'pass' | 'fail' | 'unverified' | 'not_applicable',
  id: string,
  reasonCode = id,
): Finding {
  return {
    checkId: 'protocol.fixture',
    checkVersion: '1.1.1',
    resourceId: 'same-resource',
    surfaceIds: [id],
    outcome,
    reasonCode,
    evidenceIds: [id],
    assertions: [
      {
        id: 'shape',
        outcome,
        reasonCode,
        evidenceIds: [id],
      },
    ],
  };
}
it('groups full protocol identities with conservative outcomes, distinct assertions and all provenance in stable order', () => {
  const findings = [
    captured('pass', 'a'),
    captured('unverified', 'b'),
    captured('fail', 'c', 'z'),
    captured('fail', 'd', 'a'),
  ];
  const first = findings[0];
  if (!first) throw new Error('Expected finding');
  const extended = {
    ...first,
    assertions: [
      ...first.assertions,
      { ...first.assertions[0]!, id: 'references' },
    ],
  };
  const merged = mergeProtocolFindings([...findings, extended]);
  expect(merged).toEqual(
    mergeProtocolFindings([extended, ...findings.toReversed()]),
  );
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({
    outcome: 'fail',
    surfaceIds: ['a', 'b', 'c', 'd'],
    evidenceIds: ['a', 'b', 'c', 'd'],
  });
  expect(merged[0]?.assertions.map((a) => a.id)).toEqual([
    'references',
    'shape',
  ]);
  expect(merged[0]?.assertions.find((a) => a.id === 'shape')).toMatchObject({
    outcome: 'fail',
    reasonCode: 'a',
    evidenceIds: ['a', 'b', 'c', 'd'],
  });
  expect(
    mergeProtocolFindings([
      captured('pass', 'a'),
      captured('unverified', 'b'),
    ])[0]?.outcome,
  ).toBe('unverified');
  expect(
    mergeProtocolFindings([
      captured('pass', 'a'),
      captured('not_applicable', 'b'),
    ])[0]?.outcome,
  ).toBe('pass');
  expect(
    mergeProtocolFindings([
      captured('not_applicable', 'a'),
      captured('not_applicable', 'b'),
    ])[0]?.outcome,
  ).toBe('not_applicable');
  expect(
    mergeProtocolFindings([
      first,
      { ...first, checkVersion: '1.0.0' },
      { ...first, resourceId: 'different-resource' },
    ]),
  ).toHaveLength(3);
});

import type { CaptureBundle } from '@agentrail/readiness-contracts';
import { scoreScan } from '../../src/domain/evaluation.js';
import { siteFacts } from '../support/site-facts.js';
import { noLookups } from '../support/lookups.js';

/** The scan's findings, families' included. */
const scoreScanOf = (bundle: Parameters<typeof scoreScan>[0]['bundle']) =>
  scoreScan({
    bundle,
    siteFacts: siteFacts(),
    lookups: noLookups(),
    checkAnswers: null,
  });

it('merges repeated captures of one resource into one shown finding in any order', () => {
  const source = {
    id: 'a',
    attemptId: 'attempt',
    resourceId: 'same-resource',
    surfaceIds: ['website'],
    requestedUrl: 'https://example.com/',
    finalUrl: 'https://example.com/',
    capturedAt: '2026-09-10T00:00:00.000Z',
    kind: 'http' as const,
    request: { method: 'GET', headers: [], bodySha256: null },
    response: {
      status: 200,
      headers: [{ name: 'content-type', value: 'text/html' }],
      text: '<main><h1>Public documentation</h1><p>Text</p></main>',
    },
    state: 'complete' as const,
    reasonCode: null,
    payload: null,
  };
  const bundle: CaptureBundle = {
    schemaVersion: 1,
    collectionVersion: 'collection-v1',
    referenceTime: source.capturedAt,
    surfaces: [{ id: 'website', kind: 'website', url: source.finalUrl }],
    observations: [source, { ...source, id: 'b' }],
  };
  const evaluation = scoreScanOf(bundle);
  const grouped = (result: typeof evaluation) =>
    result.findings.filter(
      (finding) =>
        finding.resourceId === 'same-resource' &&
        finding.checkVersion === '1.1.2',
    );
  expect(
    grouped(
      scoreScanOf({
        ...bundle,
        observations: [...bundle.observations].reverse(),
      }),
    ),
  ).toEqual(grouped(evaluation));
  expect(
    evaluation.findings.filter(
      (f) => f.checkId === 'foundation.structured-data',
    ),
  ).toEqual([
    expect.objectContaining({ checkVersion: '1.1.2', evidenceIds: ['a', 'b'] }),
  ]);
});
