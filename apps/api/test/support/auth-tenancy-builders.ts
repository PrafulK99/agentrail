import type { DatabaseExecutor } from '@agentrail/db';

import { insertWorkspaceTagVocabulary } from '../../src/modules/tags/workspace-seeding-repository.js';

let sequence = 0;

function nextValue(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

export function userBuilder(
  overrides: Partial<{
    externalAuthId: string;
    email: string;
    status: 'active' | 'disabled';
  }> = {},
) {
  const values = {
    external_auth_id: overrides.externalAuthId ?? nextValue('external-user'),
    email: overrides.email ?? `${nextValue('person')}@example.com`,
    status: overrides.status ?? ('active' as const),
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('users')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

export function organizationBuilder(input: {
  createdBy: string;
  externalAuthId?: string;
  name?: string;
  status?: 'pending_setup' | 'active' | 'disabled';
}) {
  const status = input.status ?? ('active' as const);
  const values = {
    created_by: input.createdBy,
    external_auth_id:
      status === 'pending_setup'
        ? null
        : (input.externalAuthId ?? nextValue('external-org')),
    name: input.name ?? nextValue('Organization'),
    status,
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('organizations')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

export function membershipBuilder(input: {
  orgId: string;
  userId: string;
  externalAuthId?: string;
  role?: 'admin' | 'member';
  status?: 'active' | 'inactive';
}) {
  const values = {
    external_auth_id: input.externalAuthId ?? nextValue('external-membership'),
    org_id: input.orgId,
    user_id: input.userId,
    role: input.role ?? ('admin' as const),
    status: input.status ?? ('active' as const),
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('organization_memberships')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

export function workspaceBuilder(input: {
  orgId: string;
  createdBy: string;
  name?: string;
  websiteUrl?: string;
  normalizedDomain?: string;
  ingestionKey?: string;
  deletedBy?: string;
  deletedAt?: Date;
}) {
  const domain = input.normalizedDomain ?? `${nextValue('site')}.example.com`;
  const values = {
    org_id: input.orgId,
    name: input.name ?? nextValue('Workspace'),
    website_url: input.websiteUrl ?? `https://${domain}`,
    normalized_domain: domain,
    ingestion_key: input.ingestionKey ?? nextValue('ingestion-key'),
    created_by: input.createdBy,
    deleted_at: input.deletedAt ?? null,
    deleted_by: input.deletedBy ?? null,
  };

  return {
    build: () => ({ ...values }),
    // Seeds the tag vocabulary the way workspace creation does, so a built
    // workspace is not a shape the application can never produce.
    insert: async (executor: DatabaseExecutor) => {
      const workspace = await executor
        .insertInto('workspaces')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow();
      await insertWorkspaceTagVocabulary(executor, {
        orgId: workspace.org_id,
        workspaceId: workspace.id,
        now: workspace.created_at,
      });
      return workspace;
    },
  };
}

export function invitationBuilder(input: {
  orgId: string;
  invitedBy: string;
  email?: string;
  externalAuthId?: string;
  role?: 'admin' | 'member';
  statusChangedAt?: Date;
}) {
  const statusChangedAt =
    input.statusChangedAt ?? new Date('2026-08-15T00:00:00.000Z');
  const values = {
    external_auth_id: input.externalAuthId ?? nextValue('external-invitation'),
    org_id: input.orgId,
    email: input.email ?? `${nextValue('invitee')}@example.com`,
    role: input.role ?? ('member' as const),
    status: 'pending' as const,
    invited_by: input.invitedBy,
    expires_at: new Date(statusChangedAt.getTime() + 14 * 24 * 60 * 60 * 1_000),
    status_changed_at: statusChangedAt,
    updated_at: statusChangedAt,
  };

  return {
    build: () => ({ ...values }),
    insert: (executor: DatabaseExecutor) =>
      executor
        .insertInto('organization_invitations')
        .values(values)
        .returningAll()
        .executeTakeFirstOrThrow(),
  };
}

export async function insertActiveOrganizationGraph(
  executor: DatabaseExecutor,
  options: {
    role?: 'admin' | 'member';
    userExternalAuthId?: string;
    userEmail?: string;
    orgExternalAuthId?: string;
  } = {},
) {
  const user = await userBuilder({
    ...(options.userExternalAuthId === undefined
      ? {}
      : { externalAuthId: options.userExternalAuthId }),
    ...(options.userEmail === undefined ? {} : { email: options.userEmail }),
  }).insert(executor);
  const organization = await organizationBuilder({
    createdBy: user.id,
    ...(options.orgExternalAuthId === undefined
      ? {}
      : { externalAuthId: options.orgExternalAuthId }),
  }).insert(executor);
  const membership = await membershipBuilder({
    orgId: organization.id,
    userId: user.id,
    ...(options.role === undefined ? {} : { role: options.role }),
  }).insert(executor);
  const workspace = await workspaceBuilder({
    orgId: organization.id,
    createdBy: user.id,
  }).insert(executor);

  return { user, organization, membership, workspace } as const;
}
