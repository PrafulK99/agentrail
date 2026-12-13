import type { WakeRunner } from '../simulations/work-events.js';
import {
  storedBrowserStateSchema,
  testCredentialKindsFor,
  type PaginationQuery,
  type StoredBrowserState,
} from '@agentrail/contracts';
import {
  isPostgresDriverError,
  type DatabaseExecutor,
  type DatabaseRuntime,
  type SimulationTestCredentialKind,
} from '@agentrail/db';
import { ZodError } from 'zod';

import type {
  AccessContextService,
  OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import {
  ApplicationError,
  ConflictError,
  InvariantViolationError,
  recordNotFound,
} from '../../errors/index.js';
import {
  decryptToken,
  encryptToken,
  TokenDecryptError,
} from '../integrations/token-cipher.js';
import {
  findLiveCredential,
  findLiveCredentials,
  findLiveManualCredentialsForWorkspaces,
  insertCredential,
  insertManualCredential,
  listLiveCredentialsPage,
  listLiveManualCredentials,
  lockLiveCredential,
  lockLiveManualCredential,
  softDeleteCredential,
  softDeleteManualCredential,
  findSurfaceKind,
  takeCredentialId,
  updateLiveCredential,
  updateManualCredential,
  type CredentialValues,
} from './repository.js';
import type {
  ManualTestCredential,
  ManualTestCredentialCreateRequest,
  ManualTestCredentialDeleteResponse,
  ManualTestCredentialListResponse,
  ManualTestCredentialUpdateRequest,
  TestCredential,
  TestCredentialPutRequest,
} from './schema.js';
import {
  attemptsRequestedEvent,
  gettingInRequestedEvent,
  type AttemptsRequestedPublisher,
  type GettingInRequestedPublisher,
} from '../brand-vaults/index.js';

/**
 * A credential this surface cannot use: a key for a web app, a login for an
 * API, or either for a surface no run signs in to.
 */
export class TestCredentialKindRefusedError extends ApplicationError {
  readonly code = 'TEST_CREDENTIAL_KIND_REFUSED';
  readonly statusCode = 400;

  constructor(allowed: readonly SimulationTestCredentialKind[]) {
    super(
      allowed.length === 0
        ? 'Runs do not sign in to this surface, so it takes no test credential.'
        : allowed.includes('login')
          ? 'This surface signs in with a test login. Save a login for it instead.'
          : 'This surface signs in with a test key. Save a key for it instead.',
    );
  }
}

const TEST_CREDENTIAL_STORED = 'simulation.test_credential_stored';
const TEST_CREDENTIAL_REPLACED = 'simulation.test_credential_replaced';
const TEST_CREDENTIAL_DELETED = 'simulation.test_credential_deleted';
const TEST_CREDENTIAL_RESOURCE = 'simulation_test_credential';
const CURSOR_NAMESPACE = 'simulation_test_credentials';

/**
 * A workspace's test credentials: the test
 * key, or the test login, a run of one product surface signs in with. Stored
 * as an integration token is (database design 2.4): AES-256-GCM under
 * `INTEGRATION_TOKEN_KEY`, the row's id as additional data. Admin only, with
 * no agent tool: an agent would carry a customer's secret through its own
 * context.
 */
export interface TestCredentialService {
  list(
    context: OrganizationAdminContext,
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<{ items: TestCredential[]; nextCursor: string | null }>;
  put(
    context: OrganizationAdminContext,
    params: { workspaceId: string; surfaceEntityId: string },
    input: TestCredentialPutRequest,
  ): Promise<TestCredential>;
  delete(
    context: OrganizationAdminContext,
    params: { workspaceId: string; surfaceEntityId: string },
  ): Promise<{ deletedSurfaceEntityId: string }>;
  listManual(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<ManualTestCredentialListResponse>;
  createManual(
    context: OrganizationAdminContext,
    workspaceId: string,
    input: ManualTestCredentialCreateRequest,
  ): Promise<ManualTestCredential>;
  updateManual(
    context: OrganizationAdminContext,
    workspaceId: string,
    credentialId: string,
    input: ManualTestCredentialUpdateRequest,
  ): Promise<ManualTestCredential>;
  deleteManual(
    context: OrganizationAdminContext,
    workspaceId: string,
    credentialId: string,
  ): Promise<ManualTestCredentialDeleteResponse>;
}

function manualCredentialOf(row: {
  id: string;
  name: string | null;
  env_var: string | null;
  target_hosts: string[];
}): ManualTestCredential {
  if (row.name === null || row.env_var === null) {
    throw new InvariantViolationError(
      'a live manual test credential is missing its name or environment variable',
    );
  }
  return {
    id: row.id,
    name: row.name,
    envVar: row.env_var,
    targetHosts: row.target_hosts,
    hasSecret: true,
  };
}

function credentialOf(row: {
  surface_entity_id: string | null;
  kind: SimulationTestCredentialKind;
  login: string | null;
  sign_in_url: string | null;
  made_in_attempt_id: string | null;
}): TestCredential {
  if (row.surface_entity_id === null) {
    throw new InvariantViolationError(
      'a surface test credential row has no surface_entity_id',
    );
  }
  return {
    surfaceEntityId: row.surface_entity_id,
    kind: row.kind,
    login: row.login,
    signInUrl: row.sign_in_url,
    agentrailAccount: row.made_in_attempt_id !== null,
  };
}

/**
 * The kind of an MCP surface's credential, for its sign-in. An MCP surface
 * never takes an emailed-code login (`testCredentialKindsFor`), so one there
 * is a broken row.
 */
export function mcpCredentialKindOf(
  kind: SimulationTestCredentialKind,
): 'api_key' | 'login' {
  if (kind === 'emailed_code')
    throw new InvariantViolationError(
      'an MCP surface holds an emailed-code login, which it never takes',
    );
  return kind;
}

export function createTestCredentialService(input: {
  readonly wakeRunner?: WakeRunner | undefined;
  database: DatabaseRuntime['db'];
  tokenKey: Buffer;
  /**
   * A stored login asks for getting in again with it, and any stored
   * credential asks discovery to run what is now due.
   */
  events: {
    readonly gettingIn: GettingInRequestedPublisher;
    readonly attempts: AttemptsRequestedPublisher;
  };
  accessContext?: AccessContextService;
  audits?: BulkAuditWriter;
  now?: () => Date;
}): TestCredentialService {
  const {
    database,
    tokenKey,
    events,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  // Access is re-resolved inside the transaction: a membership revoked after
  // the route guard ran must not still carry write authority.
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const freshOrganization =
      await accessContext.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      );
    const admin = accessContext.requireAdmin(freshOrganization);
    const workspace = await accessContext.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { admin, orgId: admin.orgId, workspaceId: workspace.id };
  }

  return {
    async list(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        accessContext.requireAdmin(context),
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listLiveCredentialsPage(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(credentialOf),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async put(context, params, request) {
      const changedAt = now();
      const saved = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const where = {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          surfaceEntityId: params.surfaceEntityId,
        };
        const surfaceKind = await findSurfaceKind(tx, where);
        if (surfaceKind === undefined) {
          throw recordNotFound('product surface');
        }
        const allowed = testCredentialKindsFor(surfaceKind);
        if (!allowed.includes(request.kind)) {
          throw new TestCredentialKindRefusedError(allowed);
        }
        const live = await lockLiveCredential(tx, where);
        const id = live?.id ?? (await takeCredentialId(tx));
        const values: CredentialValues = {
          kind: request.kind,
          secret: encryptToken(request.secret, tokenKey, id),
          login: request.kind === 'login' ? request.login : null,
          signInUrl: request.kind === 'login' ? request.signInUrl : null,
        };
        // A person's save takes the surface whoever held it: our row is
        // taken over in place (its attempt link and browser state go), and
        // our account stays in the product.
        const maker = { createdBy: scope.admin.userId };
        if (live) {
          await updateLiveCredential(tx, {
            ...where,
            id,
            values,
            maker,
            keepBrowserState: false,
            now: changedAt,
          });
        } else {
          await insertCredential(tx, {
            ...where,
            id,
            values,
            maker,
            now: changedAt,
          });
        }
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: live ? TEST_CREDENTIAL_REPLACED : TEST_CREDENTIAL_STORED,
          resourceType: TEST_CREDENTIAL_RESOURCE,
          resourceId: id,
          metadata: {
            workspaceId: scope.workspaceId,
            surfaceEntityId: params.surfaceEntityId,
            kind: request.kind,
          },
          correlationId: null,
        });
        return {
          scope: { orgId: scope.orgId, workspaceId: scope.workspaceId },
          credential: credentialOf({
            surface_entity_id: params.surfaceEntityId,
            kind: values.kind,
            login: values.login,
            sign_in_url: values.signInUrl,
            made_in_attempt_id: null,
          }),
        };
      });
      await input.wakeRunner?.();
      // After the commit, so neither function reads a row that is not there.
      if (request.kind === 'login')
        await events.gettingIn.publish(
          gettingInRequestedEvent({
            ...saved.scope,
            reason: 'credential_stored',
            // A person's login is signed in with, never replaced by ours.
            canSignUp: false,
            surfaceEntityId: params.surfaceEntityId,
          }),
        );
      await events.attempts.publish(
        attemptsRequestedEvent({
          ...saved.scope,
          reason: 'login_stored',
          scope: { kind: 'everything_due' },
        }),
      );
      return saved.credential;
    },

    async delete(context, params) {
      const changedAt = now();
      await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const live = await lockLiveCredential(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          surfaceEntityId: params.surfaceEntityId,
        });
        if (!live) throw recordNotFound('test credential');
        await softDeleteCredential(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          id: live.id,
          fields: buildSoftDelete({
            deletedBy: scope.admin.userId,
            now: changedAt,
          }),
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: TEST_CREDENTIAL_DELETED,
          resourceType: TEST_CREDENTIAL_RESOURCE,
          resourceId: live.id,
          metadata: {
            workspaceId: scope.workspaceId,
            surfaceEntityId: params.surfaceEntityId,
          },
          correlationId: null,
        });
      });
      await input.wakeRunner?.();
      return { deletedSurfaceEntityId: params.surfaceEntityId };
    },

    async listManual(context, workspaceId) {
      const workspace = await accessContext.requireWorkspace(
        database,
        accessContext.requireAdmin(context),
        workspaceId,
      );
      const rows = await listLiveManualCredentials(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      });
      return { items: rows.map(manualCredentialOf) };
    },

    async createManual(context, workspaceId, request) {
      const changedAt = now();
      let created: ManualTestCredential;
      try {
        created = await database.transaction().execute(async (tx) => {
          const scope = await lockedScope(tx, context, workspaceId);
          const id = await takeCredentialId(tx);
          const row = await insertManualCredential(tx, {
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            id,
            name: request.name,
            envVar: request.envVar,
            targetHosts: request.targetHosts,
            secret: encryptToken(request.secret, tokenKey, id),
            createdBy: scope.admin.userId,
            now: changedAt,
          });
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: scope.admin.attribution,
            action: TEST_CREDENTIAL_STORED,
            resourceType: TEST_CREDENTIAL_RESOURCE,
            resourceId: row.id,
            metadata: {
              workspaceId: scope.workspaceId,
              envVar: row.env_var,
              kind: 'api_key',
            },
            correlationId: null,
          });
          return manualCredentialOf(row);
        });
      } catch (error: unknown) {
        if (isPostgresDriverError(error) && error.code === '23505') {
          throw new ConflictError(
            'An API key for this environment variable already exists in this workspace.',
          );
        }
        throw error;
      }
      await input.wakeRunner?.();
      return created;
    },

    async updateManual(context, workspaceId, credentialId, request) {
      const changedAt = now();
      let updated: ManualTestCredential;
      try {
        updated = await database.transaction().execute(async (tx) => {
          const scope = await lockedScope(tx, context, workspaceId);
          const existing = await lockLiveManualCredential(
            tx,
            { orgId: scope.orgId, workspaceId: scope.workspaceId },
            credentialId,
          );
          if (!existing) throw recordNotFound('test credential');
          const row = await updateManualCredential(
            tx,
            { orgId: scope.orgId, workspaceId: scope.workspaceId },
            credentialId,
            {
              ...(request.name === undefined ? {} : { name: request.name }),
              ...(request.envVar === undefined
                ? {}
                : { env_var: request.envVar }),
              ...(request.targetHosts === undefined
                ? {}
                : { target_hosts: [...request.targetHosts] }),
              ...(request.secret === undefined
                ? {}
                : {
                    secret: encryptToken(request.secret, tokenKey, existing.id),
                  }),
              updated_at: changedAt,
            },
          );
          if (!row) throw recordNotFound('test credential');
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: scope.admin.attribution,
            action: TEST_CREDENTIAL_REPLACED,
            resourceType: TEST_CREDENTIAL_RESOURCE,
            resourceId: row.id,
            metadata: {
              workspaceId: scope.workspaceId,
              envVar: row.env_var,
              kind: 'api_key',
            },
            correlationId: null,
          });
          return manualCredentialOf(row);
        });
      } catch (error: unknown) {
        if (isPostgresDriverError(error) && error.code === '23505') {
          throw new ConflictError(
            'An API key for this environment variable already exists in this workspace.',
          );
        }
        throw error;
      }
      await input.wakeRunner?.();
      return updated;
    },

    async deleteManual(context, workspaceId, credentialId) {
      const changedAt = now();
      await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const deleted = await softDeleteManualCredential(
          tx,
          { orgId: scope.orgId, workspaceId: scope.workspaceId },
          credentialId,
          buildSoftDelete({
            deletedBy: scope.admin.userId,
            now: changedAt,
          }),
        );
        if (!deleted) throw recordNotFound('test credential');
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: TEST_CREDENTIAL_DELETED,
          resourceType: TEST_CREDENTIAL_RESOURCE,
          resourceId: deleted.id,
          metadata: {
            workspaceId: scope.workspaceId,
          },
          correlationId: null,
        });
      });
      await input.wakeRunner?.();
      return { deletedCredentialId: credentialId };
    },
  };
}

