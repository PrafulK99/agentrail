import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { sql, type DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import { auditWriter } from '../audit/audit-writer.js';
import { createApiDatabase } from '../database.js';
import { ApplicationError } from '../errors/index.js';
import {
  translateDatabaseError,
  withDatabaseErrorTranslation,
} from '../errors/database-error.js';
import { createInngestClient } from '../inngest/client.js';
import { SupportCommandError } from '../modules/auth-sync-operations/support-context.js';
import {
  RESEARCH_REQUESTED,
  type OnboardingStageRequested,
} from '../modules/onboarding/stage-events.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

/**
 * `pnpm --filter @agentrail/api support:brand-vaults plan|apply`
 *
 * Runs once, at the deploy that drops the old Brand Vault: every workspace that finished
 * Setup before the switch has no Brand Vault version, and the weekly refresh
 * reads only workspaces that have one. `plan` lists undeleted workspaces of
 * active organizations that have an onboarding row at any step, no version
 * and no research run in progress, with a hash of what it read. `apply` takes that hash, `--idempotency-key` and
 * `--confirm APPLY`, refuses if anything moved, and sends
 * `onboarding/research.requested` per workspace; the first version it
 * publishes starts generation for them as for a new workspace.
 *
 * The read is across tenants, the shape of the refreshes' named exception
 * (agentrail/packages/db/AGENTS.md); each event carries both predicates.
 */

type Environment = Record<string, string | undefined>;

const REQUESTED = 'support.brand_vault_research_requested';
const REJECTED = 'support.brand_vault_research_rejected';
const WORKSPACE_RESOURCE = 'workspace';

const safeReferenceSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9:._-]+$/);
const earlierKeySchema = z.object({ idempotencyKeyHash: z.string() });

interface Workspace {
  readonly orgId: string;
  readonly workspaceId: string;
}

export interface BrandVaultsSupportDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly send: (
    events: readonly { id: string; data: OnboardingStageRequested }[],
  ) => Promise<void>;
}

function invalid(message: string): SupportCommandError {
  return new SupportCommandError('SUPPORT_COMMAND_INVALID', message);
}

function flagsOf(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith('--') || value === undefined || flags.has(key)) {
      throw invalid(
        'Pass each option as --name value, with no option repeated.',
      );
    }
    flags.set(key, value);
  }
  return flags;
}

/**
 * Workspaces that started Setup before the switch and have no Brand Vault
 * version: any onboarding step (`researching` rows the migration moved from
 * `reviewing_competitors` included), and no research run in progress.
 */
async function plan(database: DatabaseRuntime['db']) {
  const workspaces: Workspace[] = await database
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .innerJoin('onboarding', (join) =>
      join
        .onRef('onboarding.org_id', '=', 'workspaces.org_id')
        .onRef('onboarding.workspace_id', '=', 'workspaces.id'),
    )
    .select(['workspaces.org_id as orgId', 'workspaces.id as workspaceId'])
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('brand_vault_versions')
            .select(sql`1`.as('one'))
            .whereRef('brand_vault_versions.org_id', '=', 'workspaces.org_id')
            .whereRef(
              'brand_vault_versions.workspace_id',
              '=',
              'workspaces.id',
            ),
        ),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('brand_research_runs')
            .select(sql`1`.as('one'))
            .whereRef('brand_research_runs.org_id', '=', 'workspaces.org_id')
            .whereRef('brand_research_runs.workspace_id', '=', 'workspaces.id')
            .where('brand_research_runs.ended_at', 'is', null),
        ),
      ),
    )
    .orderBy('workspaces.org_id')
    .orderBy('workspaces.id')
    .execute();
  return {
    planHash: createHash('sha256')
      .update(JSON.stringify(workspaces))
      .digest('hex'),
    workspaces,
  };
}

/** The audit fact an earlier apply with this execution reference wrote, if any. */
function findExecution(
  database: DatabaseRuntime['db'],
  input: { readonly operatorRef: string; readonly executionId: string },
) {
  return database
    .selectFrom('audit_events')
    .select(['metadata'])
    .where('actor_type', '=', 'support')
    .where('actor_ref', '=', input.operatorRef)
    .where('action', '=', REQUESTED)
    .where(sql<boolean>`metadata ->> 'executionId' = ${input.executionId}`)
    .executeTakeFirst();
}

