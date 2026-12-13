import type { Inngest } from 'inngest';

import {
  VENDOR_CHANGE_RECEIVED,
  vendorChangeDataSchema,
  type IntegrationSystemService,
} from '../../../modules/integrations/index.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * A vendor's signed notice that Agentrail was removed, paused or resumed. The event id is the vendor's
 * delivery id, so a redelivery runs once; each write is from the status it
 * read, so a repeat that slipped past changes nothing.
 */
export function createIntegrationVendorChangeFunction(
  inngest: Inngest,
  system: IntegrationSystemService,
) {
  return inngest.createFunction(
    {
      id: 'integration-vendor-change',
      retries: 4,
      // One check per vendor account at a time, so two checks never save the
      // vendor's state in the wrong order; no transaction is held across the
      // vendor call. The auth-event projector keys its runs the same way.
      concurrency: {
        limit: 1,
        key: "event.data.provider + ':' + event.data.externalId",
      },
      triggers: [{ event: VENDOR_CHANGE_RECEIVED }],
    },
    async ({ event, step }) => {
      const parsed = vendorChangeDataSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError(
          'Integration vendor change contract failed',
          {
            cause: parsed.error,
          },
        );
      }
      // Asking and writing are separate steps: Inngest keeps the vendor's
      // answer, so a retried write never asks again (a Linear refresh has
      // already replaced the refresh token the first ask used).
      const check = await step.run('check', () =>
        withDatabaseErrorTranslation(() => system.checkAtVendor(parsed.data)),
      );
      const outcome = await step.run('apply', () =>
        withDatabaseErrorTranslation(() => system.applyCheck(check)),
      );
      if (outcome.kind === 'skipped') {
        inngest.logger.info(
          { provider: parsed.data.provider },
          'integration vendor change skipped',
        );
      }
      return outcome;
    },
  );
}
