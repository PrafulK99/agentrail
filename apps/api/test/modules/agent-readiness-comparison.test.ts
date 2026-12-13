import type {
  AgentReadinessFinding,
  ReadinessCheckResult,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { compareScans } from '../../src/modules/agent-readiness/comparison-policy.js';

const finding = (
  checkId: string,
  resourceId: string,
  outcome: AgentReadinessFinding['outcome'],
  checkVersion = '1.0.0',
): AgentReadinessFinding => ({
  checkId,
  checkVersion,
  resourceId,
  surfaceIds: ['website'],
  outcome,
  reasonCode: `${checkId}.${outcome}`,
  evidenceIds: [],
  assertions: [{ id: 'part', outcome, reasonCode: 'r', evidenceIds: [] }],
});
const SITE = 'https://acme.test/';
const NO_URLS = new Map<string, string | null>();
const NAMES = new Map([['foundation.llms', 'llms.txt']]);
const FAMILIES = new Set(['foundation.llms', 'foundation.http']);
/** Two scans scored by the same method, no check results of their own. */
const SCORED = { method: 2, score: 50, checks: [] };
const check = (
  id: string,
  status: ReadinessCheckResult['status'],
  earned: number,
): ReadinessCheckResult => ({
  id,
  version: '1.0.0',
  status,
  earned,
  points: 4,
  reasonCode: 'r',
  details: {},
  fixGain: null,
  findings: [],
});

describe('comparing two finished scans', () => {
  it.each([
    {
      row: 'a finding only in the later scan appeared',
      from: [],
      to: [finding('foundation.llms', '/llms.txt', 'fail')],
      expected: { appeared: 1, disappeared: 0, changed: 0, notCompared: 0 },
    },
    {
      row: 'a finding only in the earlier scan disappeared',
      from: [finding('foundation.llms', '/llms.txt', 'fail')],
      to: [],
      expected: { appeared: 0, disappeared: 1, changed: 0, notCompared: 0 },
    },
    {
      row: 'another outcome under the same check version changed',
      from: [finding('foundation.http', '/', 'fail')],
      to: [finding('foundation.http', '/', 'pass')],
      expected: { appeared: 0, disappeared: 0, changed: 1, notCompared: 0 },
    },
    {
      row: 'another check version is not compared',
      from: [finding('foundation.http', '/', 'fail', '1.0.0')],
      to: [finding('foundation.http', '/', 'pass', '2.0.0')],
      expected: { appeared: 0, disappeared: 0, changed: 0, notCompared: 1 },
    },
    {
      row: 'the same check on another resource is another finding',
      from: [finding('foundation.http', '/a', 'pass')],
      to: [finding('foundation.http', '/b', 'pass')],
      expected: { appeared: 1, disappeared: 1, changed: 0, notCompared: 0 },
    },
  ])('$row', ({ from, to, expected }) => {
    const result = compareScans(
      { ...SCORED, websiteUrl: SITE, findings: from, resourceUrls: NO_URLS },
      { ...SCORED, websiteUrl: SITE, findings: to, resourceUrls: NO_URLS },
      NAMES,
      FAMILIES,
    );
    expect({
      appeared: result.appeared.length,
      disappeared: result.disappeared.length,
      changed: result.changed.length,
      notCompared: result.notCompared.length,
    }).toEqual(expected);
  });

  it('says the targets differ when the website changed, and still compares', () => {
    const result = compareScans(
      {
        ...SCORED,
        websiteUrl: SITE,
        findings: [finding('foundation.http', '/', 'fail')],
        resourceUrls: NO_URLS,
      },
      {
        ...SCORED,
        websiteUrl: 'https://www.acme.test/',
        findings: [finding('foundation.http', '/', 'pass')],
        resourceUrls: NO_URLS,
      },
      NAMES,
      FAMILIES,
    );
    expect(result.targetsDiffer).toBe(true);
    expect(result.changed).toHaveLength(1);
  });

  it("names each row by the URL in the scan it was read from, and by its check's current name", () => {
    const result = compareScans(
      {
        ...SCORED,
        websiteUrl: SITE,
        findings: [finding('foundation.llms', 'gone', 'fail')],
        resourceUrls: new Map([['gone', 'https://acme.test/old']]),
      },
      {
        ...SCORED,
        websiteUrl: SITE,
        findings: [finding('foundation.llms', 'new', 'fail')],
        resourceUrls: new Map([['new', 'https://acme.test/new']]),
      },
      NAMES,
      FAMILIES,
    );
    expect(result.appeared[0]?.resourceUrl).toBe('https://acme.test/new');
    expect(result.disappeared[0]?.resourceUrl).toBe('https://acme.test/old');
    expect(result.appeared[0]?.checkName).toBe('llms.txt');
  });

  // Fails if someone keys findings by their stored resource id: a scan
  // stored before the readiness wire names were renamed would compare
  // against a later one as every DNS and browser finding gone and appeared.
  it('compares a DNS or browser finding stored under the old name with the same resource under the new one', () => {
    const page = (profile: string) =>
      JSON.stringify(['GET', 'https://acme.test/', profile, null]);
    const result = compareScans(
      {
        ...SCORED,
        websiteUrl: SITE,
        findings: [
          finding(
            'discovery.dns-aid',
            'argus-dns:v1:_index._agents.acme.test.?types=64',
            'fail',
          ),
          finding(
            'foundation.rendered',
            page('argus-cft-153.0.8010.36-linux64-v1'),
            'fail',
          ),
        ],
        resourceUrls: new Map([
          [page('argus-cft-153.0.8010.36-linux64-v1'), 'https://acme.test/'],
        ]),
      },
      {
        ...SCORED,
        websiteUrl: SITE,
        findings: [
          finding(
            'discovery.dns-aid',
            'agentrail-dns:v1:_index._agents.acme.test.?types=64',
            'pass',
          ),
          finding(
            'foundation.rendered',
            page('agentrail-cft-153.0.8010.36-linux64-v1'),
            'pass',
          ),
        ],
        resourceUrls: new Map([
          [
            page('agentrail-cft-153.0.8010.36-linux64-v1'),
            'https://acme.test/',
          ],
        ]),
      },
      NAMES,
      FAMILIES,
    );
    expect(result.appeared).toEqual([]);
    expect(result.disappeared).toEqual([]);
    expect(
      result.changed.map((c) => [c.checkId, c.resourceId, c.resourceUrl]),
    ).toEqual([
      [
        'discovery.dns-aid',
        'agentrail-dns:v1:_index._agents.acme.test.?types=64',
        null,
      ],
      [
        'foundation.rendered',
        page('agentrail-cft-153.0.8010.36-linux64-v1'),
        'https://acme.test/',
      ],
    ]);
  });

  // Fails if someone compares checks or check findings across methods: a
  // check scored by another method is not saying the same thing.
  it('compares only the earlier families when the methods differ, and says so', () => {
    const result = compareScans(
      {
        ...SCORED,
        method: 1,
        score: 61,
        checks: [check('json-ld', 'failed', 0)],
        websiteUrl: SITE,
        findings: [
          finding('json-ld', '/', 'fail'),
          finding('foundation.llms', '/llms.txt', 'fail'),
        ],
        resourceUrls: NO_URLS,
      },
      {
        ...SCORED,
        score: 74,
        checks: [check('json-ld', 'passed', 4)],
        websiteUrl: SITE,
        findings: [
          finding('json-ld', '/', 'pass'),
          finding('foundation.llms', '/llms.txt', 'pass'),
        ],
        resourceUrls: NO_URLS,
      },
      NAMES,
      FAMILIES,
    );
    expect(result).toMatchObject({
      methodsDiffer: true,
      fromScore: 61,
      toScore: 74,
      checkChanges: [],
    });
    expect(result.changed.map((c) => c.checkId)).toEqual(['foundation.llms']);
  });

  // Fails if someone stops listing a check whose status or points changed.
  it('lists each check whose status or earned points changed under one method', () => {
    const result = compareScans(
      {
        ...SCORED,
        checks: [check('json-ld', 'warning', 1), check('sitemap', 'passed', 4)],
        websiteUrl: SITE,
        findings: [],
        resourceUrls: NO_URLS,
      },
      {
        ...SCORED,
        checks: [check('json-ld', 'warning', 3), check('sitemap', 'passed', 4)],
        websiteUrl: SITE,
        findings: [],
        resourceUrls: NO_URLS,
      },
      NAMES,
      FAMILIES,
    );
    expect(result.checkChanges).toEqual([
      {
        checkId: 'json-ld',
        checkName: null,
        from: { status: 'warning', earned: 1 },
        to: { status: 'warning', earned: 3 },
      },
    ]);
  });

  // Fails if someone reports a check whose logic changed (another version)
  // as if the site had changed.
  it('lists no change for a check scored by another version of its logic', () => {
    const was = check('json-ld', 'warning', 1);
    const result = compareScans(
      {
        ...SCORED,
        checks: [was],
        websiteUrl: SITE,
        findings: [],
        resourceUrls: NO_URLS,
      },
      {
        ...SCORED,
        checks: [{ ...check('json-ld', 'passed', 4), version: '2.0.0' }],
        websiteUrl: SITE,
        findings: [],
        resourceUrls: NO_URLS,
      },
      NAMES,
      FAMILIES,
    );
    expect(result.checkChanges).toEqual([]);
  });
});
