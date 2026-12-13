import {
  prCheckBuildsSchema,
  prCheckChangedSchema,
  prCheckSurfacesSchema,
  simulationTestResultSchema,
  type PrCheckDetail,
  type PrCheckEntryDetail,
  type PrCheckFileDraft,
  type PrCheckListQuery,
  type PrCheckListResponse,
  type PrCheckSummary,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { ConflictError, NotFoundError } from '../../errors/index.js';
import {
  findRunsOfTests,
  listTestsOfPrCheck,
} from '../simulation-tests/repository.js';
import { entryResultOf, sidesOf } from './domain/conclusion.js';
import { draftCheckFile, type DraftDependencies } from './draft-file.js';
import { entriesOf } from './report.js';
import {
  findPrCheck,
  listPairNames,
  listPrChecksPage,
  listWorkflowTitles,
} from './repository.js';

/**
 * The PR checks page's reads and the agent tools that mirror them. Signed in, so each
 * entry names its model here; GitHub sees harness names only.
 */

type SummaryRow = Awaited<ReturnType<typeof listPrChecksPage>>[number];

function summary(row: SummaryRow): PrCheckSummary {
  return {
    id: row.id,
    repository: row.repository,
    prNumber: row.pr_number,
    prTitle: row.pr_title,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    baseSha: row.base_sha,
    state: row.state,
    conclusion: row.conclusion,
    reason: row.reason,
    checkedAt: row.created_at.toISOString(),
  };
}

export interface PrCheckReadService {
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: PrCheckListQuery,
  ): Promise<PrCheckListResponse>;
  get(
    context: OrganizationAccessContext,
    workspaceId: string,
    checkId: string,
  ): Promise<PrCheckDetail>;
  /** The drafted check file for a connected repository. */
  draft(
    context: OrganizationAccessContext,
    workspaceId: string,
    repository: string,
  ): Promise<PrCheckFileDraft>;
}

export function createPrCheckReadService(deps: {
  readonly database: DatabaseRuntime['db'];
  /**
   * What the drafted file reads: the GitHub App and recent runs' records.
   * Absent where the App or simulations do not run.
   */
  readonly draft: Omit<DraftDependencies, 'database'> | undefined;
}): PrCheckReadService {
  const { database } = deps;
  return {
    async list(context, workspaceId, query) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor('pr_checks', query.cursor);
      const rows = await listPrChecksPage(database, scope, {
        limit: query.limit + 1,
        ...(query.conclusion ? { conclusion: query.conclusion } : {}),
        ...(query.repository ? { repository: query.repository } : {}),
        ...(cursor ? { cursor } : {}),
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(summary),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor('pr_checks', {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async get(context, workspaceId, checkId) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const [row, tests] = await Promise.all([
        findPrCheck(database, { ...scope, checkId }),
        listTestsOfPrCheck(database, { ...scope, prCheckId: checkId }),
      ]);
      if (row === undefined)
        throw new NotFoundError(
          'This PR check does not exist in this workspace.',
        );
      const entries = entriesOf(row);
      const pairs = await listPairNames(
        database,
        entries.flatMap((entry) =>
          entry.agentModelId === null ? [] : [entry.agentModelId],
        ),
      );
      const titles = new Map(
        (
          await listWorkflowTitles(
            database,
            scope,
            entries.flatMap((entry) =>
              entry.workflowId === null ? [] : [entry.workflowId],
            ),
          )
        ).map((one) => [one.id, one.title]),
      );
      // Every test's runs in one paged query, grouped by test.
      const allRuns = Map.groupBy(
        await findRunsOfTests(
          database,
          scope,
          tests.map((test) => test.id),
        ),
        (run) => run.test_id,
      );
      const details: PrCheckEntryDetail[] = entries.map((entry) => {
        const stored = tests.find((test) => test.id === entry.testId);
        const result =
          stored?.result == null
            ? null
            : simulationTestResultSchema.parse(stored.result);
        const test =
          stored === undefined
            ? null
            : { ended: stored.ended_at !== null, result };
        const sides = sidesOf(result);
        const pair = pairs.find(
          (one) => one.agent_model_id === entry.agentModelId,
        );
        const [counted] = result?.pairs ?? [];
        const countedIds = new Set([
          ...(counted?.counted?.a.runIds ?? []),
          ...(counted?.counted?.b.runIds ?? []),
        ]);
        const runs = stored === undefined ? [] : (allRuns.get(stored.id) ?? []);
        return {
          workflow: entry.workflow,
          agent: entry.agent,
          runs: entry.runs,
          job:
            entry.workflowId === null
              ? null
              : (titles.get(entry.workflowId) ?? null),
          harness: pair?.harness ?? null,
          model: pair?.model ?? null,
          problem: entry.problem,
          result: entryResultOf(entry, test),
          pr:
            sides === null
              ? null
              : { counted: sides.pr.counted, done: sides.pr.done },
          base:
            sides === null || sides.base.runs === 0
              ? null
              : { counted: sides.base.counted, done: sides.base.done },
          testRuns: runs.map((run) => ({
            id: run.id,
            side: run.test_side,
            counted: countedIds.has(run.id),
            done: run.done,
            steps: run.steps,
            tokens: run.tokens === null ? null : Number(run.tokens),
          })),
        };
      });
      return {
        ...summary(row),
        surfaces:
          row.surfaces === null
            ? null
            : prCheckSurfacesSchema.parse(row.surfaces),
        builds:
          row.builds === null ? null : prCheckBuildsSchema.parse(row.builds),
        changed:
          row.changed === null ? null : prCheckChangedSchema.parse(row.changed),
        entries: details,
      };
    },

    async draft(context, workspaceId, repository) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      if (deps.draft === undefined)
        throw new ConflictError(
          'Drafting a check file needs the Agentrail GitHub App and simulations, which this API does not run.',
        );
      return draftCheckFile({ database, ...deps.draft }, scope, repository);
    },
  };
}
