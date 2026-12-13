import { describe, expect, it } from 'vitest';

import {
  canFinalizeRecovery,
  permitsMembershipRecovery,
  type InvitationFinalizationFacts,
  type MembershipRecoveryContextFacts,
  type RecoveryFinalizationSnapshot,
} from '../../src/modules/auth-sync-operations/recovery-finalization-policy.js';

const activeOrg = { status: 'active', externalAuthId: 'org_ext' } as const;
const disabledOrg = { status: 'disabled', externalAuthId: 'org_ext' } as const;

const invitation = (
  overrides: Partial<InvitationFinalizationFacts> = {},
): InvitationFinalizationFacts => ({
  id: 'inv-1',
  status: 'pending',
  externalAuthId: 'inv_ext',
  expiresAt: new Date('2026-09-01T00:00:00.000Z'),
  supersedesInvitationId: null,
  email: 'person@example.com',
  role: 'member',
  ...overrides,
});

describe('canFinalizeRecovery: user disable', () => {
  const snapshot = (
    overrides: Partial<
      Extract<RecoveryFinalizationSnapshot, { kind: 'user_disable' }>
    > = {},
  ): RecoveryFinalizationSnapshot => ({
    kind: 'user_disable',
    orgId: null,
    resourceType: 'user',
    initiatorType: 'support',
    user: { status: 'disabled' },
    ...overrides,
  });

  it.each([
    ['support initiator on a disabled user', {}, true],
    ['user row absent', { user: null }, false],
    ['user not disabled', { user: { status: 'active' } }, false],
    ['scoped to an organization', { orgId: 'org-1' }, false],
    ['wrong resource type', { resourceType: 'membership' as const }, false],
    ['non-support initiator', { initiatorType: 'user' as const }, false],
    ['system initiator', { initiatorType: 'system' as const }, false],
  ])('%s -> %s', (_name, overrides, expected) => {
    expect(canFinalizeRecovery(snapshot(overrides))).toBe(expected);
  });
});

describe('canFinalizeRecovery: organization', () => {
  const snapshot = (
    overrides: Partial<
      Extract<RecoveryFinalizationSnapshot, { kind: 'organization' }>
    > = {},
  ): RecoveryFinalizationSnapshot => ({
    kind: 'organization',
    action: 'organization_setup',
    resourceType: 'organization',
    resourceIsTheOrganization: true,
    organization: { status: 'pending_setup', externalAuthId: null },
    ...overrides,
  });

  it.each([
    ['setup while pending_setup', {}, true],
    [
      'setup once already active',
      { organization: { status: 'active', externalAuthId: 'org_ext' } },
      false,
    ],
    [
      'rename on an active provisioned organization',
      { action: 'organization_rename' as const, organization: activeOrg },
      true,
    ],
    [
      'rename without a provider id',
      {
        action: 'organization_rename' as const,
        organization: { status: 'active', externalAuthId: null },
      },
      false,
    ],
    [
      'rename while pending_setup',
      {
        action: 'organization_rename' as const,
        organization: { status: 'pending_setup', externalAuthId: 'org_ext' },
      },
      false,
    ],
    ['organization row absent', { organization: null }, false],
    ['wrong resource type', { resourceType: 'membership' as const }, false],
    [
      'resource is not the organization',
      { resourceIsTheOrganization: false },
      false,
    ],
  ])('%s -> %s', (_name, overrides, expected) => {
    expect(canFinalizeRecovery(snapshot(overrides))).toBe(expected);
  });
});

