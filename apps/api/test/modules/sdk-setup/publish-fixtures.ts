import { createHash } from 'node:crypto';

import {
  SDK_SETUP_COMMITS_FILE,
  SDK_SETUP_FILES_FOLDER,
  type SdkSetupCommit,
  type SdkSetupPlanSnapshot,
  type SdkSetupReport,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';

import { createGithubSdkSetup } from '../../../src/adapters/integration-vendors/github-sdk-setup.js';
import { createSdkSetupPublishFunction } from '../../../src/inngest/functions/sdk-setup/publish-attempt.js';
import {
  createSdkSetupPublish,
  type PublishProblem,
  SDK_SETUP_ATTEMPT_REPORTED,
} from '../../../src/modules/sdk-setup/index.js';
import type { MemoryStore } from '../../support/memory-archive-store.js';
import {
  addPlanRepository,
  type SeededWorkspace,
  snapshotOf,
} from './attempt-fixtures.js';
import { TEST_APP_KEY, type GithubServer } from './github-server.js';

/**
 * What the publish tests start from: a repository on the local GitHub and
 * in the plan, an attempt `publishing` as a runner's report leaves it, and
 * the runner's output in the records store under the file contract
 * (`SDK_SETUP_COMMITS_FILE`, `files/<blob>`). Every value is synthetic.
 */

export const REPORT: SdkSetupReport = {
  services: [
    {
      appPath: '.',
      kind: 'server',
      outcome: 'set_up',
      summary: 'Traces from the Fastify server, with Pino logs.',
    },
  ],
  checks: [{ command: 'pnpm build', result: 'passed' }],
  variables: [{ name: 'AGENTRAIL_SECRET', where: 'Railway variables' }],
  followUps: ['Call identify() where the session is verified.'],
};

/** Git's id for a file's bytes, which the runner names stored files by. */
export function gitBlobId(text: string): string {
  const bytes = Buffer.from(text);
  return createHash('sha1')
    .update(
      Buffer.concat([Buffer.from(`blob ${String(bytes.length)}\0`), bytes]),
    )
    .digest('hex');
}

/** A repository on the local GitHub, and in the seeded plan. */
export async function repositoryOn(
  db: DatabaseExecutor,
  github: GithubServer,
  seeded: SeededWorkspace,
  input: { readonly id: number; readonly fullName: string },
) {
  const { baseCommit } = github.addRepository(input);
  const planRepositoryId = await addPlanRepository(db, seeded, {
    githubRepositoryId: input.id,
    fullName: input.fullName,
  });
  return { planRepositoryId, baseCommit };
}

/** An attempt `publishing`, with the commit it cloned and its parsed report. */
export async function publishingAttempt(
  db: DatabaseExecutor,
  seeded: SeededWorkspace,
  repository: {
    readonly planRepositoryId: string;
    readonly baseCommit: string;
  },
  input: {
    readonly attemptNumber?: number;
    readonly snapshot?: Partial<SdkSetupPlanSnapshot>;
    readonly report?: SdkSetupReport;
  } = {},
): Promise<string> {
  const row = await db
    .selectFrom('sdk_setup_plan_repositories')
    .select(['github_repository_id', 'full_name'])
    .where('id', '=', repository.planRepositoryId)
    .executeTakeFirstOrThrow();
  const snapshot = {
    ...snapshotOf({
      planId: seeded.planId,
      planRepositoryId: repository.planRepositoryId,
      githubRepositoryId: Number(row.github_repository_id),
      fullName: row.full_name,
    }),
    ...input.snapshot,
  };
  const inserted = await db
    .insertInto('sdk_setup_attempts')
    .values({
      org_id: seeded.orgId,
      workspace_id: seeded.workspaceId,
      plan_repository_id: repository.planRepositoryId,
      attempt_number: input.attemptNumber ?? 1,
      mode: 'cloud',
      status: 'publishing',
      plan_snapshot: JSON.stringify(snapshot),
      model: 'claude-sonnet-5-5',
      time_budget_seconds: 900,
      base_commit: repository.baseCommit,
      report: JSON.stringify(input.report ?? REPORT),
      created_by: seeded.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return inserted.id;
}

/** A commit the agent made: each path's new text, or null for a deletion. */
export interface AgentCommit {
  readonly message: string;
  readonly files: Readonly<Record<string, string | null>>;
  /** A mode other than a file's, for a link or a submodule. */
  readonly mode?: string;
}

/** The runner's output for an attempt, under its record prefix. */
export function stageOutput(
  store: MemoryStore,
  attemptId: string,
  commits: readonly AgentCommit[],
): void {
  const prefix = `setup-records/${attemptId}`;
  const written: SdkSetupCommit[] = commits.map((commit) => ({
    message: commit.message,
    changes: Object.entries(commit.files).map(([path, text]) => {
      if (text === null) return { path, mode: null, blob: null };
      const blob = gitBlobId(text);
      store.objects.set(
        `${prefix}/${SDK_SETUP_FILES_FOLDER}/${blob}`,
        Buffer.from(text),
      );
      return { path, mode: commit.mode ?? '100644', blob };
    }),
  }));
  store.objects.set(
    `${prefix}/${SDK_SETUP_COMMITS_FILE}`,
    Buffer.from(JSON.stringify(written)),
  );
}

/** The publish function on the local GitHub and the store, run as Inngest's test engine runs it. */
export function publisherOn(
  db: DatabaseRuntime['db'],
  github: GithubServer,
  store: MemoryStore,
) {
  const inngest = new Inngest({
    id: 'sdk-setup-publish-test',
    logger: pino({ enabled: false }),
  });
  const problems: PublishProblem[] = [];
  const publish = createSdkSetupPublish({
    database: db,
    github: createGithubSdkSetup({
      clientId: 'github-client-id',
      privateKey: TEST_APP_KEY,
      requestTimeoutMs: 5_000,
      apiBaseUrl: github.baseUrl,
    }),
    store,
    report: (problem) => problems.push(problem),
  });
  const fn = createSdkSetupPublishFunction(inngest, publish);
  // The test engine runs no failure handler: it runs as a function of its own.
  const { onFailure } = fn.opts;
  if (onFailure === undefined) throw new Error('no failure handler');
  const handler = inngest.createFunction(
    {
      id: 'sdk-setup-publish-failure',
      triggers: [{ event: 'inngest/function.failed' }],
    },
    onFailure,
  );
  /** Inngest's failure event for the attempt's hand-off, as its retries ran out. */
  const giveUp = (
    seeded: SeededWorkspace,
    attemptId: string,
    error: { readonly name: string; readonly message: string },
  ) =>
    new InngestTestEngine({ function: handler }).execute({
      events: [
        {
          name: 'inngest/function.failed',
          data: {
            function_id: 'sdk-setup-publish-test-sdk-setup-publish-attempt',
            run_id: '01JSETUPPUBLISHRUN00000000',
            error,
            event: {
              name: SDK_SETUP_ATTEMPT_REPORTED,
              data: {
                schemaVersion: 1,
                orgId: seeded.orgId,
                workspaceId: seeded.workspaceId,
                attemptId,
              },
            },
          },
        },
      ],
    });
  const run = (seeded: SeededWorkspace, attemptId: string) =>
    new InngestTestEngine({ function: fn }).execute({
      events: [
        {
          name: SDK_SETUP_ATTEMPT_REPORTED,
          data: {
            schemaVersion: 1,
            orgId: seeded.orgId,
            workspaceId: seeded.workspaceId,
            attemptId,
          },
        },
      ],
    });
  return { run, giveUp, publish, problems };
}

/** The commits from `head` back to `base`, newest first; throws when `base` is not an ancestor. */
export function chainTo(github: GithubServer, head: string, base: string) {
  const chain: string[] = [];
  let at: string | null = head;
  while (at !== null && at !== base) {
    chain.push(at);
    at = github.commits.get(at)?.parent ?? null;
  }
  if (at !== base) throw new Error(`${base} is not an ancestor of ${head}`);
  return chain;
}