/** A live credential row, decrypted; the values CHECK keeps its fields set. */
function decrypted(
  row: {
    id: string;
    kind: SimulationTestCredentialKind;
    secret: string | null;
    login: string | null;
    sign_in_url: string | null;
  },
  tokenKey: Buffer,
): ReadTestCredential {
  const present = (value: string | null, what: string): string => {
    if (value === null) {
      throw new InvariantViolationError(
        `a live test credential has no ${what}`,
      );
    }
    return value;
  };
  if (row.kind === 'emailed_code')
    return {
      kind: 'emailed_code',
      login: present(row.login, 'login'),
      signInUrl: present(row.sign_in_url, 'sign-in page'),
    };
  const secret = decryptToken(present(row.secret, 'secret'), tokenKey, row.id);
  if (row.kind === 'api_key') return { kind: 'api_key', key: secret };
  return {
    kind: 'login',
    login: present(row.login, 'login'),
    password: secret,
    signInUrl: present(row.sign_in_url, 'sign-in page'),
  };
}

/**
 * Each surface's live test credential for a claim, one statement for all of
 * them, decrypted, with what the build decides by: its row, when it was
 * made and last changed, the attempt that made it (ours) or none (a
 * person's), and a login's stored browser state. A surface with none is
 * absent from the map; one that won't decrypt maps to its
 * `TokenDecryptError`, so only its run fails.
 */
