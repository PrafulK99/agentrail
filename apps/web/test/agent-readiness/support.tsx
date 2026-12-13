import type {
  AgentReadinessScanCheck,
  AgentReadinessScanDetail,
  AgentReadinessScanView,
  AgentReadinessSettings,
} from '@agentrail/contracts';

// What the readiness screens' tests share: scans and a scored result shaped
// as the API sends them.

export const WORKSPACE = '00000000-0000-4000-8000-000000000001';
export const FINISHED = '11111111-1111-4111-8111-111111111111';
export const FAILED = '22222222-2222-4222-8222-222222222222';
export const RUNNING = '33333333-3333-4333-8333-333333333333';
export const OLDER = '44444444-4444-4444-8444-444444444444';

export function scan(
  id: string,
  overrides: Partial<AgentReadinessScanView> = {},
): AgentReadinessScanView {
  return {
    id,
    state: 'ended',
    ending: 'finished',
    endingCause: 'the collector ended by itself',
    trigger: 'scheduled',
    score: 72,
    grade: 'B',
    coverage: 'done',
    surfaces: [{ id: 'website', kind: 'website', url: 'https://acme.test/' }],
    createdAt: '2026-10-02T09:00:00.000Z',
    claimedAt: '2026-10-02T09:00:05.000Z',
    endedAt: '2026-10-02T09:10:05.000Z',
    ...overrides,
  };
}

export const settings: AgentReadinessSettings = {
  enabled: true,
  intervalDays: 7,
  websiteUrl: 'https://acme.test/',
  urls: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      kind: 'docs',
      url: 'https://docs.acme.test/',
    },
  ],
};

const fix = (name: string) => [
  {
    steps: `Fix ${name}.`,
    reference: 'https://example.test/spec',
    caveat: 'Only the public surface.',
  },
];

type CheckStatus = AgentReadinessScanCheck['status'];
// What a check of 2 points earns, and would add to the score, by its status.
const earned: Record<CheckStatus, number> = {
  passed: 2,
  warning: 1,
  failed: 0,
  not_applicable: 0,
  couldnt_check: 0,
};
const fixGain: Record<CheckStatus, number | null> = {
  passed: null,
  warning: 1,
  failed: 3,
  not_applicable: null,
  couldnt_check: null,
};

export const check = (
  id: string,
  name: string,
  status: CheckStatus,
  detail: string,
  overrides: Partial<AgentReadinessScanCheck> = {},
): AgentReadinessScanCheck => ({
  id,
  name,
  layer: 'access',
  tier: 'required',
  label: null,
  bonus: false,
  whatWeChecked: `We look at ${name}.`,
  status,
  earned: earned[status],
  points: 2,
  fixGain: fixGain[status],
  detail,
  fix: fix(name),
  findingIds: [],
  ...overrides,
});

const family = (id: string, name: string) => ({ id, name, fix: fix(name) });

const finding = (
  index: number,
  checkId: string,
  outcome: 'pass' | 'fail' | 'unverified' | 'not_applicable',
) => ({
  findingId: `${FINISHED}:${String(index)}`,
  checkId,
  checkVersion: '1.0.0',
  resourceId: `resource-${String(index)}`,
  resourceUrl: `https://acme.test/${String(index)}`,
  surfaceIds: ['website'],
  outcome,
  reasonCode: `${checkId}.${outcome}`,
  evidenceIds: [`evidence-${String(index)}`],
  assertions: [
    {
      id: 'document',
      outcome,
      reasonCode: `${checkId}.${outcome}`,
      evidenceIds: [`evidence-${String(index)}`],
    },
  ],
});

/** The one-line summary of the finished scan, as GPT-6 Luna wrote one. */
export const SUMMARY =
  'The site is strongest in agent discovery, with an AI crawler policy in robots.txt, but misses checks for schema type breadth and content without JavaScript.';

export const detail: AgentReadinessScanDetail = {
  scan: scan(FINISHED),
  result: {
    method: 2,
    scanKind: 'website',
    score: 72,
    grade: 'B',
    summary: SUMMARY,
    layers: [
      { id: 'discovery', weight: 20, score: 19, earned: 16, possible: 17 },
      { id: 'access', weight: 30, score: 22, earned: 44, possible: 59 },
      { id: 'usability', weight: 40, score: 27, earned: 56, possible: 82 },
      { id: 'payments', weight: 10, score: null, earned: 0, possible: 0 },
    ],
    checks: [
      check(
        'llms-txt-formatting',
        'llms.txt formatting',
        'failed',
        'No llms.txt at the site root.',
      ),
      check(
        'llms-txt-links',
        'llms.txt links',
        'warning',
        'Some llms.txt links point at pages that do not answer.',
      ),
      check(
        'openapi-spec',
        'OpenAPI spec published',
        'not_applicable',
        'No API to check.',
      ),
      check(
        'agent-auth-discovery-metadata',
        'Agent auth discovery metadata',
        'couldnt_check',
        'The scan did not reach what this check reads.',
      ),
    ],
    otherChecks: [
      family('foundation.llms', 'llms.txt'),
      family('foundation.http', 'Agents can get in'),
    ],
    findings: [
      finding(0, 'foundation.llms', 'fail'),
      finding(1, 'foundation.http', 'pass'),
      finding(2, 'foundation.llms', 'fail'),
    ],
    pageCoverage: {
      captured: 3,
      found: 3,
      complete: 3,
      incomplete: 0,
      rendered: 3,
    },
  },
};
