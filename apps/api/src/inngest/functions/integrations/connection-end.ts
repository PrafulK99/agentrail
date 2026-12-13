import { StepError, type Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  CONNECTION_END_REQUESTED,
  connectionEndRequestedDataSchema,
  type IntegrationSystemService,
} from '../../../modules/integrations/index.js';
import { TokenDecryptError } from '../../../modules/integrations/token-cipher.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { IntegrationRemoveRejectedError } from '../../../ports/integration-vendor.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * Ends one connection of a deleted workspace or organization: Agentrail's app
 * is removed at the vendor, then the row ends with the event's reason
 * (`workspace_deleted` or `org_deleted`) and its tokens erased.
 * The removal is its own step: a refusal or an undecryptable token fails it
 * at once, a vendor that may still answer is retried, and its final failure
 * reaches Sentry through the failed-job reporter. The row ends either way
 * (decided 2026-10-19), so nothing deleted ever holds an account.
 */
export function createIntegrationConnectionEndFunction(
  inngest: Inngest,
  system: IntegrationSystemService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'integration-connection-end',
      retries: 4,
      triggers: [{ event: CONNECTION_END_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = connectionEndRequestedDataSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError(
          'Integration connection end contract failed',
          { cause: parsed.error },
        );
      }
      try {
        await step.run('remove', async () => {
          try {
            await withDatabaseErrorTranslation(() =>
              system.removeForDeletion(parsed.data),
            );
            return { removed: true };
          } catch (error) {
            // A refusal or a token that does not decrypt: no retry helps,
            // so it is reported here, for an operator to remove the app at
            // the vendor by hand, and the connection still ends.
            if (
              !(error instanceof IntegrationRemoveRejectedError) &&
              !(error instanceof TokenDecryptError)
            ) {
              throw error;
            }
            inngest.logger.error(
              { err: error, connectionId: parsed.data.connectionId },
              'integration app not removed at the vendor for a deleted workspace or organization',
            );
            reportException(telemetry, error);
            return { removed: false };
          }
        });
      } catch (error) {
        // The vendor could not be reached even after the retries: the
        // failed-job reporter has sent it to Sentry. The connection still
        // ends below, so its account is not held.
        if (!(error instanceof StepError)) throw error;
        inngest.logger.error(
          { err: error, connectionId: parsed.data.connectionId },
          'integration app not removed at the vendor for a deleted workspace or organization; ending the connection anyway',
        );
      }
      await step.run('end', () =>
        withDatabaseErrorTranslation(() => system.endForDeletion(parsed.data)),
      );
    },
  );
}
