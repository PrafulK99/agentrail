import {
  storedBrowserStateSchema,
  testCredentialKindsFor,
  type BrandEntityKind,
  type BrowserState,
  type StoredBrowserState,
} from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  SimulationTestCredentialKind,
} from '@agentrail/db';

import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { decryptToken, encryptToken } from '../integrations/token-cipher.js';
import {
  findLiveBrowserState,
  insertCredential,
  lockLiveCredential,
  setBrowserState,
  softDeleteCredential,
  takeCredentialId,
  updateLiveCredential,
  type CredentialValues,
} from './repository.js';

/**
 * The credentials brand discovery makes: a login or key
 * a getting-in or keys attempt saved with the workspace's address, and the
 * signed-in browser state kept beside a login. Each function takes the
 * caller's transaction, so the caller can resolve the surface in the same
 * one; every read and write carries both scope predicates.
 */

const SYSTEM_ATTRIBUTION = {
  caller: { type: 'system', ref: 'brand-discovery' },
  authorityUserId: null,
  authenticationMode: 'system',
} as const;

const TEST_CREDENTIAL_STORED = 'simulation.test_credential_stored';
const TEST_CREDENTIAL_REPLACED = 'simulation.test_credential_replaced';
const TEST_CREDENTIAL_DELETED = 'simulation.test_credential_deleted';
const TEST_CREDENTIAL_RESOURCE = 'simulation_test_credential';

/** The kinds that are a login: they keep a sign-in page and a browser state. */
const LOGIN_KINDS: readonly SimulationTestCredentialKind[] = [
  'login',
  'emailed_code',
];

interface AttemptScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

export type AttemptCredentialSave =
  | { readonly kind: 'saved' }
  /** A person's credential holds the surface: theirs wins, nothing written. */
  | { readonly kind: 'held_by_customer' }
  /** The surface does not take this kind; the kinds it does take. */
  | {
      readonly kind: 'kind_refused';
      readonly allowed: readonly SimulationTestCredentialKind[];
    };

/**
 * "Save credential" from an attempt, on a surface the caller resolved in the
 * same transaction. A person's live row is never touched; our own is
 * replaced in place and named after this attempt, its browser state kept
 * only when the login and the kind are the same.
 */
export async function saveCredentialFromAttempt(
  tx: DatabaseExecutor,
  tokenKey: Buffer,
  input: AttemptScope & {
    readonly attemptId: string;
    readonly surfaceEntityId: string;
    readonly surfaceKind: BrandEntityKind;
    readonly credential: {
      readonly kind: SimulationTestCredentialKind;
      readonly login: string | null;
      readonly secret: string | null;
      readonly signInUrl: string | null;
    };
    readonly now: Date;
    readonly audits?: BulkAuditWriter;
  },
): Promise<AttemptCredentialSave> {
  const allowed = testCredentialKindsFor(input.surfaceKind);
  if (!allowed.includes(input.credential.kind))
    return { kind: 'kind_refused', allowed };
  const where = {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    surfaceEntityId: input.surfaceEntityId,
  };
  const live = await lockLiveCredential(tx, where);
  if (live !== undefined && live.made_in_attempt_id === null)
    return { kind: 'held_by_customer' };
  const id = live?.id ?? (await takeCredentialId(tx));
  const values: CredentialValues = {
    kind: input.credential.kind,
    secret:
      input.credential.secret === null
        ? null
        : encryptToken(input.credential.secret, tokenKey, id),
    login: input.credential.login,
    signInUrl: input.credential.signInUrl,
  };
  const maker = { madeInAttemptId: input.attemptId };
  if (live === undefined)
    await insertCredential(tx, { ...where, id, values, maker, now: input.now });
  else
    await updateLiveCredential(tx, {
      ...where,
      id,
      values,
      maker,
      keepBrowserState:
        live.login === values.login && live.kind === values.kind,
      now: input.now,
    });
  await (input.audits ?? auditWriter).append(tx, {
    orgId: input.orgId,
    attribution: SYSTEM_ATTRIBUTION,
    action:
      live === undefined ? TEST_CREDENTIAL_STORED : TEST_CREDENTIAL_REPLACED,
    resourceType: TEST_CREDENTIAL_RESOURCE,
    resourceId: id,
    metadata: {
      workspaceId: input.workspaceId,
      surfaceEntityId: input.surfaceEntityId,
      kind: values.kind,
      attemptId: input.attemptId,
    },
    correlationId: null,
  });
  return { kind: 'saved' };
}

/**
 * The recorder's state save, after a getting in ended done. Stored only on
 * the login the attempt signed in with: one this attempt saved, or one that
 * no write has replaced since the attempt started (a person replacing it
 * moves `updated_at`; a run clearing a stale state does not, interface
 * decision). Anything else is `login_changed`, and nothing is written.
 */
