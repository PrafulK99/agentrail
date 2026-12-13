import { describe, expect, it } from 'vitest';

import {
  createPairings,
  journeyRunTruthPairingsSetting,
} from '../../src/plugins/journey-run-truth-pairings.js';

const ORG = '019a0000-0000-7000-8000-0000000000a1';
const WORKSPACE = '019a0000-0000-7000-8000-0000000000b1';
const CAPTURE = '019a0000-0000-7000-8000-0000000000b2';

const pairing = (over: Record<string, unknown> = {}) => ({
  runOrgId: ORG,
  runWorkspaceId: WORKSPACE,
  productKey: 'agentrail',
  captureOrgId: ORG,
  captureWorkspaceId: CAPTURE,
  hosts: ['api.agentrail.co'],
  since: '2026-11-15T00:00:00Z',
  ...over,
});

describe('the pairings setting', () => {
  /** This test fails if someone lets a malformed setting start the API. */
  it.each([
    ['text that is not JSON', 'not json'],
    ['an object rather than a list', JSON.stringify(pairing())],
    ['an empty list', '[]'],
    ['an id that is no UUID', JSON.stringify([pairing({ runOrgId: 'x' })])],
    ['no hosts', JSON.stringify([pairing({ hosts: [] })])],
    ['an upper-case host', JSON.stringify([pairing({ hosts: ['API.test'] })])],
    ['a bad time', JSON.stringify([pairing({ since: 'soon' })])],
    ['a field it does not know', JSON.stringify([pairing({ extra: 1 })])],
    ['one product twice', JSON.stringify([pairing(), pairing()])],
  ])('refuses %s, naming the setting', (_, text) => {
    const parsed = journeyRunTruthPairingsSetting.safeParse(text);

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain(
      'JOURNEY_RUN_TRUTH_PAIRINGS',
    );
  });

  it('turns a valid setting into pairings', () => {
    expect(
      journeyRunTruthPairingsSetting.parse(JSON.stringify([pairing()])),
    ).toEqual([
      {
        ...pairing(),
        hosts: new Set(['api.agentrail.co']),
        since: new Date('2026-11-15T00:00:00Z'),
      },
    ]);
  });
});

describe('finding a pairing', () => {
  const early = new Date('2026-11-01T00:00:00Z');
  const late = new Date('2026-11-20T00:00:00Z');
  const of = (productKey: string, since: Date) => ({
    runOrgId: ORG,
    runWorkspaceId: WORKSPACE,
    productKey,
    captureOrgId: ORG,
    captureWorkspaceId: CAPTURE,
    hosts: new Set(['a.test']),
    since,
  });
  const pairings = createPairings([of('b', late), of('a', early)]);

  it('names a workspace once, from its earliest pairing', () => {
    expect(pairings.workspaces).toEqual([
      { orgId: ORG, workspaceId: WORKSPACE, since: early },
    ]);
  });

  it('finds a pairing by workspace and product, and none for another', () => {
    expect(pairings.find(WORKSPACE, 'a')?.since).toBe(early);
    expect(pairings.find(WORKSPACE, 'c')).toBeUndefined();
    expect(pairings.find(WORKSPACE, null)).toBeUndefined();
    expect(pairings.find(CAPTURE, 'a')).toBeUndefined();
  });

  it('names a workspace only under its own organization', () => {
    expect(pairings.names(ORG, WORKSPACE)).toBe(true);
    expect(pairings.names(ORG, CAPTURE)).toBe(false);
    expect(pairings.names(WORKSPACE, WORKSPACE)).toBe(false);
  });
});
