import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import {
  readBrandVaultSnapshot,
  storedBrowserStateSchema,
  type AttemptAccess,
  type BrandVaultSnapshot,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import { createApiDatabase } from '../database.js';
import { ConfigurationError } from '../errors/index.js';
import { evidenceStoreConfiguration } from '../modules/agent-readiness/evidence-store.js';
import {
  createJobKind,
  exploreRecordReads,
  jobSourceReads,
} from '../modules/brand-vaults/attempts/index.js';
import type { AttemptRow } from '../modules/brand-vaults/attempts/attempt-repository.js';
import {
  createSnapshotReader,
  type SnapshotReader,
} from '../modules/brand-vaults/index.js';
import { readHandedLogin } from '../modules/brand-vaults/attempts/keys-task.js';
import { jobWordsOf } from '../modules/workflows/job-words.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

/**
 * Writes a job attempt's task file from the job kind's own builder, with the
 * workspace's real record, the job's real words (`jobWordsOf`) and sources,
 * and access made by hand in `attemptAccess`'s shape, so the validation
 * command (`brand-discovery:attempt --kind job`) runs the attempt agent's
 * real prompt. Not a product path.
 *
 *   pnpm --filter @agentrail/api brand-discovery:job-task \
 *     --org <id> --workspace <id> --product <line key> \
 *     --capability <job key> --surface api|web_app|cli|mcp_server \
 *     --access access.json [--record snapshot.json] --out task.json
 *
 * The access file: `{ secrets, howSupplied, accessAt }` with `browserState`
 * for the web app, `environment` for the API or a CLI's key, `mcpServers`
 * for an MCP server. A CLI also reads the line's login from the database. The written task holds those secrets: keep it out of the
 * repository and delete it after the run. `--record` gives a record file in
 * place of the workspace's published version (validation only); the job's
 * words are then read from it too.
 */

const accessFileSchema = z.strictObject({
  browserState: storedBrowserStateSchema.optional(),
  environment: z.record(z.string(), z.string()).optional(),
  mcpServers: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        url: z.string().min(1),
        headers: z.record(z.string(), z.string()),
      }),
    )
    .optional(),
  secrets: z.array(z.string().min(1)),
  howSupplied: z.string().min(1),
  accessAt: z.iso.datetime({ offset: true }),
});

/** The workspace's published record, from the readiness evidence store. */
async function workspaceSnapshots(
  config: ReturnType<typeof loadConfig>,
  database: DatabaseRuntime['db'],
): Promise<SnapshotReader> {
  if (config.readiness === undefined)
    throw new ConfigurationError(
      'Set the readiness settings (READINESS_EVIDENCE_BUCKET and its region, or READINESS_EVIDENCE_ROOT), or pass --record: the brand record is read from there.',
    );
  return createSnapshotReader({
    database,
    store: await createBlobStore(evidenceStoreConfiguration(config.readiness)),
  });
}

/**
 * A record given as a file, for validating the explorer on a workspace that
 * has no published version yet. Validation only: the product reads the
 * workspace's own record.
 */
function recordFileSnapshots(snapshot: BrandVaultSnapshot): SnapshotReader {
  return {
    currentVersionId: () => Promise.resolve(snapshot.versionId),
    readVaultSnapshot: () => Promise.resolve(snapshot),
  };
}

async function run(environment: NodeJS.ProcessEnv, argv: readonly string[]) {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      org: { type: 'string' },
      workspace: { type: 'string' },
      access: { type: 'string' },
      record: { type: 'string' },
      out: { type: 'string' },
      product: { type: 'string' },
      capability: { type: 'string' },
      surface: { type: 'string' },
    },
    strict: true,
  });
  const scope = {
    orgId: z.uuid().parse(values.org),
    workspaceId: z.uuid().parse(values.workspace),
  };
  const parsed = accessFileSchema.parse(
    JSON.parse(await readFile(z.string().parse(values.access), 'utf8')),
  );
  const access: AttemptAccess = {
    ...(parsed.browserState === undefined
      ? {}
      : { browserState: parsed.browserState }),
    ...(parsed.environment === undefined
      ? {}
      : { environment: parsed.environment }),
    ...(parsed.mcpServers === undefined
      ? {}
      : { mcpServers: parsed.mcpServers }),
    secrets: parsed.secrets,
    howSupplied: parsed.howSupplied,
    accessAt: parsed.accessAt,
  };

  const config = loadConfig(environment);
  const logger = createLogger(config);
  const database = createApiDatabase(config, (error) => {
    logger.error({ err: error }, 'database pool error');
  });
  try {
    const snapshots =
      values.record === undefined
        ? await workspaceSnapshots(config, database.db)
        : recordFileSnapshots(
            readBrandVaultSnapshot(
              JSON.parse(await readFile(values.record, 'utf8')),
            ),
          );
    const entry = createJobKind({
      ...exploreRecordReads({ database: database.db, snapshots }),
      ...jobSourceReads({ database: database.db }),
      access: () => Promise.resolve(access),
      words: (wordsScope, productKey, capabilityKey, surface) =>
        jobWordsOf(
          { database: database.db, snapshots },
          wordsScope,
          productKey,
          capabilityKey,
          surface,
        ),
      // The line's real login, as the product reads it.
      signIn: (signInScope, productKey) =>
        readHandedLogin(
          database.db,
          z.instanceof(Buffer).parse(config.simulations?.testCredentialKey),
          signInScope,
          productKey,
          { browserState: true },
        ),
      mail: config.simulationPersona?.agentMail !== undefined,
    });
    // The attempt is opened by the validation command; this row stands in
    // for it with the fields the builder reads.
    const row = {
      id: randomUUID(),
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'job',
      product_key: z.string().min(1).parse(values.product),
      capability_key: z.string().min(1).parse(values.capability),
      surface: z
        .enum(['api', 'web_app', 'cli', 'mcp_server'])
        .parse(values.surface),
    } as AttemptRow;
    const task = await entry.build(row);
    await writeFile(
      z.string().parse(values.out),
      `${JSON.stringify(
        {
          ...task,
          role: 'attemptAgent',
          timeBudgetMs: entry.timeBudgetMs,
          literalFields: entry.literalFields,
          stepsInOrder: entry.stepsInOrder,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    await database.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await run(process.env, process.argv.slice(2));
}
