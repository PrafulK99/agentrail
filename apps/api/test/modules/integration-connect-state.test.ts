import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  CONNECT_STATE_LIFETIME_MS,
  signConnectState,
  verifyConnectState,
} from '../../src/modules/integrations/connect-state.js';

// A callback is tied to the Admin, organization and workspace that started
// the connect: a state someone else
// started, edited, for another workspace or vendor, or older than ten minutes
// connects nothing.
const key = Buffer.alloc(32, 7);
const started = new Date('2026-10-19T10:00:00Z');
const acme = {
  orgId: 'org-acme',
  workspaceId: 'ws-acme-payments',
  userId: 'usr-priya',
  provider: 'slack',
} as const;
const state = signConnectState(acme, key, started);
const later = new Date(started.getTime() + 60_000);

function editPayload(original: string, change: Record<string, unknown>) {
  const [body, signature] = original.split('.');
  const payload = JSON.parse(
    Buffer.from(body ?? '', 'base64url').toString('utf8'),
  ) as Record<string, unknown>;
  const edited = Buffer.from(
    JSON.stringify({ ...payload, ...change }),
  ).toString('base64url');
  return `${edited}.${signature ?? ''}`;
}

/** A state signed with the right key over a body these tests choose. */
function signedBody(payload: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
}

describe('connect state', () => {
  // A state that names no page has the body every state had before the
  // return page existed. Fails if someone makes the page required: a link
  // opened just before a deploy would come back "expired".
  it('accepts the state its Admin started, inside ten minutes', () => {
    expect(verifyConnectState(state, key, { ...acme, now: later })).toEqual({
      kind: 'valid',
      returnTo: undefined,
    });
  });

  it.each([
    ['another organization', { ...acme, orgId: 'org-globex', now: later }],
    [
      'another workspace',
      { ...acme, workspaceId: 'ws-acme-identity', now: later },
    ],
    ['another person', { ...acme, userId: 'usr-mallory', now: later }],
    ['another vendor', { ...acme, provider: 'linear' as const, now: later }],
    [
      'an expired state',
      {
        ...acme,
        now: new Date(started.getTime() + CONNECT_STATE_LIFETIME_MS + 1),
      },
    ],
  ])('refuses %s', (_case, expected) => {
    expect(verifyConnectState(state, key, expected)).toEqual({
      kind: 'invalid',
    });
  });

  it('refuses a state whose organization was edited', () => {
    const forged = editPayload(state, { org: 'org-globex' });
    expect(
      verifyConnectState(forged, key, {
        ...acme,
        orgId: 'org-globex',
        now: later,
      }),
    ).toEqual({ kind: 'invalid' });
  });

  // Fails if someone drops the page from the signed body or from what
  // verifying it returns: the callback would land on its default page.
  it('hands back the page the connect link was asked to return to', () => {
    const toSetup = signConnectState(
      { ...acme, returnTo: '/journeys/setup' },
      key,
      started,
    );
    expect(verifyConnectState(toSetup, key, { ...acme, now: later })).toEqual({
      kind: 'valid',
      returnTo: '/journeys/setup',
    });
  });

  // Fails if someone loosens the signed field to any string: a state minted
  // with the key, by a bug or an old API, could send the browser anywhere.
  it('refuses a signed state naming a page outside the list', () => {
    const elsewhere = signedBody({
      org: acme.orgId,
      workspace: acme.workspaceId,
      user: acme.userId,
      provider: acme.provider,
      nonce: 'n',
      expires: later.getTime() + 60_000,
      returnTo: 'https://evil.example.com/',
    });
    expect(verifyConnectState(elsewhere, key, { ...acme, now: later })).toEqual(
      { kind: 'invalid' },
    );
  });

  it('refuses a state signed with another key', () => {
    expect(
      verifyConnectState(state, Buffer.alloc(32, 8), { ...acme, now: later }),
    ).toEqual({ kind: 'invalid' });
  });
});