export async function readTestCredentials(
  executor: DatabaseExecutor,
  tokenKey: Buffer,
  refs: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly surfaceEntityId: string;
  }[],
): Promise<Map<string, ClaimCredential | TokenDecryptError | ZodError>> {
  const rows = await findLiveCredentials(executor, refs);
  const credentials = new Map<
    string,
    ClaimCredential | TokenDecryptError | ZodError
  >();
  for (const row of rows) {
    if (row.surface_entity_id === null) continue;
    try {
      credentials.set(row.surface_entity_id, {
        ...decrypted(row, tokenKey),
        id: row.id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        madeInAttemptId: row.made_in_attempt_id,
        state:
          row.browser_state === null
            ? undefined
            : storedBrowserStateSchema.parse(
                JSON.parse(decryptToken(row.browser_state, tokenKey, row.id)),
              ),
      });
    } catch (error: unknown) {
      // A key rotated or a row copied (decrypt), or a stored state that is
      // not the shape getting in saves (parse): that surface's runs fail.
      if (!(error instanceof TokenDecryptError || error instanceof ZodError))
        throw error;
      credentials.set(row.surface_entity_id, error);
    }
  }
  return credentials;
}

/** A live credential as a claim reads it: decrypted, with its row's facts. */
export type ClaimCredential = ReadTestCredential & {
  readonly id: string;
  readonly createdAt: Date;
  /** Moves when the credential or its state is saved; not when a state is cleared. */
  readonly updatedAt: Date;
  /** Set when brand discovery made it (ours); null for a person's. */
  readonly madeInAttemptId: string | null;
  /** A login's signed-in browser state, as getting in saved it. */
  readonly state: StoredBrowserState | undefined;
};