export async function saveBrowserStateFromAttempt(
  tx: DatabaseExecutor,
  tokenKey: Buffer,
  input: AttemptScope & {
    readonly attemptId: string;
    /** The attempt's start, as stamped when its sandbox started. */
    readonly attemptStartedAt: Date;
    readonly surfaceEntityId: string;
    readonly state: BrowserState;
    readonly now: Date;
  },
): Promise<'stored' | 'login_changed'> {
  const live = await lockLiveCredential(tx, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    surfaceEntityId: input.surfaceEntityId,
  });
  if (
    live === undefined ||
    !LOGIN_KINDS.includes(live.kind) ||
    (live.made_in_attempt_id !== input.attemptId &&
      live.updated_at > input.attemptStartedAt)
  )
    return 'login_changed';
  const stored: StoredBrowserState = {
    ...input.state,
    savedAt: input.now.toISOString(),
  };
  await setBrowserState(tx, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    id: live.id,
    browserState: encryptToken(JSON.stringify(stored), tokenKey, live.id),
    now: input.now,
  });
  return 'stored';
}

/**
 * Our account is gone (`account_gone`): the login we made on the surface is
 * soft-deleted, so runs stop being handed it and the next getting in signs up
 * afresh. A person's login is never deleted by an attempt.
 */
export async function deleteLoginFromAttempt(
  tx: DatabaseExecutor,
  input: AttemptScope & {
    readonly attemptId: string;
    readonly surfaceEntityId: string;
    readonly now: Date;
    readonly audits?: BulkAuditWriter;
  },
): Promise<void> {
  const live = await lockLiveCredential(tx, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    surfaceEntityId: input.surfaceEntityId,
  });
  if (live === undefined || live.made_in_attempt_id === null) return;
  await softDeleteCredential(tx, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    id: live.id,
    fields: buildSoftDelete({ deletedBy: null, now: input.now }),
  });
  await (input.audits ?? auditWriter).append(tx, {
    orgId: input.orgId,
    attribution: SYSTEM_ATTRIBUTION,
    action: TEST_CREDENTIAL_DELETED,
    resourceType: TEST_CREDENTIAL_RESOURCE,
    resourceId: live.id,
    metadata: {
      workspaceId: input.workspaceId,
      surfaceEntityId: input.surfaceEntityId,
      attemptId: input.attemptId,
    },
    correlationId: null,
  });
}

/**
 * The keys an attempt saved that are not keys (a keys attempt that ended
 * `short_lived_token`: its saved credential expires within the hour) are
 * soft-deleted, so no later attempt is handed them and the surface does not
 * read as holding a key. Only credentials this attempt made; a person's
 * never.
 */
export async function deleteKeysFromAttempt(
  tx: DatabaseExecutor,
  input: AttemptScope & {
    readonly attemptId: string;
    readonly now: Date;
    readonly audits?: BulkAuditWriter;
  },
): Promise<void> {
  const made = await tx
    .selectFrom('simulation_test_credentials')
    .select(['id', 'surface_entity_id'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('made_in_attempt_id', '=', input.attemptId)
    .where('kind', '=', 'api_key')
    .where('deleted_at', 'is', null)
    .execute();
  for (const credential of made) {
    // eslint-disable-next-line no-await-in-loop -- one transaction, a few rows
    await softDeleteCredential(tx, {
      orgId: input.orgId,
      workspaceId: input.workspaceId,
      id: credential.id,
      fields: buildSoftDelete({ deletedBy: null, now: input.now }),
    });
    // eslint-disable-next-line no-await-in-loop
    await (input.audits ?? auditWriter).append(tx, {
      orgId: input.orgId,
      attribution: SYSTEM_ATTRIBUTION,
      action: TEST_CREDENTIAL_DELETED,
      resourceType: TEST_CREDENTIAL_RESOURCE,
      resourceId: credential.id,
      metadata: {
        workspaceId: input.workspaceId,
        surfaceEntityId: credential.surface_entity_id,
        attemptId: input.attemptId,
      },
      correlationId: null,
    });
  }
}

/**
 * The surface's stored signed-in browser state, decrypted: read by the task
 * builder inside the attempt's start step and by a run's setup (S1), never
 * returned from either. Undefined when the surface has no live login or no
 * state.
 */
export async function readBrowserState(
  executor: DatabaseExecutor,
  tokenKey: Buffer,
  scope: AttemptScope & { readonly surfaceEntityId: string },
): Promise<StoredBrowserState | undefined> {
  const row = await findLiveBrowserState(executor, scope);
  if (row === undefined || row.browser_state === null) return undefined;
  return storedBrowserStateSchema.parse(
    JSON.parse(decryptToken(row.browser_state, tokenKey, row.id)),
  );
}
