import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import type { DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import { createApiDatabase } from '../database.js';
import { withDatabaseErrorTranslation } from '../errors/database-error.js';
import { backfillWorkspaceRawFacts } from '../modules/journey-linking/raw-facts-backfill.js';
import { findWorkspacesWithJourneys } from '../modules/journey-linking/relabel-repository.js';
import type { WorkspaceScope } from '../modules/journey-linking/service.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

/**
 * Fills `linked_journeys.diagnostic_only` and `first_received_at` for the
 * journeys stored before the linker wrote them
 * (`modules/journey-linking/raw-facts-backfill.ts`): run by hand once every
 * API task runs a build whose linker writes them, dev before prod, then
 * again until it reports nothing left, before `JOURNEYS_DIAGNOSTIC_COLUMN`
 * is turned on. Deployed, a one-off task running
 * `node --enable-source-maps dist/cli/journey-raw-facts.js backfill`.
 *
 *   journey-raw-facts backfill [--workspace <id>]…
 *
 * Every workspace holding a journey unless named.
 */

/* Sequential throughout: an operator's command, one workspace after another. */
/* eslint-disable no-await-in-loop */

const USAGE = '  journey-raw-facts backfill [--workspace <id>]…\n';

/** The workspaces one read lists, when none is named. */
const WORKSPACES_PAGE = 100;

const WORKSPACE_ID = z.uuid();

type Write = (line: string) => void;

export async function executeJourneyRawFacts(input: {
  readonly argv: readonly string[];
  readonly db: DatabaseRuntime['db'];
  readonly write?: Write;
}): Promise<number> {
  const write = input.write ?? ((line) => process.stdout.write(line));
  let parsed;
  try {
    parsed = parseArgs({
      args: [...input.argv],
      allowPositionals: true,
      options: { workspace: { type: 'string', multiple: true } },
    });
  } catch (error: unknown) {
    write(
      `${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`,
    );
    return 2;
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1 || positionals[0] !== 'backfill') {
    write(USAGE);
    return 2;
  }
  // Postgres gives a uuid back lower-cased, whatever case it was asked in.
  const named = [
    ...new Set((values.workspace ?? []).map((id) => id.toLowerCase())),
  ];
  const notIds = named.filter((id) => !WORKSPACE_ID.safeParse(id).success);
  if (notIds.length > 0) {
    write(`not a workspace id: ${notIds.join(', ')}\n\n${USAGE}`);
    return 2;
  }
  let left = 0;
  const backfill = async (scope: WorkspaceScope) => {
    const result = await backfillWorkspaceRawFacts(input.db, scope);
    left += result.left;
    write(
      `workspace ${scope.workspaceId}: ${String(result.journeys)} journeys without facts, ${String(result.written)} written, ${String(result.relinked)} relinked meanwhile, ${String(result.left)} left\n`,
    );
  };
  if (named.length > 0) {
    const scopes = await findWorkspacesWithJourneys(input.db, {
      after: null,
      limit: named.length,
      workspaceIds: named,
    });
    const found = new Set(scopes.map((scope) => scope.workspaceId));
    const absent = named.filter((id) => !found.has(id));
    if (absent.length > 0) {
      write(`no stored journey in workspace ${absent.join(', ')}\n`);
      return 2;
    }
    for (const scope of scopes) await backfill(scope);
  } else
    for (let after: WorkspaceScope | null = null; ;) {
      const page = await findWorkspacesWithJourneys(input.db, {
        after,
        limit: WORKSPACES_PAGE,
        workspaceIds: null,
      });
      for (const scope of page) await backfill(scope);
      const last = page.at(-1);
      if (last === undefined || page.length < WORKSPACES_PAGE) break;
      after = last;
    }
  write(`${String(left)} journeys left without facts\n`);
  return 0;
}

async function runJourneyRawFactsProcess(): Promise<number> {
  const config = loadConfig(process.env);
  const logger = createLogger(config);
  const database = createApiDatabase(config, (error) => {
    logger.error(
      { err: error },
      'Journey raw facts database idle client failed',
    );
  });
  try {
    return await withDatabaseErrorTranslation(() =>
      executeJourneyRawFacts({ argv: process.argv.slice(2), db: database.db }),
    );
  } finally {
    await database.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await runJourneyRawFactsProcess().catch(
    (error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    },
  );
}