/** A surface's live test credential, decrypted, for building a run's assignment. */
export type ReadTestCredential =
  | { readonly kind: 'api_key'; readonly key: string }
  | {
      readonly kind: 'login';
      readonly login: string;
      readonly password: string;
      readonly signInUrl: string;
    }
  /**
   * A login whose sign-in is a code mailed to our address: no password, so a
   * run never types it; it starts from the stored state or a token instead.
   */
  | {
      readonly kind: 'emailed_code';
      readonly login: string;
      readonly signInUrl: string;
    };

/**
 * The module's one export to the rest of the API: the claim
 * reads a claimed run's credential with both predicates from the run's row.
 * Undefined when the surface has no live credential.
 */
export async function readTestCredential(
  executor: DatabaseExecutor,
  tokenKey: Buffer,
  scope: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly surfaceEntityId: string;
  },
): Promise<ReadTestCredential | undefined> {
  const row = await findLiveCredential(executor, scope);
  if (!row) return undefined;
  return decrypted(row, tokenKey);
}

export interface DecryptedManualTestCredential {
  readonly id: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly envVar: string;
  readonly targetHosts: readonly string[];
  readonly secret: string;
}

/**
 * Decrypted manual workspace API keys for a batch of claimed runs, keyed by
 * `${orgId}/${workspaceId}`.
 */
export async function readManualTestCredentials(
  executor: DatabaseExecutor,
  tokenKey: Buffer,
  scopes: readonly { readonly orgId: string; readonly workspaceId: string }[],
): Promise<
  Map<string, readonly (DecryptedManualTestCredential | TokenDecryptError)[]>
> {
  const rows = await findLiveManualCredentialsForWorkspaces(executor, scopes);
  const grouped = new Map<
    string,
    (DecryptedManualTestCredential | TokenDecryptError)[]
  >();
  for (const row of rows) {
    const key = `${row.org_id}/${row.workspace_id}`;
    const list = grouped.get(key) ?? [];
    if (row.secret === null || row.name === null || row.env_var === null) {
      throw new InvariantViolationError(
        'a live manual test credential is missing its secret, name, or envVar',
      );
    }
    try {
      list.push({
        id: row.id,
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        name: row.name,
        envVar: row.env_var,
        targetHosts: row.target_hosts,
        secret: decryptToken(row.secret, tokenKey, row.id),
      });
    } catch (error: unknown) {
      if (!(error instanceof TokenDecryptError)) throw error;
      list.push(error);
    }
    grouped.set(key, list);
  }
  return grouped;
}
