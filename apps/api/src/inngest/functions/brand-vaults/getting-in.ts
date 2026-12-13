import type { DatabaseRuntime } from '@agentrail/db';
import {
  NonRetriableError,
  StepError,
  type Inngest,
  type InngestFunction,
} from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { AttemptService } from '../../../modules/brand-vaults/attempts/index.js';
import {
  overallStateOf,
  targetStateOf,
} from '../../../modules/brand-vaults/attempts/access-state.js';
import {
  ATTEMPT_REPORTED,
  GETTING_IN_REQUESTED,
  attemptRequested,
  gettingInRequestedSchema,
  type GettingInEnded,
} from '../../../modules/brand-vaults/attempts/attempt-events.js';
import {
  choose,
  readGettingInRecord,
  rowNameOf,
  rowsFor,
  targetsOf,
  windowStartOf,
  type GettingInTarget,
} from '../../../modules/brand-vaults/attempts/getting-in-task.js';
import {
  AgentMailUnavailableError,
  type SimulationInbox,
} from '../../../ports/simulation-inbox.js';
import { EventContractError, invokedData } from '../../event-contract-error.js';
import { isOwnAgentOrganization } from '../../../modules/agent-accounts/agent-accounts.js';
import { CANCELLED_WITH_CALLER } from './attempt.js';

/**
 * Getting in cannot run here: no AgentMail key is set, so the workspace has
 * no inbox. No retry sets one.
 */
export class GettingInInboxUnavailableError extends NonRetriableError {
  override readonly name = 'GettingInInboxUnavailableError';
}

/**
 * Getting in, one at a time per workspace: started by
 * `getting-in.requested` (website entry, a stored login, "I've sent the
 * invite", a stale state) and invoked by discovery with the same data. For
 * each target in turn it runs the ladder on the rows as they stand, opens one
 * getting-in attempt and invokes `brand-vault-attempt`, then deletes the
 * mail the attempt used. Nothing found travels in an event: the rows are the
 * truth, and what it returns is read from them.
 *
 * Every step returns plain JSON: a step's return value is stored by Inngest,
 * so no date or secret crosses one.
 */
