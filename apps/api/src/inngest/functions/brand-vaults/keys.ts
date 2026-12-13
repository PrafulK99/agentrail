import type { DatabaseRuntime } from '@agentrail/db';
import { StepError, type Inngest, type InngestFunction } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { AttemptService } from '../../../modules/brand-vaults/attempts/index.js';
import {
  ATTEMPT_REPORTED,
  attemptRequested,
  keysRequestedSchema,
  type KeysEnded,
} from '../../../modules/brand-vaults/attempts/attempt-events.js';
import {
  canMakeOrTest,
  KEYS_NO_SESSION_CAUSE,
  readKeysEnded,
  readKeySurfaces,
  type KeysTarget,
} from '../../../modules/brand-vaults/attempts/keys-task.js';
import { EventContractError, invokedData } from '../../event-contract-error.js';
import { CANCELLED_WITH_CALLER } from './attempt.js';

/**
 * The function's trigger name. Sent only through `step.invoke` by discovery,
 * as `brand-vault-attempt`'s is by its callers; no event is ever sent on it.
 */
const KEYS_REQUESTED = 'brand-vault/keys.requested';

/**
 * Keys, one at a time per workspace: invoked by
 * discovery after getting in returned, never started by an event. For each
 * surface that takes a key, whose product is signed in and which no person's
 * credential holds, in turn: open one keys attempt, invoke
 * `brand-vault-attempt`, and read the row. Nothing found travels in an
 * event: the rows are the truth, and what it returns is read from them.
 *
 * Every step returns plain JSON: a step's return value is stored by Inngest,
 * so no date or secret crosses one.
 */
export function createBrandVaultKeysFunction(
  inngest: Inngest,
  input: {
    readonly database: DatabaseRuntime['db'];
    readonly attempts: AttemptService;
    /** `brand-vault-attempt`, which each attempt is invoked on. */
    readonly attemptFunction: InngestFunction.Any;
    /** Decrypts stored keys: the end state compares a surface's key with its siblings'. */
    readonly tokenKey: Buffer;
    /** How long a held row is waited for: its budget and two margins. */
    readonly heldWaitMs: number;
  },
) {
  const { database, attempts } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-keys',
      retries: 4,
      triggers: [{ event: KEYS_REQUESTED }],
      // Cancelling the discovery run that invoked it cancels it, as an
      // attempt is cancelled with its caller; its own cancel then reaches
      // the attempt it invoked.
      cancelOn: CANCELLED_WITH_CALLER,
      // Every keys attempt starts from the signed-in browser, so one at a
      // time; `open` answering `held` guards behind it.
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
    },
    async ({ event, step, runId }): Promise<KeysEnded> => {
      const parsed = keysRequestedSchema.safeParse(invokedData(event.data));
      if (!parsed.success)
        throw new EventContractError('Keys contract failed', {
          cause: parsed.error,
        });
      const { orgId, workspaceId } = parsed.data;
      const scope = { orgId, workspaceId };

      const picked = await step.run('surfaces', () =>
        withDatabaseErrorTranslation(() => readKeySurfaces(database, scope)),
      );

      const attemptIds: string[] = [];
      // Each surface in turn, and each `held` is a wait and a fresh open:
      // the steps run one after another by design.
      /* eslint-disable no-await-in-loop */
      for (const [index, target] of picked.targets.entries()) {
        for (let pass = 1; ; pass += 1) {
          const opened = await step.run(
            `open-${String(index)}-${String(pass)}`,
            () => openFor(target),
          );
          if (opened.kind === 'held') {
            await step.waitForEvent(`held-${String(index)}-${String(pass)}`, {
              event: ATTEMPT_REPORTED,
              timeout: input.heldWaitMs,
              if: `async.data.attemptId == '${opened.by}'`,
            });
            continue;
          }
          attemptIds.push(opened.attemptId);
          if (!canMakeOrTest(target)) {
            // Nothing to make a key from: the row says so, no sandbox starts.
            await step.run(`no-session-${String(index)}`, () =>
              withDatabaseErrorTranslation(() =>
                attempts.end(scope, opened.attemptId, KEYS_NO_SESSION_CAUSE),
              ),
            );
            break;
          }
          try {
            await step.invoke(`attempt-${String(index)}`, {
              function: input.attemptFunction,
              data: attemptRequested({
                ...scope,
                attemptId: opened.attemptId,
                parentRunId: runId,
              }),
            });
          } catch (error: unknown) {
            // The attempt's run failed for good: its own onFailure ended the
            // row as ours and its failed-job reporter reported it, so it is
            // logged here only, and the next surface still runs.
            if (!(error instanceof StepError)) throw error;
            inngest.logger.error(
              { err: error, attemptId: opened.attemptId },
              "a keys attempt's run failed",
            );
          }
          break;
        }
      }
      /* eslint-enable no-await-in-loop */

      return step.run('ended', async () => ({
        attemptIds,
        surfaces: await withDatabaseErrorTranslation(() =>
          readKeysEnded(database, scope, picked, input.tokenKey),
        ),
      }));

      function openFor(target: Pick<KeysTarget, 'surface'>) {
        return withDatabaseErrorTranslation(() =>
          attempts.open(
            scope,
            {
              kind: 'keys',
              role: 'keyMaker',
              productKey: target.surface.productKey,
              capabilityKey: null,
              surface: target.surface.kind,
            },
            runId,
          ),
        );
      }
    },
  );
}
