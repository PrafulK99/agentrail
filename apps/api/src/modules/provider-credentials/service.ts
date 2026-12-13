import { randomUUID } from 'node:crypto';
import {
  organizationByokProviderSchema,
  type InternalGatewayProviderCredentialResponse,
  type OrganizationByokProvider,
  type OrganizationProviderCredential,
  type OrganizationProviderCredentialDeleteResponse,
  type OrganizationProviderCredentialListResponse,
  type OrganizationProviderCredentialUpsertRequest,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type AccessContextService,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { recordNotFound, ValidationError } from '../../errors/index.js';
import { decryptToken, encryptToken } from '../integrations/token-cipher.js';
import {
  findFrozenByokCredentialForExecution,
  findLiveOrganizationProviderCredentialForUpdate,
  insertOrganizationProviderCredential,
  listLiveOrganizationProviderCredentials,
  softDeleteOrganizationProviderCredential,
  updateOrganizationProviderCredential,
} from './repository.js';

const PROVIDER_CREDENTIAL_SAVED = 'organization.provider_credential_saved';
const PROVIDER_CREDENTIAL_DELETED = 'organization.provider_credential_deleted';
const PROVIDER_CREDENTIAL_RESOURCE = 'organization_provider_credential';

function toView(row: {
  id: string;
  provider: string;
  base_url: string | null;
  created_at: Date;
  updated_at: Date;
}): OrganizationProviderCredential {
  return {
    id: row.id,
    provider: organizationByokProviderSchema.parse(row.provider),
    baseUrl: row.base_url,
    hasApiKey: true,
  };
}

export interface ProviderCredentialService {
  listForOrg(
    context: OrganizationAdminContext,
    organizationId: string,
  ): Promise<OrganizationProviderCredentialListResponse>;
  upsertForOrg(
    context: OrganizationAdminContext,
    organizationId: string,
    provider: OrganizationByokProvider,
    input: OrganizationProviderCredentialUpsertRequest,
  ): Promise<OrganizationProviderCredential>;
  deleteForOrg(
    context: OrganizationAdminContext,
    organizationId: string,
    provider: OrganizationByokProvider,
  ): Promise<OrganizationProviderCredentialDeleteResponse>;
  /** Called by credential-gateway over the stamped internal endpoint for a frozen BYOK run. */
  resolveForGateway(
    executionId: string,
    credentialId: string,
    provider: string,
  ): Promise<InternalGatewayProviderCredentialResponse>;
}

export function createProviderCredentialService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly tokenKey: Buffer;
  readonly accessContext?: AccessContextService;
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): ProviderCredentialService {
  const {
    database,
    tokenKey,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = deps;

  return {
    async listForOrg(context, organizationId) {
      if (context.orgId !== organizationId)
        throw recordNotFound('organization');
      const rows = await listLiveOrganizationProviderCredentials(
        database,
        organizationId,
      );
      return { items: rows.map(toView) };
    },

    async upsertForOrg(context, organizationId, provider, input) {
      if (context.orgId !== organizationId)
        throw recordNotFound('organization');
      const baseUrl = input.baseUrl ?? null;
      if (provider === 'cursor' && baseUrl !== null) {
        throw new ValidationError(
          'Custom base URL is not supported for Cursor.',
        );
      }
      return database.transaction().execute(async (tx) => {
        const admin = accessContext.requireAdmin(
          await accessContext.requireOrganizationForMutation(
            tx,
            context.principal,
            organizationId,
          ),
        );
        const existing = await findLiveOrganizationProviderCredentialForUpdate(
          tx,
          admin.orgId,
          provider,
        );
        const at = now();
        const id = existing?.id ?? randomUUID();
        const encrypted = encryptToken(input.apiKey, tokenKey, id);
        const row = existing
          ? await updateOrganizationProviderCredential(tx, admin.orgId, id, {
              base_url: baseUrl,
              secret: encrypted,
              updated_at: at,
            })
          : await insertOrganizationProviderCredential(tx, {
              id,
              org_id: admin.orgId,
              provider,
              base_url: baseUrl,
              secret: encrypted,
              created_by: admin.userId,
              created_at: at,
              updated_at: at,
            });
        await audits.append(tx, {
          orgId: admin.orgId,
          attribution: admin.attribution,
          action: PROVIDER_CREDENTIAL_SAVED,
          resourceType: PROVIDER_CREDENTIAL_RESOURCE,
          resourceId: row.id,
          metadata: {
            provider,
            hasCustomBaseUrl: row.base_url !== null,
          },
          correlationId: null,
        });
        return toView(row);
      });
    },

    async deleteForOrg(context, organizationId, provider) {
      if (context.orgId !== organizationId)
        throw recordNotFound('organization');
      return database.transaction().execute(async (tx) => {
        const admin = accessContext.requireAdmin(
          await accessContext.requireOrganizationForMutation(
            tx,
            context.principal,
            organizationId,
          ),
        );
        const deleted = await softDeleteOrganizationProviderCredential(
          tx,
          admin.orgId,
          provider,
          buildSoftDelete({ deletedBy: admin.userId, now: now() }),
        );
        if (!deleted) throw recordNotFound('provider credential');
        await audits.append(tx, {
          orgId: admin.orgId,
          attribution: admin.attribution,
          action: PROVIDER_CREDENTIAL_DELETED,
          resourceType: PROVIDER_CREDENTIAL_RESOURCE,
          resourceId: deleted.id,
          metadata: { provider },
          correlationId: null,
        });
        return { deletedProvider: provider };
      });
    },

    async resolveForGateway(executionId, credentialId, provider) {
      const parsedProvider = organizationByokProviderSchema.safeParse(provider);
      if (!parsedProvider.success) {
        throw recordNotFound('provider credential');
      }
      const row = await findFrozenByokCredentialForExecution(
        database,
        executionId,
        credentialId,
        parsedProvider.data,
      );
      if (!row || row.secret === null) {
        throw recordNotFound('provider credential');
      }
      const apiKey = decryptToken(row.secret, tokenKey, row.id);
      return {
        source: 'byok',
        provider: parsedProvider.data,
        apiKey,
        baseUrl: row.base_url,
      };
    },
  };
}
