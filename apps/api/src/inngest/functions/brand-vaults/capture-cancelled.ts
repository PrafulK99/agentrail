import type { Inngest } from 'inngest';
import { z } from 'zod';

import type { CaptureSandboxService } from '../../../modules/brand-vaults/capture-service.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  parseCaptureRequested,
  type createBrandVaultCaptureFunction,
} from './capture.js';
import { FUNCTION_CANCELLED } from './research-cancelled.js';

/** The cancelled-run event's data this function reads (see `research-cancelled.ts`). */
const functionCancelledSchema = z.object({
  event: z.object({
    name: z.string(),
    data: z.record(z.string(), z.unknown()),
  }),
});

/**
 * A cancelled capture function runs no more steps, so this stops its
 * sandbox, as `brand-vault-attempt-cancelled` does for an attempt. It is
 * cancelled when its research run ends (`research.ended`), and every way a
 * run ends sends that, so this runs after every run whose capture function
 * had not finished. The row is research's: its own ending, or its cancelled
 * handler, ends the capture requests it was waiting on. The filter names the
 * capture function the way Inngest does: the app's id, a hyphen, the
 * function's id.
 */
export function createBrandVaultCaptureCancelledFunction(
  inngest: Inngest,
  input: {
    readonly captures: CaptureSandboxService;
    readonly captureFunction: ReturnType<
      typeof createBrandVaultCaptureFunction
    >;
  },
) {
  const { captures, captureFunction } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-capture-cancelled',
      triggers: [
        {
          event: FUNCTION_CANCELLED,
          if: `event.data.function_id == '${captureFunction.id(inngest.id)}'`,
        },
      ],
    },
    async ({ event, step }) => {
      const parsed = functionCancelledSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'Brand Vault capture cancellation contract failed',
          { cause: parsed.error },
        );
      const { captureRequestId } = parseCaptureRequested(
        parsed.data.event.data,
      );
      await step.run('stop-sandbox', () => captures.stop(captureRequestId));
    },
  );
}
