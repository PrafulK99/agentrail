'use client';
import { useSession } from '@agentrail/web-auth';
import { useApi } from '../../lib/auth/use-api';
import { useOrganization } from '../../lib/organization-context';
import { useWorkspaceWrite } from '../workspace-write';
import { agentAccessKeys } from './keys';
import { disconnectConnectedApp } from './requests';

// The list is read again however the write ends: a lost answer may still
// have disconnected it.
export function useDisconnectConnectedApp() {
  const { organization } = useOrganization();
  const { user } = useSession();
  const api = useApi();
  return useWorkspaceWrite(
    (connectedAppId: string) =>
      disconnectConnectedApp(api, organization.id, connectedAppId),
    [agentAccessKeys.myConnections(user?.id, organization.id)],
  );
}
