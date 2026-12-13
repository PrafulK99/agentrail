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
import { createAgentMailClient } from '../adapters/agentmail/agentmail-client.js';
import {
  createExploreKind,
  exploreKind,
  exploreRecordReads,
} from '../modules/brand-vaults/attempts/index.js';
import type { AttemptRow } from '../modules/brand-vaults/attempts/attempt-repository.js';
import {
  createSnapshotReader,
  type SnapshotReader,
} from '../modules/brand-vaults/index.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

/**
 * Writes an explore attempt's task file from exploring's own builder, with
 * the workspace's real record and access made by hand in `attemptAccess`'s
 * shape, so the validation command (`brand-discovery:attempt`) runs the
 * explorer's real prompt before getting in and keys exist to give it access. Not a product path.
 *
 *   pnpm --filter @agentrail/api brand-discovery:explore-task \
 *     --org <id> --workspace <id> \
 *     --access access.json [--record snapshot.json] --out task.json
 *
 * The access file: `{ browserState, secrets, howSupplied, accessAt }`, with
 * optional `environment` and `mcpServers`. The written task holds the
 * browser state's cookies: keep it out of the repository and delete it after
 * the run. `--record` gives a record file in place of the workspace's
 * published version, for a workspace that has none yet (validation only).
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

function accessOf(parsed: z.infer<typeof accessFileSchema>): AttemptAccess {
  return {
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
}

async function run(environment: NodeJS.ProcessEnv, argv: readonly string[]) {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      org: { type: 'string' },
      workspace: { type: 'string' },
      access: { type: 'string' },
      record: { type: 'string' },
      surface: { type: 'string' },
      product: { type: 'string' },
      out: { type: 'string' },
    },
    strict: true,
  });
  const scope = {
    orgId: z.uuid().parse(values.org),
    workspaceId: z.uuid().parse(values.workspace),
  };
  const surface = z
    .enum(['web_app', 'mcp_server', 'cli'])
    .parse(values.surface ?? 'web_app');
  // Access made by hand replaces the real read (`attemptAccess`), as for a
  // web app whose stored state is given in a file.
  const handAccess =
    values.access === undefined
      ? undefined
      : accessOf(
          accessFileSchema.parse(
            JSON.parse(await readFile(values.access, 'utf8')),
          ),
        );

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
    const agentMail = config.simulationPersona?.agentMail;
    // Access made by hand needs no stored credential, so no credential key.
    const entry =
      handAccess === undefined
        ? exploreKind({
            database: database.db,
            tokenKey: z
              .instanceof(Buffer)
              .parse(config.simulations?.testCredentialKey),
            snapshots,
            inbox:
              agentMail === undefined
                ? undefined
                : createAgentMailClient(agentMail),
          })
        : createExploreKind({
            ...exploreRecordReads({ database: database.db, snapshots }),
            access: () => Promise.resolve(handAccess),
            account: () => Promise.resolve(undefined),
            mail: agentMail !== undefined,
          });
    // The attempt is opened by the validation command; this row stands in
    // for it with the fields the builder reads.
    const row = {
      id: randomUUID(),
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'explore',
      product_key: values.product ?? null,
      capability_key: null,
      surface,
    } as AttemptRow;
    const task = await entry.build(row);
    await writeFile(
      z.string().parse(values.out),
      `${JSON.stringify(
        {
          ...task,
          role: 'explorer',
          timeBudgetMs: entry.timeBudgetMs,
          literalFields: entry.literalFields,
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
