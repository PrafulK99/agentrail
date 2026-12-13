import type {
  AgentReadinessFinding,
  ReadinessResult,
} from '@agentrail/contracts';
import { expect, it } from 'vitest';

import { scanDetailResult } from '../../src/modules/agent-readiness/scan-detail-policy.js';

const finding = (checkId: string): AgentReadinessFinding => ({
  checkId,
  checkVersion: '1.0.0',
  resourceId: 'https://acme.test/',
  surfaceIds: ['website'],
  outcome: 'fail',
  reasonCode: 'collection.not_observed',
  evidenceIds: [],
  assertions: [],
});

// Fails if someone sends a stored scan's checks or findings for a check the
// catalogue has since dropped (sitemap-lastmod), or renumbers the findings
// that stay, so a fix prompt naming one would point at another.
it("leaves out a dropped check and its findings, and keeps the others' ids", () => {
  const check = (id: string, findings: number[]) => ({
    id,
    version: '1.0.0',
    status: 'failed' as const,
    earned: 0,
    points: 1,
    reasonCode: 'collection.not_observed',
    details: {},
    fixGain: null,
    findings,
  });
  const result = {
    method: 2,
    scanKind: 'website',
    unscored: null,
    score: 40,
    layers: [],
    checks: [check('sitemap-lastmod', [0]), check('sitemap', [1])],
    findings: [finding('sitemap-lastmod'), finding('sitemap')],
    resources: {
      resources: [],
      observations: [],
      relationships: [],
      pageCoverage: { captured: 1, complete: 1, incomplete: 0, rendered: 0 },
    },
  } as unknown as ReadinessResult & { score: number };

  const detail = scanDetailResult('scan', result, null, new Map());

  expect(detail.checks.map((c) => [c.id, c.findingIds])).toEqual([
    ['sitemap', ['scan:1']],
  ]);
  expect(detail.findings.map((f) => [f.checkId, f.findingId])).toEqual([
    ['sitemap', 'scan:1'],
  ]);
});

// Fails if someone words a stored scan's checks by the current method instead
// of the one it was scored by: method 2 recorded an invalid catalog's address
// and not its fault, which the current method's sentence names, so the scan
// would not load.
it('words each check by the method its scan was scored by', () => {
  const result = {
    method: 2,
    scanKind: 'website',
    unscored: null,
    score: 40,
    layers: [],
    checks: [
      {
        id: 'ard-catalog',
        version: '1.0.0',
        status: 'failed' as const,
        earned: 0,
        points: 0,
        reasonCode: 'ard.invalid',
        details: { url: 'https://acme.test/.well-known/ard.json' },
        fixGain: null,
        findings: [],
      },
    ],
    findings: [],
    resources: {
      resources: [],
      observations: [],
      relationships: [],
      pageCoverage: { captured: 1, complete: 1, incomplete: 0, rendered: 0 },
    },
  } as unknown as ReadinessResult & { score: number };

  const detail = scanDetailResult('scan', result, null, new Map());

  expect(detail.checks.map((c) => c.detail)).toEqual([
    'The catalog at https://acme.test/.well-known/ard.json is not valid.',
  ]);
});
