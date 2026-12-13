import type { Inngest } from 'inngest';

import {
  PR_CHANGED,
  PR_CHECK_LOOK,
  PR_CHECK_SUPERSEDED,
  prChangedDataSchema,
  type PrCheckService,
} from '../../../modules/pr-checks/index.js';
import { EventContractError } from '../../event-contract-error.js';
import { stepWork } from './step-work.js';

/**
 * `pr-check-open`: a PR opened as ready or marked ready, or Re-run, opens a check
 * that tests; a push or a reopen opens a push check. The check file is read
 * before the row is inserted; the checks it supersedes end in the same
 * transaction, and the "Agentrail" check run is created. A missing or
 * invalid file ends the check here; otherwise the first look for the
 * builds is sent. No comment is written here. The concurrency
 * key limits executing steps, not runs: the insert's transaction and the
 * per-commit unique index decide. No waits and no timers.
 */
export function createPrCheckOpenFunction(
  inngest: Inngest,
  checks: PrCheckService,
) {
  return inngest.createFunction(
    {
      id: 'pr-check-open',
      retries: 4,
      // One PR's events run one at a time across every PR checks function: Inngest scopes a limit to its function unless
      // told otherwise.
      concurrency: [
        { limit: 1, scope: 'env', key: '"pr-check:" + event.data.prKey' },
      ],
      triggers: [{ event: PR_CHANGED, if: "event.data.trigger != 'closed'" }],
      // A run that failed for good ends the check it opened neutral,
      // `could_not_finish`, and completes its check run.
      onFailure: async ({ event, step }) => {
        const original = event.data.event as { data: unknown };
        const parsed = prChangedDataSchema.safeParse(original.data);
        if (!parsed.success || parsed.data.trigger === 'closed')
          return { kind: 'no_check' };
        const data = parsed.data;
        const checkId = await step.run('open-check', () =>
          stepWork(() => checks.openCheckOf(data)),
        );
        if (checkId === null) return { kind: 'no_check' };
        const target = await step.run('target', () =>
          stepWork(() =>
            checks.target(
              { orgId: data.orgId, workspaceId: data.workspaceId },
              checkId,
            ),
          ),
        );
        if (target === null) return { kind: 'no_installation' };
        const ended = await step.run('end-unfinished', () =>
          stepWork(() => checks.endUnfinished(target)),
        );
        if (ended)
          await step.run('report-unfinished', () =>
            stepWork(() => checks.reportEarly(target, null)),
          );
        return { kind: 'ended' };
      },
    },
    async ({ event, step }) => {
      const parsed = prChangedDataSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('PR check event contract failed', {
          cause: parsed.error,
        });
      const data = parsed.data;
      if (data.trigger === 'closed') return { kind: 'closed' };
      const scope = { orgId: data.orgId, workspaceId: data.workspaceId };

      const opened = await step.run('open', async () => {
        const outcome = await stepWork(() => checks.open(data));
        if (outcome.kind === 'not_newest_head')
          inngest.logger.info(
            {
              repositoryId: data.repository.id,
              prNumber: data.pullRequest.number,
              headSha: data.pullRequest.headSha,
            },
            'PR check not opened: the event names a commit that is no longer the PR head',
          );
        if (outcome.kind === 'checks_not_granted')
          inngest.logger.info(
            {
              installationId: data.installationId,
              repositoryId: data.repository.id,
              prNumber: data.pullRequest.number,
            },
            'PR check not opened: the GitHub installation does not grant Checks write',
          );
        return outcome;
      });
      if (opened.kind !== 'opened') return { kind: opened.kind };
      const target = await step.run('target', () =>
        stepWork(() => checks.target(scope, opened.checkId)),
      );
      // The app was removed between the event and now: nothing to write.
      if (target === null) return { kind: 'no_installation' };

      const superseded = opened.superseded;
      if (superseded.length > 0) {
        // Cancelling their queued runs never waits on a GitHub write.
        await step.sendEvent(
          'send-superseded',
          superseded.map((one) => ({
            name: PR_CHECK_SUPERSEDED,
            data: {
              schemaVersion: 1 as const,
              ...scope,
              prKey: data.prKey,
              checkId: one.checkId,
            },
          })),
        );
      }
      // Build signals look only at checks whose check run is stored
      // (`findChecksAwaitingBuild`), so a check gets no look until this step;
      // it runs before the superseded writes so a retrying one does not
      // hold the check back.
      await step.run('create-check-run', () =>
        stepWork(() => checks.createCheckRun(target)),
      );
      for (const one of superseded) {
        const run = one.githubCheckRunId;
        if (run !== null)
          // eslint-disable-next-line no-await-in-loop -- one step per superseded check run
          await step.run(`mark-superseded-${one.checkId}`, () =>
            checks.markSuperseded(target, { ...one, githubCheckRunId: run }),
          );
      }
      // No `agentrail.yml` at the head, or one that does not parse: the
      // check was inserted ended and its check run completes now.
      if (opened.endedAtOpen) {
        const message = opened.fileMessage;
        await step.run('report-file', () =>
          stepWork(() => checks.reportEarly(target, message)),
        );
        return { kind: 'ended_at_open', checkId: opened.checkId };
      }
      await step.sendEvent('send-look', {
        name: PR_CHECK_LOOK,
        data: {
          schemaVersion: 1,
          ...scope,
          prKey: data.prKey,
          checkId: opened.checkId,
        },
      });
      return { kind: 'opened', checkId: opened.checkId };
    },
  );
}