async function apply(
  dependencies: BrandVaultsSupportDependencies,
  input: {
    readonly planHash: string;
    readonly operatorRef: string;
    readonly executionId: string;
    readonly idempotencyKey: string;
  },
) {
  const { database } = dependencies;
  const keyHash = createHash('sha256')
    .update(input.idempotencyKey)
    .digest('hex');
  const attribution = {
    caller: { type: 'support' as const, ref: input.operatorRef },
    authorityUserId: null,
    authenticationMode: 'system' as const,
  };
  const earlier = await findExecution(database, input);
  if (earlier !== undefined) {
    const recorded = earlierKeySchema.safeParse(earlier.metadata);
    if (!recorded.success || recorded.data.idempotencyKeyHash !== keyHash) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This execution id was already used for a different change. Use a new execution id.',
      );
    }
    // The same apply again: it already ran.
    return { kind: 'replayed' as const };
  }

  const current = await plan(database);
  if (current.planHash !== input.planHash) {
    await database.transaction().execute((transaction) =>
      auditWriter.append(transaction, {
        orgId: null,
        attribution,
        action: REJECTED,
        resourceType: WORKSPACE_RESOURCE,
        resourceRef: 'every-workspace',
        metadata: {
          executionId: input.executionId,
          planHash: input.planHash,
          idempotencyKeyHash: keyHash,
        },
        correlationId: null,
      }),
    );
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'What this plan covers changed after it was reviewed. Run plan again, then apply it.',
    );
  }

  // An event id per key and workspace: a repeated send is one event.
  await dependencies.send(
    current.workspaces.map((workspace) => ({
      id: `brand-vaults-${keyHash.slice(0, 16)}-${workspace.workspaceId}`,
      data: { schemaVersion: 1, ...workspace },
    })),
  );
  await database.transaction().execute((transaction) =>
    auditWriter.appendMany(
      transaction,
      current.workspaces.map((workspace) => ({
        orgId: workspace.orgId,
        attribution,
        action: REQUESTED,
        resourceType: WORKSPACE_RESOURCE,
        resourceId: workspace.workspaceId,
        metadata: {
          executionId: input.executionId,
          planHash: input.planHash,
          idempotencyKeyHash: keyHash,
        },
        correlationId: null,
      })),
    ),
  );
  return { kind: 'sent' as const, workspaces: current.workspaces.length };
}

export async function executeBrandVaultsSupport(input: {
  argv: readonly string[];
  environment: Environment;
  dependencies: BrandVaultsSupportDependencies;
}) {
  const [mode] = input.argv;
  if (mode !== 'plan' && mode !== 'apply') {
    throw invalid('Use plan or apply.');
  }
  const flags = flagsOf(input.argv);
  const allowed = new Set(['--plan-hash', '--idempotency-key', '--confirm']);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) {
      throw invalid(
        'This command does not take one of the options given. Remove it and run the command again.',
      );
    }
  }
  if (mode === 'plan') return plan(input.dependencies.database);

  const operator = safeReferenceSchema.safeParse(
    input.environment.AGENTRAIL_OPERATOR_REF ??
      input.environment.ARGUS_OPERATOR_REF,
  );
  const execution = safeReferenceSchema.safeParse(
    input.environment.AGENTRAIL_EXECUTION_ID ??
      input.environment.ARGUS_EXECUTION_ID,
  );
  if (!operator.success || !execution.success) {
    throw new SupportCommandError(
      'SUPPORT_OPERATOR_REQUIRED',
      'Set AGENTRAIL_OPERATOR_REF and AGENTRAIL_EXECUTION_ID to your operator and execution references, then run the command again.',
    );
  }
  if (flags.get('--confirm') !== 'APPLY') {
    throw invalid(
      'Applying needs --confirm APPLY. Add it to confirm the change.',
    );
  }
  const planHash = z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .safeParse(flags.get('--plan-hash'));
  const idempotencyKey = safeReferenceSchema.safeParse(
    flags.get('--idempotency-key'),
  );
  if (!planHash.success || !idempotencyKey.success) {
    throw invalid(
      'Applying needs the --plan-hash plan printed and an --idempotency-key.',
    );
  }
  return apply(input.dependencies, {
    planHash: planHash.data,
    operatorRef: operator.data,
    executionId: execution.data,
    idempotencyKey: idempotencyKey.data,
  });
}

async function run(
  environment: Environment,
  argv: readonly string[],
): Promise<void> {
  const config = loadConfig(environment);
  const logger = createLogger(config);
  const database = createApiDatabase(config, (error) => {
    logger.error({ err: error }, 'Support database idle client failed');
  });
  const inngest = createInngestClient(config, logger);
  try {
    const result = await withDatabaseErrorTranslation(() =>
      executeBrandVaultsSupport({
        argv,
        environment,
        dependencies: {
          database: database.db,
          send: async (events) => {
            if (events.length === 0) return;
            await inngest.send(
              events.map((event) => ({ ...event, name: RESEARCH_REQUESTED })),
            );
          },
        },
      }),
    );
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await database.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await run(process.env, process.argv.slice(2));
  } catch (error) {
    const safe = translateDatabaseError(error);
    // A refusal says what to change; any other failure's text stays out of
    // the output, as the API's does.
    process.stderr.write(
      `${JSON.stringify({
        type: safe instanceof Error ? safe.name : 'Error',
        ...(safe instanceof ApplicationError ? { message: safe.message } : {}),
      })}\n`,
    );
    process.exitCode = 1;
  }
}