describe('canFinalizeRecovery: membership', () => {
  const snapshot = (
    overrides: Partial<
      Extract<RecoveryFinalizationSnapshot, { kind: 'membership' }>
    > = {},
  ): RecoveryFinalizationSnapshot => ({
    kind: 'membership',
    action: 'membership_activate',
    resourceType: 'membership',
    organization: activeOrg,
    membership: {
      status: 'active',
      role: 'member',
      externalAuthId: 'mem_ext',
    },
    ...overrides,
  });

  it.each([
    ['activate an active membership', {}, true],
    [
      'activate an inactive membership',
      {
        membership: {
          status: 'inactive',
          role: 'member',
          externalAuthId: 'mem_ext',
        },
      },
      false,
    ],
    [
      'promote an active member',
      { action: 'membership_promote' as const },
      true,
    ],
    [
      'promote someone already an admin',
      {
        action: 'membership_promote' as const,
        membership: {
          status: 'active',
          role: 'admin',
          externalAuthId: 'mem_ext',
        },
      },
      false,
    ],
    ['demote an active member', { action: 'membership_demote' as const }, true],
    [
      'deactivate once inactive',
      {
        action: 'membership_deactivate' as const,
        membership: {
          status: 'inactive',
          role: 'member',
          externalAuthId: 'mem_ext',
        },
      },
      true,
    ],
    [
      'deactivate while still active',
      { action: 'membership_deactivate' as const },
      false,
    ],
    ['membership row absent', { membership: null }, false],
    [
      'membership without a provider id',
      {
        membership: { status: 'active', role: 'member', externalAuthId: null },
      },
      false,
    ],
    [
      'organization without a provider id',
      { organization: { status: 'active', externalAuthId: null } },
      false,
    ],
    ['organization row absent', { organization: null }, false],
    ['wrong resource type', { resourceType: 'invitation' as const }, false],
    [
      'activate under a disabled organization',
      { organization: disabledOrg },
      false,
    ],
  ])('%s -> %s', (_name, overrides, expected) => {
    expect(canFinalizeRecovery(snapshot(overrides))).toBe(expected);
  });

  // The retained-final-admin exception: a disabled organization keeps its last
  // admin, so the demotion or deactivation that would have removed them still
  // finalizes even though the organization is no longer active.
  it.each([
    ['demote', 'membership_demote' as const],
    ['deactivate', 'membership_deactivate' as const],
  ])('%s finalizes for the retained final admin', (_name, action) => {
    expect(
      canFinalizeRecovery(
        snapshot({
          action,
          organization: disabledOrg,
          membership: {
            status: 'active',
            role: 'admin',
            externalAuthId: 'mem_ext',
          },
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ['a member rather than an admin', 'member', 'active'],
    ['an inactive admin', 'admin', 'inactive'],
  ])('does not extend the exception to %s', (_name, role, status) => {
    expect(
      canFinalizeRecovery(
        snapshot({
          action: 'membership_demote',
          organization: disabledOrg,
          membership: { status, role, externalAuthId: 'mem_ext' },
        }),
      ),
    ).toBe(false);
  });
});

describe('canFinalizeRecovery: invitation', () => {
  const snapshot = (
    overrides: Partial<
      Extract<RecoveryFinalizationSnapshot, { kind: 'invitation' }>
    > = {},
  ): RecoveryFinalizationSnapshot => ({
    kind: 'invitation',
    action: 'invitation_accept',
    resourceType: 'invitation',
    organization: activeOrg,
    invitation: invitation(),
    ...overrides,
  });

  it.each([
    ['accept a pending invitation', {}, true],
    [
      'accept a revoked invitation',
      { invitation: invitation({ status: 'revoked' }) },
      false,
    ],
    [
      'issue an unprovisioned invitation',
      {
        action: 'invitation_issue' as const,
        invitation: invitation({
          status: 'issuing',
          externalAuthId: null,
          expiresAt: null,
        }),
      },
      true,
    ],
    [
      'issue when it already supersedes another',
      {
        action: 'invitation_issue' as const,
        invitation: invitation({
          status: 'issuing',
          externalAuthId: null,
          expiresAt: null,
          supersedesInvitationId: 'inv-0',
        }),
      },
      false,
    ],
    [
      'issue when the provider already holds it',
      {
        action: 'invitation_issue' as const,
        invitation: invitation({ status: 'issuing', expiresAt: null }),
      },
      false,
    ],
    [
      'decline a declined invitation',
      {
        action: 'invitation_decline' as const,
        invitation: invitation({ status: 'declined' }),
      },
      true,
    ],
    [
      'revoke a revoked invitation',
      {
        action: 'invitation_revoke' as const,
        invitation: invitation({ status: 'revoked' }),
      },
      true,
    ],
    [
      'accept without a provider id',
      { invitation: invitation({ externalAuthId: null }) },
      false,
    ],
    [
      'accept without an expiry',
      { invitation: invitation({ expiresAt: null }) },
      false,
    ],
    [
      'decline without an expiry',
      {
        action: 'invitation_decline' as const,
        invitation: invitation({ status: 'declined', expiresAt: null }),
      },
      false,
    ],
    [
      'revoke without an expiry',
      {
        action: 'invitation_revoke' as const,
        invitation: invitation({ status: 'revoked', expiresAt: null }),
      },
      false,
    ],
    [
      'decline without a provider id',
      {
        action: 'invitation_decline' as const,
        invitation: invitation({ status: 'declined', externalAuthId: null }),
      },
      false,
    ],
    ['invitation row absent', { invitation: null }, false],
    ['organization row absent', { organization: null }, false],
    [
      'organization no longer active',
      { organization: { status: 'disabled', externalAuthId: 'org_ext' } },
      false,
    ],
    [
      'organization without a provider id',
      { organization: { status: 'active', externalAuthId: null } },
      false,
    ],
    ['wrong resource type', { resourceType: 'membership' as const }, false],
  ])('%s -> %s', (_name, overrides, expected) => {
    expect(canFinalizeRecovery(snapshot(overrides))).toBe(expected);
  });
});

describe('canFinalizeRecovery: invitation resend', () => {
  const predecessor = invitation({
    id: 'inv-old',
    status: 'revoked',
    externalAuthId: 'inv_ext',
  });
  const successor = invitation({
    id: 'inv-new',
    status: 'issuing',
    externalAuthId: null,
    expiresAt: null,
    supersedesInvitationId: 'inv-old',
  });

  const snapshot = (
    overrides: Partial<
      Extract<RecoveryFinalizationSnapshot, { kind: 'invitation_resend' }>
    > = {},
  ): RecoveryFinalizationSnapshot => ({
    kind: 'invitation_resend',
    resourceType: 'invitation',
    organization: activeOrg,
    predecessor,
    successor,
    ...overrides,
  });

  it.each([
    ['a revoked predecessor and an issuing successor', {}, true],
    ['successor missing', { successor: null }, false],
    ['predecessor missing', { predecessor: null }, false],
    [
      'successor points at a different predecessor',
      { successor: { ...successor, supersedesInvitationId: 'inv-other' } },
      false,
    ],
    [
      'successor changes the invited address',
      { successor: { ...successor, email: 'someone-else@example.com' } },
      false,
    ],
    [
      'successor changes the granted role',
      { successor: { ...successor, role: 'admin' } },
      false,
    ],
    [
      'predecessor not yet revoked',
      { predecessor: { ...predecessor, status: 'pending' } },
      false,
    ],
    [
      'predecessor never reached the provider',
      { predecessor: { ...predecessor, externalAuthId: null } },
      false,
    ],
    [
      'successor already provisioned',
      { successor: { ...successor, externalAuthId: 'inv_ext_new' } },
      false,
    ],
    [
      'predecessor never carried an expiry',
      { predecessor: { ...predecessor, expiresAt: null } },
      false,
    ],
    [
      'successor already carries an expiry',
      {
        successor: {
          ...successor,
          expiresAt: new Date('2026-09-01T00:00:00.000Z'),
        },
      },
      false,
    ],
    [
      'organization no longer active',
      { organization: { status: 'disabled', externalAuthId: 'org_ext' } },
      false,
    ],
    [
      'organization without a provider id',
      { organization: { status: 'active', externalAuthId: null } },
      false,
    ],
    ['organization row absent', { organization: null }, false],
    ['wrong resource type', { resourceType: 'membership' as const }, false],
  ])('%s -> %s', (_name, overrides, expected) => {
    expect(canFinalizeRecovery(snapshot(overrides))).toBe(expected);
  });
});

describe('permitsMembershipRecovery', () => {
  const context = (
    overrides: Partial<MembershipRecoveryContextFacts> = {},
  ): MembershipRecoveryContextFacts => ({
    externalOrgId: 'org_ext',
    organizationStatus: 'active',
    status: 'active',
    role: 'member',
    ...overrides,
  });

  it.each([
    ['activate an active membership', 'membership_activate' as const, {}, true],
    [
      'activate an inactive membership',
      'membership_activate' as const,
      { status: 'inactive' },
      false,
    ],
    ['promote an active member', 'membership_promote' as const, {}, true],
    [
      'promote an inactive member',
      'membership_promote' as const,
      { status: 'inactive' },
      false,
    ],
    ['demote an active member', 'membership_demote' as const, {}, true],
    [
      'demote an admin under an active organization',
      'membership_demote' as const,
      { role: 'admin' },
      false,
    ],
    [
      'deactivate once inactive',
      'membership_deactivate' as const,
      { status: 'inactive' },
      true,
    ],
    [
      'deactivate while still active',
      'membership_deactivate' as const,
      {},
      false,
    ],
    [
      'organization not provisioned',
      'membership_activate' as const,
      { externalOrgId: null },
      false,
    ],
    [
      'organization not active',
      'membership_activate' as const,
      { organizationStatus: 'disabled' },
      false,
    ],
  ])('%s -> %s', (_name, action, overrides, expected) => {
    expect(permitsMembershipRecovery(action, context(overrides))).toBe(
      expected,
    );
  });

  it('returns false without a context', () => {
    expect(permitsMembershipRecovery('membership_activate', null)).toBe(false);
  });

  it.each([
    ['demote', 'membership_demote' as const],
    ['deactivate', 'membership_deactivate' as const],
  ])('permits %s for the retained final admin', (_name, action) => {
    expect(
      permitsMembershipRecovery(
        action,
        context({ organizationStatus: 'disabled', role: 'admin' }),
      ),
    ).toBe(true);
  });

  it.each([
    ['activate', 'membership_activate' as const],
    ['promote', 'membership_promote' as const],
  ])('does not extend the exception to %s', (_name, action) => {
    expect(
      permitsMembershipRecovery(
        action,
        context({ organizationStatus: 'disabled', role: 'admin' }),
      ),
    ).toBe(false);
  });
});
