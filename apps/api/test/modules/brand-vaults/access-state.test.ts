import type { GettingInReport } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { accessStateOf } from '../../../src/modules/brand-vaults/attempts/access-state.js';
import type {
  GettingInRow,
  GettingInSurface,
} from '../../../src/modules/brand-vaults/attempts/getting-in-repository.js';
import type { GettingInRecord } from '../../../src/modules/brand-vaults/attempts/getting-in-task.js';

// Patchy: a beta waitlist; its web app is known from research. Grapecrux: an
// agency with a website and nothing to sign in to.
const ADDRESS = 'agentrail-dev+0195b2aa01@agentmail.to';
const PATCHY_APP: GettingInSurface = {
  id: '0195b2aa-0000-7000-8000-0000000000a1',
  kind: 'web_app',
  key: 'app.patchy.test/login',
  productKey: 'patchy-cloud',
  name: 'Patchy Cloud',
};

function row(
  id: string,
  endedAt: string | null,
  agent: Partial<GettingInReport> | null,
  where: Partial<GettingInRow> = {},
): GettingInRow {
  const result = agent?.result ?? (agent === null ? null : 'stopped');
  return {
    id,
    productKey: 'patchy-cloud',
    surface: 'web_app',
    startedAt: new Date('2026-11-20T09:00:00Z'),
    endedAt: endedAt === null ? null : new Date(endedAt),
    result: endedAt === null ? null : result,
    failureCause: null,
    report:
      agent === null
        ? null
        : {
            agent: {
              result: 'stopped',
              mode: null,
              stoppedReason: null,
              notMadeReason: null,
              stoppedBy: 'the product said so',
              signedIn: null,
              signUpUrl: null,
              signInUrl: null,
              method: null,
              steps: [],
              leftBehind: [],
              waitUntil: null,
              ...agent,
            },
          },
    ...where,
  };
}

function record(
  rows: GettingInRow[],
  surfaces = [PATCHY_APP],
  surfaceWithoutCredential = surfaces.length > 0,
): GettingInRecord {
  return {
    website: 'https://patchy.test',
    surfaces,
    credentials: [],
    rows,
    surfaceWithoutCredential,
  };
}

const WAITLIST = row('a1', '2026-11-20T10:00:00Z', {
  stoppedReason: 'invite_or_waitlist',
  stoppedBy: 'Join the beta waitlist',
});

describe('accessStateOf', () => {
  // Fails if someone drops the invitation/workspace address on network_blocked:
  // customers behind Clerk Protect or similar IP blocks need our workspace
  // address to create or invite the account.
  it('refuses network_blocked with stoppedBy and offers our workspace address', () => {
    const blocked = row('a1', '2026-11-27T10:22:00Z', {
      stoppedReason: 'network_blocked',
      stoppedBy: "Sign-ups from this network aren't allowed.",
    });
    expect(
      accessStateOf({
        record: record([blocked]),
        address: ADDRESS,
        dismissedAt: null,
      }),
    ).toMatchObject({
      state: 'refused',
      reason: 'network_blocked',
      stoppedBy: "Sign-ups from this network aren't allowed.",
      waysIn: ['share_login', 'invite_address'],
      inviteAddress: ADDRESS,
      showAsk: true,
    });
  });

  // Fails if someone drops the invitation for a waitlist: an invitation to
  // our address is the only way past one.
  it('refuses Patchy’s waitlist and offers the invitation', () => {
    expect(
      accessStateOf({
        record: record([WAITLIST]),
        address: ADDRESS,
        dismissedAt: null,
      }),
    ).toEqual({
      state: 'refused',
      reason: 'invite_or_waitlist',
      stoppedBy: 'Join the beta waitlist',
      surface: {
        id: PATCHY_APP.id,
        kind: 'web_app',
        name: 'Patchy Cloud',
        host: 'app.patchy.test',
      },
      waysIn: ['share_login', 'invite_address'],
      inviteAddress: ADDRESS,
      showAsk: true,
    });
  });

  // A late mail is not a refusal. Fails if someone reads the workspace's
  // first unanswered confirmation as refused: the next getting in reads it.
  it('keeps trying after the first mail_not_arrived, and refuses the second', () => {
    const first = row('a1', '2026-11-20T10:00:00Z', {
      stoppedReason: 'mail_not_arrived',
      stoppedBy: 'Check your inbox',
    });
    expect(
      accessStateOf({
        record: record([first]),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('still_trying');
    const second = row('a2', '2026-11-20T11:00:00Z', {
      stoppedReason: 'mail_not_arrived',
      stoppedBy: 'Check your inbox',
    });
    expect(
      accessStateOf({
        record: record([second, first]),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('refused');
  });

  // Fails if someone shows the customer a product's "try again later".
  it('keeps trying after rate_limited', () => {
    const limited = row('a1', '2026-11-20T10:00:00Z', {
      stoppedReason: 'rate_limited',
      stoppedBy: 'Too many attempts',
    });
    expect(
      accessStateOf({
        record: record([limited]),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('still_trying');
  });

  // Prod, 2026-11-22: the Access page said "Still trying" for hours after
  // the attempt ended "The sandbox stopped without reporting an end.", and
  // nothing would try again. Fails if someone reads a failure of ours as
  // still trying again, or an unended row as one we could not check.
  it('could not check after a failure of ours, and keeps trying while a row is unended', () => {
    const ours = row('a1', '2026-11-20T09:11:52Z', null, {
      failureCause: 'The sandbox stopped without reporting an end.',
    });
    expect(
      accessStateOf({
        record: record([ours]),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('could_not_check');
    const again = row('a2', null, null);
    expect(
      accessStateOf({
        record: record([again, ours]),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('still_trying');
  });

  // Fails if someone shows the ask again after a dismissal when nothing was
  // refused since, or never again after a new refusal.
  it('shows the ask again only after a refusal newer than the dismissal', () => {
    const after = (dismissedAt: string) =>
      accessStateOf({
        record: record([WAITLIST]),
        address: ADDRESS,
        dismissedAt: new Date(dismissedAt),
      }).showAsk;
    expect(after('2026-11-20T10:30:00Z')).toBe(false);
    expect(after('2026-11-20T09:30:00Z')).toBe(true);
  });

  // Grapecrux: fails if someone shows a refusal to a company with nothing to
  // sign in to, or hides one when a surface still takes a credential.
  it('reads no_sign_up as not needed only while no surface takes a credential', () => {
    const none = row(
      'a1',
      '2026-11-19T10:00:00Z',
      { result: 'not_made', notMadeReason: 'no_sign_up', stoppedBy: null },
      { surface: 'website', productKey: null },
    );
    expect(
      accessStateOf({
        record: record([none], []),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('not_needed');
    expect(
      accessStateOf({
        record: record([none]),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('refused');
    // An API sold through sales: no web app, an API with no key.
    expect(
      accessStateOf({
        record: record([none], [], true),
        address: ADDRESS,
        dismissedAt: null,
      }).state,
    ).toBe('refused');
  });
});
