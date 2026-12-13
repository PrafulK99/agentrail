import type { Inngest } from 'inngest';

import {
  ORGANIZATION_DELETED,
  organizationDeletedDataSchema,
  type IntegrationSystemService,
} from '../../../modules/integrations/index.js';
import { EventContractError } from '../../event-contract-error.js';
import { requestDeletedConnectionsEnd } from './deletion-fan-out.js';

/**
 * A deleted organization's connections, across its workspaces, end.
 */
export function createIntegrationOrganizationDeletedFunction(
  inngest: Inngest,
  system: IntegrationSystemService,
) {
  return inngest.createFunction(
    {
      id: 'integration-organization-deleted',
      retries: 4,
      triggers: [{ event: ORGANIZATION_DELETED }],
    },
    async ({ event, step }) => {
      const parsed = organizationDeletedDataSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError(
          'Integration organization deletion contract failed',
          { cause: parsed.error },
        );
      }
      return requestDeletedConnectionsEnd(
        step,
        system,
        { orgId: parsed.data.orgId },
        'org_deleted',
      );
    },
  );
}