export function createBrandVaultGettingInFunction(
  inngest: Inngest,
  input: {
    readonly database: DatabaseRuntime['db'];
    readonly attempts: AttemptService;
    /**
     * Absent where no AgentMail key is set: every run then fails by name,
     * reported as a failed job, and opens nothing.
     */
    readonly inbox: SimulationInbox | undefined;
    /** `brand-vault-attempt`, which each attempt is invoked on. */
    readonly attemptFunction: InngestFunction.Any;
    /** How long a held row is waited for: its budget and two margins. */
    readonly heldWaitMs: number;
  },
) {
  const { database, attempts } = input;
  return inngest.createFunction(
    {
      id: 'brand-vault-getting-in',
      retries: 4,
      triggers: [{ event: GETTING_IN_REQUESTED }],
      // Cancelling the discovery run that invoked it cancels it, as an
      // attempt is cancelled with its caller; its own cancel then reaches
      // the attempt it invoked.
      cancelOn: CANCELLED_WITH_CALLER,
      // A second start waits its turn, then runs the ladder on what is
      // stored by then; the one-unended-getting-in index guards behind it.
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
    },
    async ({ event, step, runId }): Promise<GettingInEnded> => {
      const parsed = gettingInRequestedSchema.safeParse(
        invokedData(event.data),
      );
      if (!parsed.success)
        throw new EventContractError('Getting in contract failed', {
          cause: parsed.error,
        });
      const { orgId, workspaceId, reason, surfaceEntityId } = parsed.data;
      const scope = { orgId, workspaceId };
      if (input.inbox === undefined)
        throw new GettingInInboxUnavailableError(
          'Getting in needs the workspace inbox, and AGENTMAIL_API_KEY is not set',
          { cause: new AgentMailUnavailableError() },
        );
      const inbox = input.inbox;
      const address = inbox.addressOf(workspaceId);

      const { targets, canSignUp } = await step.run('targets', async () => {
        const record = await withDatabaseErrorTranslation(() =>
          readGettingInRecord(database, scope),
        );
        // An organization one of our agents' accounts made never gets
        // another account: that account would be one more Agentrail
        // organization whose getting in signs up again (2026-11-30).
        const ownAgent =
          parsed.data.canSignUp &&
          (await withDatabaseErrorTranslation(() =>
            isOwnAgentOrganization(database, inbox, orgId),
          ));
        const may = parsed.data.canSignUp && !ownAgent;
        // A retried create request: the first website entry did the work.
        if (reason === 'website_saved' && record.rows.length > 0)
          return { targets: [], canSignUp: may };
        return {
          targets: targetsOf({
            reason,
            surfaceEntityId,
            website: record.website,
            surfaces: record.surfaces,
            credentials: record.credentials,
            rows: record.rows,
          }),
          canSignUp: may,
        };
      });

      const attemptIds: string[] = [];
      const waiting = new Set<number>();
      // Each target in turn, and each `held` is a wait and a fresh look:
      // the steps run one after another by design.
      /* eslint-disable no-await-in-loop */
      for (const [index, target] of targets.entries()) {
        for (let pass = 1; ; pass += 1) {
          const opened = await step.run(
            `open-${String(index)}-${String(pass)}`,
            () => openFor(target),
          );
          if (opened.kind === 'waiting') {
            waiting.add(index);
            break;
          }
          if (opened.kind === 'skipped') break;
          if (opened.kind === 'held') {
            await step.waitForEvent(`held-${String(index)}-${String(pass)}`, {
              event: ATTEMPT_REPORTED,
              timeout: input.heldWaitMs,
              if: `async.data.attemptId == '${opened.by}'`,
            });
            continue;
          }
          attemptIds.push(opened.attemptId);
          try {
            await step.invoke(`attempt-${String(index)}`, {
              function: input.attemptFunction,
              data: attemptRequested({
                ...scope,
                attemptId: opened.attemptId,
                parentRunId: runId,
                gettingIn: { reason, canSignUp },
              }),
            });
          } catch (error: unknown) {
            // The attempt's run failed for good (Inngest rejects the invoke
            // with a StepError): its own onFailure ended the row as ours and
            // its failed-job reporter reported it, so it is logged here
            // only. Its mail is still deleted and the next target still
            // runs; the row says how it ended.
            if (!(error instanceof StepError)) throw error;
            inngest.logger.error(
              { err: error, attemptId: opened.attemptId },
              "a getting-in attempt's run failed",
            );
          }
          await step.run(`delete-mail-${String(index)}`, async () => {
            const record = await withDatabaseErrorTranslation(() =>
              readGettingInRecord(database, scope),
            );
            const row = record.rows.find((one) => one.id === opened.attemptId);
            if (row === undefined) return;
            await inbox.deleteMessages(
              address,
              windowStartOf(row, rowsFor(target, record.rows)),
            );
          });
          break;
        }
      }
      /* eslint-enable no-await-in-loop */

      return step.run('ended', async () => {
        const record = await withDatabaseErrorTranslation(() =>
          readGettingInRecord(database, scope),
        );
        // Each state carries its own target: one pass, no index lookup.
        const states = targets.map((target) => targetStateOf(target, record));
        return {
          state: overallStateOf(states),
          attemptIds,
          surfaces: states.flatMap(({ target, state }, index) =>
            target.kind === 'website'
              ? []
              : [
                  {
                    surfaceEntityId: target.surface.id,
                    state: waiting.has(index) ? ('waiting' as const) : state,
                  },
                ],
          ),
        };
      });

      async function openFor(target: GettingInTarget) {
        const record = await withDatabaseErrorTranslation(() =>
          readGettingInRecord(database, scope),
        );
        const choice = choose({
          target,
          credentials: record.credentials,
          rows: rowsFor(target, record.rows),
          address,
          now: new Date(),
          reason,
          canSignUp,
          refused: targetStateOf(target, record).state === 'refused',
        });
        if (choice.kind === 'waiting') return { kind: 'waiting' } as const;
        if (choice.kind === 'skipped') return { kind: 'skipped' } as const;
        const name = rowNameOf(target);
        return withDatabaseErrorTranslation(() =>
          attempts.open(
            scope,
            {
              kind: 'getting_in',
              role: choice.role,
              productKey: name.productKey,
              capabilityKey: null,
              surface: name.surface,
            },
            runId,
          ),
        );
      }
    },
  );
}
