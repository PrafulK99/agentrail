import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';

import { createApiDatabase } from '../database.js';
import { withDatabaseErrorTranslation } from '../errors/database-error.js';
import {
  evidencePrefix,
  evidenceStoreConfiguration,
  readResult,
  shownResultOf,
} from '../modules/agent-readiness/index.js';
import { ReadinessEvidenceMissingError } from '../modules/agent-readiness/evidence-store.js';
import {
  fillShownResult,
  findScoredScansWithoutShownResult,
} from '../modules/agent-readiness/public-scan-repository.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

/**
 * Each scored public scan's layers and checks, written to its row from its
 * `result.json`, for the scans scored before scoring wrote them itself
 * (migration 202611172100). By hand: the company page fills a scan's as it
 * reads it, and the hourly `agent-readiness-shown-results` job fills the
 * rest, so this is for filling them at once (after a deploy, or to check
 * none is left). Safe to run any number of times. The deployed form is a
 * one-off task running
 * `node --enable-source-maps dist/cli/readiness-shown-results.js`.
 *
 *   readiness-shown-results [--dry-run]
 *
 * Every scored public scan whose row has none; `--dry-run` counts them and
 * writes nothing. A scan whose result is not in storage is named and left,
 * and the command ends 1, so an operator decides about it (rescan it, or
 * clear its score); every other failure stops the command.
 */

/* Sequential throughout: an operator's command, one ~20 MB result at a
   time, so it never holds more than one. */
/* eslint-disable no-await-in-loop */

const USAGE = '  readiness-shown-results [--dry-run]\n';

/** The scans one read lists. */
const SCANS_PAGE = 100;

type Write = (line: string) => void;

export async function executeReadinessShownResults(input: {
  readonly argv: readonly string[];
  readonly db: DatabaseRuntime['db'];
  readonly store: BlobStore;
  readonly write?: Write;
}): Promise<number> {
  const write = input.write ?? ((line) => process.stdout.write(line));
  let values;
  try {
    ({ values } = parseArgs({
      args: [...input.argv],
      options: { 'dry-run': { type: 'boolean', default: false } },
    }));
  } catch (error: unknown) {
    write(
      `${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`,
    );
    return 2;
  }
  const dryRun = values['dry-run'];
  let found = 0;
  let filled = 0;
  const missing: string[] = [];
  for (let after: string | null = null; ;) {
    const page = await findScoredScansWithoutShownResult(input.db, {
      after,
      limit: SCANS_PAGE,
    });
    for (const scanId of page) {
      found += 1;
      if (dryRun) continue;
      let shown;
      try {
        shown = shownResultOf(
          await readResult(
            input.store,
            evidencePrefix({ owner: 'public', scanId }),
          ),
        );
      } catch (error: unknown) {
        if (!(error instanceof ReadinessEvidenceMissingError)) throw error;
        missing.push(scanId);
        write(`scan ${scanId}: ${error.message}\n`);
        continue;
      }
      if (await fillShownResult(input.db, { scanId, shown })) filled += 1;
    }
    const last = page.at(-1);
    if (last === undefined || page.length < SCANS_PAGE) break;
    after = last;
  }
  write(
    dryRun
      ? `${String(found)} scored public scans have no shown result\n`
      : `${String(found)} scored public scans had no shown result: ${String(filled)} filled, ${String(missing.length)} with no result in storage\n`,
  );
  return missing.length > 0 ? 1 : 0;
}

async function runReadinessShownResultsProcess(): Promise<number> {
  const config = loadConfig(process.env);
  if (!config.readiness)
    throw new Error('readiness is not configured here: no evidence store');
  const logger = createLogger(config);
  const database = createApiDatabase(config, (error) => {
    logger.error(
      { err: error },
      'Readiness shown results database idle client failed',
    );
  });
  try {
    const store = await createBlobStore(
      evidenceStoreConfiguration(config.readiness),
    );
    return await withDatabaseErrorTranslation(() =>
      executeReadinessShownResults({
        argv: process.argv.slice(2),
        db: database.db,
        store,
      }),
    );
  } finally {
    await database.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await runReadinessShownResultsProcess().catch(
    (error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    },
  );
}
