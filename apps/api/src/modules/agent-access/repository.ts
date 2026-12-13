import type { ConnectedAppInterface, DatabaseExecutor } from '@agentrail/db';

import type { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';

export function findOrganizationAgentAccess(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select(['agent_access_enabled'])
    .where('id', '=', orgId)
    .executeTakeFirstOrThrow();
}

/** Locks the organization's row; undefined when there is none. */
export function lockOrganizationAgentAccess(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select(['agent_access_enabled'])
    .where('id', '=', orgId)
    .forUpdate()
    .executeTakeFirst();
}

/** The caller already holds the organization's row lock. */
export function setOrganizationAgentAccess(
  executor: DatabaseExecutor,
  input: { orgId: string; enabled: boolean; now: Date },
) {
  return executor
    .updateTable('organizations')
    .set({ agent_access_enabled: input.enabled, updated_at: input.now })
    .where('id', '=', input.orgId)
    .executeTakeFirstOrThrow();
}

export function findAuthorizationByConsent(
  executor: DatabaseExecutor,
  input: { orgId: string; consentRef: string },
) {
  return executor
    .selectFrom('connected_app_authorizations')
    .select(['id', 'deleted_at'])
    .where('org_id', '=', input.orgId)
    .where('consent_ref', '=', input.consentRef)
    .executeTakeFirst();
}

/** Undefined when another request recorded the same consent first. */
export function insertAuthorization(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    userId: string;
    consentRef: string;
    clientRef: string;
    appName: string | null;
    interface: ConnectedAppInterface;
    now: Date;
  },
) {
  return executor
    .insertInto('connected_app_authorizations')
    .values({
      org_id: input.orgId,
      user_id: input.userId,
      consent_ref: input.consentRef,
      client_ref: input.clientRef,
      app_name: input.appName,
      interface: input.interface,
      first_used_at: input.now,
      last_used_at: input.now,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'consent_ref']).doNothing(),
    )
    .returning(['id'])
    .executeTakeFirst();
}

/** Moves last use forward only when it is older than `staleBefore`. */
export function touchAuthorization(
  executor: DatabaseExecutor,
  input: { orgId: string; id: string; now: Date; staleBefore: Date },
) {
  return executor
    .updateTable('connected_app_authorizations')
    .set({ last_used_at: input.now, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .where('last_used_at', '<', input.staleBefore)
    .execute();
}

/**
 * A live authorization's page, oldest first. With `userId`, only that
 * person's: a Member sees their own.
 */
export function listAuthorizationsPage(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    userId?: string;
    cursor?: TimestampIdCursor;
    limit: number;
  },
) {
  let query = executor
    .selectFrom('connected_app_authorizations')
    .innerJoin('users', 'users.id', 'connected_app_authorizations.user_id')
    .select([
      'connected_app_authorizations.id',
      'connected_app_authorizations.app_name',
      'connected_app_authorizations.client_ref',
      'connected_app_authorizations.interface',
      'connected_app_authorizations.user_id',
      'connected_app_authorizations.first_used_at',
      'connected_app_authorizations.last_used_at',
      'connected_app_authorizations.created_at',
      'users.email',
    ])
    .where('connected_app_authorizations.org_id', '=', input.orgId)
    .where('connected_app_authorizations.deleted_at', 'is', null);
  if (input.userId !== undefined) {
    query = query.where(
      'connected_app_authorizations.user_id',
      '=',
      input.userId,
    );
  }
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression(
          'connected_app_authorizations.created_at',
          '>',
          cursor.createdAt,
        ),
        expression.and([
          expression(
            'connected_app_authorizations.created_at',
            '=',
            cursor.createdAt,
          ),
          expression('connected_app_authorizations.id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('connected_app_authorizations.created_at', 'asc')
    .orderBy('connected_app_authorizations.id', 'asc')
    .limit(input.limit)
    .execute();
}

export function lockLiveAuthorization(
  executor: DatabaseExecutor,
  input: { orgId: string; id: string },
) {
  return executor
    .selectFrom('connected_app_authorizations')
    .select(['id', 'user_id', 'client_ref', 'interface', 'consent_ref'])
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/** A live authorization by its consent, locked: the sign-in server ending it. */
export function lockLiveAuthorizationByConsent(
  executor: DatabaseExecutor,
  input: { orgId: string; consentRef: string },
) {
  return executor
    .selectFrom('connected_app_authorizations')
    .select(['id', 'user_id', 'client_ref', 'interface'])
    .where('org_id', '=', input.orgId)
    .where('consent_ref', '=', input.consentRef)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/** An active organization's own id, by its WorkOS id. */
export function findActiveOrganizationIdByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthOrgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select('id')
    .where('external_auth_id', '=', externalAuthOrgId)
    .where('status', '=', 'active')
    .executeTakeFirst();
}

/** Disconnecting is a soft delete of a live authorization. */
export function disconnectAuthorization(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    id: string;
    /** By a person, or null when the sign-in server ended it. */
    fields: ReturnType<typeof buildSoftDelete<string | null>>;
  },
) {
  return executor
    .updateTable('connected_app_authorizations')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.id)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
}
