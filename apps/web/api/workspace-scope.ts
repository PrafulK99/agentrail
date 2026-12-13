'use client';

import { useSession } from '@agentrail/web-auth';
import { useApi } from '../lib/auth/use-api';
import { useOrganization } from '../lib/organization-context';

export interface WorkspaceKeyScope {
  userId: string | undefined;
  orgId: string;
  workspaceId: string;
}

// Every workspace-scoped cache key carries the user, organization and
// workspace, so a response from one context never appears under another.
export function useWorkspaceScope() {
  const { organization, workspace } = useOrganization();
  const { user } = useSession();
  const api = useApi();
  const scope: WorkspaceKeyScope = {
    userId: user?.id,
    orgId: organization.id,
    workspaceId: workspace.id,
  };
  return { api, scope, enabled: Boolean(user?.id) };
}

// The largest page the workspace list endpoints accept.
export const MAX_PAGE_SIZE = 100;
