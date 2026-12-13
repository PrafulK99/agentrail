import type { Inngest } from 'inngest';

import {
  WORKSPACE_DELETED,
  workspaceDeletedDataSchema,
  type IntegrationSystemService,
} from '../../../modules/integrations/index.js';
import { EventContractError } from '../../event-contract-error.js';
import { requestDeletedConnectionsEnd } from './deletion-fan-out.js';

/**
 * A deleted workspace's connections end.
 */
export function createIntegrationWorkspaceDeletedFunction(
  inngest: Inngest,
  system: IntegrationSystemService,
) {
  return inngest.createFunction(
    {
      id: 'integration-workspace-deleted',
      retries: 4,
      triggers: [{ event: WORKSPACE_DELETED }],
    },
    async ({ event, step }) => {
      const parsed = workspaceDeletedDataSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError(
          'Integration workspace deletion contract failed',
          { cause: parsed.error },
        );
      }
      return requestDeletedConnectionsEnd(
        step,
        system,
        { orgId: parsed.data.orgId, workspaceId: parsed.data.workspaceId },
        'workspace_deleted',
      );
    },
  );
}
