import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  SDK_SETUP_ATTEMPT_REPORTED,
  sdkSetupAttemptReportedDataSchema,
  type BuildPoint,
  type SdkSetupPublish,
} from '../../../modules/sdk-setup/index.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * `sdk-setup-publish-attempt`:
 * turns a reported Cloud attempt into its pull request. Each piece of work
 * is a step, so the one GitHub's limit (`GithubRateLimitedError`, waited out
 * by Inngest) or a deploy interrupts is the only one run again: the files in
 * batches, then the commits in batches, then the branch and the pull
 * request, then the other pull requests' descriptions. One publish at a time
 * per workspace, whose one GitHub connection shares GitHub's 80
 * content writes a minute. Past the retries, `onFailure` ends the attempt
 * `publish_gave_up`; the lease sweep gives up an attempt whose hand-off never
 * arrived.
 */

/** Files stored per step: half a minute of GitHub's content writes. */
const BLOBS_PER_STEP = 40;
/** Commits per step: two writes each, a tree and the commit. */
const COMMITS_PER_STEP = 20;

type Built = Awaited<ReturnType<SdkSetupPublish['buildCommits']>>;

export function createSdkSetupPublishFunction(
  inngest: Inngest,
  publish: SdkSetupPublish,
) {
  return inngest.createFunction(
    {
      id: 'sdk-setup-publish-attempt',
      retries: 8,
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
      triggers: [{ event: SDK_SETUP_ATTEMPT_REPORTED }],
      onFailure: async ({ event, error, step }) => {
        const original = event.data.event as { data: unknown };
        const parsed = sdkSetupAttemptReportedDataSchema.safeParse(
          original.data,
        );
        if (!parsed.success) return { kind: 'unreadable_event' };
        const data = parsed.data;
        inngest.logger.error(
          { err: error, attemptId: data.attemptId },
          'SDK setup could not publish an attempt',
        );
        const gaveUp = await step.run('give-up', () =>
          withDatabaseErrorTranslation(() => publish.giveUp(data)),
        );
        return { kind: gaveUp ? 'publish_gave_up' : 'moved_on' };
      },
    },
    async ({ event, step }) => {
      const parsed = sdkSetupAttemptReportedDataSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'SDK setup publish event contract failed',
          { cause: parsed.error },
        );
      const data = parsed.data;

      const checked = await step.run('check', () =>
        withDatabaseErrorTranslation(() => publish.check(data)),
      );
      let head: string;
      if (checked.kind === 'built') head = checked.head;
      else if (checked.kind !== 'store') return checked;
      else {
        const stored: Record<string, string> = {};
        // One step after another: each waits out GitHub's limit on its own.
        /* eslint-disable no-await-in-loop */
        for (let at = 0; at < checked.blobs.length; at += BLOBS_PER_STEP) {
          const batch = await step.run(`store-files-${String(at)}`, () =>
            withDatabaseErrorTranslation(() =>
              publish.storeBlobs(
                data,
                checked.blobs.slice(at, at + BLOBS_PER_STEP),
              ),
            ),
          );
          if (batch.kind !== 'stored') return batch;
          Object.assign(stored, batch.blobs);
        }
        let point: BuildPoint | null = null;
        let total = Number.POSITIVE_INFINITY;
        for (let from = 0; from < total; from += COMMITS_PER_STEP) {
          const start: BuildPoint | null = point;
          const built: Built = await step.run(
            `build-commits-${String(from)}`,
            (): Promise<Built> =>
              withDatabaseErrorTranslation((): Promise<Built> =>
                publish.buildCommits(data, {
                  from,
                  to: from + COMMITS_PER_STEP,
                  at: start,
                  blobs: stored,
                }),
              ),
          );
          if (built.kind !== 'building') return built;
          point = built.at;
          total = built.commits;
        }
        /* eslint-enable no-await-in-loop */
        if (point === null) return { kind: 'moved_on' as const };
        head = point.parent;
      }

      const opened = await step.run('open-pull-request', () =>
        withDatabaseErrorTranslation(() => publish.open(data, head)),
      );
      if (opened.kind === 'ended' && opened.status !== 'failed') {
        const siblings = await step.run('rewrite-sibling-descriptions', () =>
          withDatabaseErrorTranslation(() => publish.refreshSiblings(data)),
        );
        return { ...opened, siblings };
      }
      return opened;
    },
  );
}
