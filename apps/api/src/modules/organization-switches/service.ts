import type {
  CurrentContextResponse,
  OrganizationSwitchPreparationResponse,
  OrganizationSwitchRequest,
  WorkspaceSummary,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type {
  IdentityContext,
  OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { encodeTimestampIdCursor } from '../../domain/keyset-cursor.js';
import { recordNotFound } from '../../errors/index.js';
import {
  findSwitchMembership,
  findSwitchWorkspace,
  listContextWorkspaces,
} from './repository.js';
import { organizationCapabilities } from '../../domain/organization-capabilities.js';

const CONTEXT_WORKSPACE_PAGE_SIZE = 50;

type WorkspaceRow = NonNullable<
  Awaited<ReturnType<typeof findSwitchWorkspace>>
>;

function workspaceSummary(row: WorkspaceRow): WorkspaceSummary {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    websiteUrl: row.websiteUrl,
    normalizedDomain: row.normalizedDomain,
  };
}

export interface OrganizationSwitchService {
  prepare(
    identity: IdentityContext,
    input: OrganizationSwitchRequest,
  ): Promise<OrganizationSwitchPreparationResponse>;
  validate(
    context: OrganizationAccessContext,
    input: OrganizationSwitchRequest,
  ): Promise<CurrentContextResponse>;
}

export function createOrganizationSwitchService(input: {
  database: DatabaseRuntime['db'];
}): OrganizationSwitchService {
  const { database } = input;
  return {
    async prepare(identity, request) {
      const target = await findSwitchMembership(database, {
        userId: identity.userId,
        targetOrgId: request.targetOrgId,
      });
      if (!target?.externalAuthOrgId) {
        throw recordNotFound('organization');
      }
      const workspace = await findSwitchWorkspace(database, {
        orgId: target.orgId,
        ...(request.preferredWorkspaceId
          ? { preferredWorkspaceId: request.preferredWorkspaceId }
          : {}),
      });
      if (!workspace) {
        throw recordNotFound('workspace');
      }
      return {
        orgId: target.orgId,
        externalAuthOrgId: target.externalAuthOrgId,
        workspaceId: workspace.id,
      };
    },

    async validate(context, request) {
      if (context.orgId !== request.targetOrgId) {
        throw recordNotFound('organization');
      }
      const target = await findSwitchMembership(database, {
        userId: context.userId,
        targetOrgId: request.targetOrgId,
      });
      if (
        !target?.externalAuthOrgId ||
        target.externalAuthOrgId !== context.externalAuthOrgId
      ) {
        throw recordNotFound('organization');
      }
      const selectedWorkspace = await findSwitchWorkspace(database, {
        orgId: target.orgId,
        ...(request.preferredWorkspaceId
          ? { preferredWorkspaceId: request.preferredWorkspaceId }
          : {}),
      });
      if (!selectedWorkspace) {
        throw recordNotFound('workspace');
      }
      const rows = await listContextWorkspaces(database, {
        orgId: target.orgId,
        limit: CONTEXT_WORKSPACE_PAGE_SIZE + 1,
      });
      const page = rows.slice(0, CONTEXT_WORKSPACE_PAGE_SIZE);
      const hasMore = rows.length > CONTEXT_WORKSPACE_PAGE_SIZE;
      const last = page.at(-1);
      return {
        organization: {
          id: target.orgId,
          name: target.orgName,
        },
        role: target.role,
        journeyAlertEmails: target.journeyAlertEmails,
        capabilities: await organizationCapabilities(database, target.orgId),
        workspace: workspaceSummary(selectedWorkspace),
        workspaces: {
          items: page.map(workspaceSummary),
          nextCursor:
            hasMore && last
              ? encodeTimestampIdCursor('workspaces', {
                  createdAt: last.createdAt,
                  id: last.id,
                })
              : null,
        },
      };
    },
  };
}
