import { createHash, randomBytes } from 'node:crypto';

import type {
  ApiKeyCreateRequest,
  ApiKeyCreatedResponse,
  ApiKeyListResponse,
  ApiKeyRevokeResponse,
  ApiKeySummary,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  API_KEY_SECRET_PREFIX,
  accessContextService,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  AuthorizationError,
  ValidationError,
  recordNotFound,
} from '../../errors/index.js';
import type { ApiKeyPrincipal } from '../../ports/external-auth-access-token.js';
import {
  findLiveApiKeyByHash,
  insertApiKey,
  listApiKeys,
  lockApiKey,
  revokeApiKey,
  touchApiKeyLastUsed,
} from './repository.js';

const API_KEY_CREATED = 'api_key.created';
const API_KEY_REVOKED = 'api_key.revoked';
const API_KEY_RESOURCE = 'api_key';

/** How much of the secret the key list shows, so a person can tell keys apart. */
const DISPLAY_PREFIX_LENGTH = 16;

const SUPPORT_REFUSED =
  'Support staff can see API keys but cannot create or revoke them. Ask an Admin of this organization.';

/** A newly minted secret: `ar_live_` and 32 random bytes, base64url. */
export function mintApiKeySecret(): string {
  return `${API_KEY_SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** What is stored for a secret: the SHA-256 of the whole string, in hex. */
export function apiKeyHashOf(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** Writing a key's last-used time failed; the request it served did not. */
export class ApiKeyLastUsedWriteError extends Error {
  override readonly name = 'ApiKeyLastUsedWriteError';
}

type SummaryRow = Awaited<ReturnType<typeof listApiKeys>>[number];

function summaryOf(row: SummaryRow): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    permissions: row.permissions,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at?.toISOString() ?? null,
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
  };
}

export interface ApiKeyService {
  list(
    admin: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<ApiKeyListResponse>;
  /** The key, with its secret: the only time the secret is ever returned. */
  create(
    admin: OrganizationAdminContext,
    workspaceId: string,
    request: ApiKeyCreateRequest,
  ): Promise<ApiKeyCreatedResponse>;
  revoke(
    admin: OrganizationAdminContext,
    params: { workspaceId: string; apiKeyId: string },
  ): Promise<ApiKeyRevokeResponse>;
  /** The live key a presented secret names, or undefined for any miss. */
  authenticate(secret: string): Promise<ApiKeyPrincipal | undefined>;
  /** Records that the key was used, at most once a minute. */
  touchLastUsed(principal: ApiKeyPrincipal): Promise<void>;
}

export function createApiKeyService(input: {
  database: DatabaseRuntime['db'];
  audits?: AuditWriter;
  now?: () => Date;
}): ApiKeyService {
  const { database, audits = auditWriter, now = () => new Date() } = input;

  // Re-resolved inside the transaction: an Admin demoted after the route
  // guard ran must not still mint or revoke keys. Support staff never do.
  async function lockedAdminScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    if (context.principal.mode === 'impersonated_user') {
      throw new AuthorizationError(SUPPORT_REFUSED);
    }
    const admin = accessContextService.requireAdmin(
      await accessContextService.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      ),
    );
    const workspace = await accessContextService.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { admin, orgId: admin.orgId, workspaceId: workspace.id };
  }

  return {
    async list(admin, workspaceId) {
      const scope = await accessContextService.requireWorkspace(
        database,
        admin,
        workspaceId,
      );
      const rows = await listApiKeys(database, scope);
      return { items: rows.map(summaryOf) };
    },

    async create(context, workspaceId, request) {
      const createdAt = now();
      const expiresAt =
        request.expiresAt === undefined || request.expiresAt === null
          ? null
          : new Date(request.expiresAt);
      if (expiresAt !== null && expiresAt <= createdAt) {
        throw new ValidationError('Choose an expiry date in the future.');
      }
      const secret = mintApiKeySecret();
      const row = await database.transaction().execute(async (tx) => {
        const scope = await lockedAdminScope(tx, context, workspaceId);
        const inserted = await insertApiKey(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          name: request.name,
          keyPrefix: secret.slice(0, DISPLAY_PREFIX_LENGTH),
          keyHash: apiKeyHashOf(secret),
          permissions: request.permissions,
          createdByUserId: scope.admin.userId,
          createdAt,
          expiresAt,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: API_KEY_CREATED,
          resourceType: API_KEY_RESOURCE,
          resourceId: inserted.id,
          metadata: {
            workspaceId: scope.workspaceId,
            permissions: inserted.permissions.join(' '),
          },
          correlationId: null,
        });
        return inserted;
      });
      return { ...summaryOf(row), secret };
    },

    async revoke(context, params) {
      await database.transaction().execute(async (tx) => {
        const scope = await lockedAdminScope(tx, context, params.workspaceId);
        const key = await lockApiKey(tx, scope, params.apiKeyId);
        if (!key) throw recordNotFound('API key');
        // Revoking is permanent; a second revoke changes nothing and
        // records nothing.
        if (key.revoked_at !== null) return;
        await revokeApiKey(tx, scope, {
          apiKeyId: key.id,
          revokedByUserId: scope.admin.userId,
          revokedAt: now(),
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: API_KEY_REVOKED,
          resourceType: API_KEY_RESOURCE,
          resourceId: key.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
      });
      return { revokedApiKeyId: params.apiKeyId };
    },

    async authenticate(secret) {
      const row = await findLiveApiKeyByHash(database, apiKeyHashOf(secret));
      if (!row) return undefined;
      return {
        mode: 'api_key',
        caller: { type: 'api_key', ref: row.id },
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        permissions: row.permissions,
      };
    },

    async touchLastUsed(principal) {
      try {
        await touchApiKeyLastUsed(database, {
          orgId: principal.orgId,
          workspaceId: principal.workspaceId,
          apiKeyId: principal.caller.ref,
        });
      } catch (error: unknown) {
        throw new ApiKeyLastUsedWriteError(
          "Recording an API key's last use failed",
          { cause: error },
        );
      }
    },
  };
}
