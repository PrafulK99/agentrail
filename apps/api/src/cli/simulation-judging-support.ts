import { fileURLToPath } from 'node:url';

import type { DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import { coreCliRuntime, type CliRuntime } from './runtime.js';
import { ApplicationError } from '../errors/index.js';
import {
  translateDatabaseError,
  withDatabaseErrorTranslation,
} from '../errors/database-error.js';
import { createInngestClient } from '../inngest/client.js';
import { SupportCommandError } from '../modules/auth-sync-operations/support-context.js';
import { JUDGED_KINDS } from '../modules/simulation-judging/catalogue.js';
import {
  JUDGING_BACKFILL_REQUESTED,
  PHASE_BACKFILL_MAX_PASSES,
  judgingBackfillRequestedSchema,
} from '../modules/simulation-judging/judging-events.js';
import {
  createJudgingSupportService,
  type JudgingSupportCommand,
} from '../modules/simulation-judging/support-service.js';
import { evidenceStoreConfiguration } from '../modules/agent-readiness/index.js';
import { createSnapshotReader } from '../modules/brand-vaults/index.js';
import { createLogger } from '../observability/logger.js';

/**
 * `pnpm --filter @agentrail/api support:judging plan|apply --what versions|failed|vault`
 *
 * Judges a workspace's history again after a question or fact changed
 * (`versions`), re-asks questions whose judging failed (`failed`), or judges
 * runs again against the workspace's latest Brand Vault version (`vault`,
 * every kind; `--kinds` does not apply). `plan`
 * prints, per workspace, the kinds, the runs and the model calls per question,
 * with a hash of what it read. `apply` takes that hash, `--idempotency-key`
 * and `--confirm APPLY`, refuses if anything moved, and sends one backfill
 * per workspace. Options: `--workspace <id>` narrows to one workspace,
 * `--kinds a,b` to some kinds.
 */

type Environment = Record<string, string | undefined>;

const safeReferenceSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9:._-]+$/);

export interface JudgingSupportDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly currentVersionId: Parameters<
    typeof createJudgingSupportService
  >[0]['currentVersionId'];
  readonly send: Parameters<typeof createJudgingSupportService>[0]['send'];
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

/** What to judge again, from the flags; each one it cannot read is refused with how to pass it. */
export function commandOf(
  flags: ReadonlyMap<string, string>,
): JudgingSupportCommand {
  const what = z
    .enum(['versions', 'failed', 'vault'])
    .safeParse(flags.get('--what'));
  if (!what.success)
    throw invalid(
      'This command needs --what versions, --what failed or --what vault.',
    );
  const workspace = flags.get('--workspace');
  const workspaceId =
    workspace === undefined ? undefined : z.uuid().safeParse(workspace);
  if (workspaceId?.success === false) {
    throw invalid('Pass --workspace as a workspace id, or leave it out.');
  }
  const kindsFlag = flags.get('--kinds');
  const kinds =
    kindsFlag === undefined
      ? undefined
      : z.array(z.enum(JUDGED_KINDS)).min(1).safeParse(kindsFlag.split(','));
  if (kinds?.success === false) {
    throw invalid(
      `Pass --kinds as a comma-separated list of ${JUDGED_KINDS.join(', ')}, or leave it out.`,
    );
  }
  return {
    what: what.data,
    ...(workspaceId === undefined ? {} : { workspaceId: workspaceId.data }),
    ...(kinds === undefined ? {} : { kinds: kinds.data }),
  };
}

export async function executeJudgingSupport(input: {
  argv: readonly string[];
  environment: Environment;
  dependencies: JudgingSupportDependencies;
}) {
  const [mode] = input.argv;
  if (mode !== 'plan' && mode !== 'apply') {
    throw invalid(
      'Use plan or apply, followed by --what versions, --what failed or --what vault.',
    );
  }
  const flags = flagsOf(input.argv);
  const allowed = new Set([
    '--what',
    '--workspace',
    '--kinds',
    '--plan-hash',
    '--idempotency-key',
    '--confirm',
  ]);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) {
      throw invalid(
        'This command does not take one of the options given. Remove it and run the command again.',
      );
    }
  }
  const command = commandOf(flags);
  const service = createJudgingSupportService(input.dependencies);
  if (mode === 'plan') return service.plan(command);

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
  return service.apply({
    command,
    planHash: planHash.data,
    operatorRef: operator.data,
    executionId: execution.data,
    idempotencyKey: idempotencyKey.data,
  });
}

async function run(
  runtime: CliRuntime,
  environment: Environment,
  argv: readonly string[],
): Promise<void> {
  const config = runtime.loadConfig(environment);
  const logger = createLogger(config);
  if (argv[0] === 'phases') {
    const flags = flagsOf(argv);
    const parsed = judgingBackfillRequestedSchema.safeParse({
      schemaVersion: 1,
      reason: 'phases',
      orgId: flags.get('--org'),
      workspaceId: flags.get('--workspace'),
      maxPasses: Number(flags.get('--max-passes')),
    });
    const key = safeReferenceSchema.safeParse(flags.get('--idempotency-key'));
    if (
      !parsed.success ||
      !key.success ||
      flags.get('--confirm') !== 'APPLY' ||
      flags.size !== 5
    ) {
      throw invalid(
        `Use phases --org <id> --workspace <id> --max-passes <1–${PHASE_BACKFILL_MAX_PASSES}> --idempotency-key <key> --confirm APPLY.`,
      );
    }
    if (
      !safeReferenceSchema.safeParse(environment.ARGUS_OPERATOR_REF).success ||
      !safeReferenceSchema.safeParse(environment.ARGUS_EXECUTION_ID).success
    ) {
      throw invalid(
        'Set ARGUS_OPERATOR_REF and ARGUS_EXECUTION_ID to your operator and execution references.',
      );
    }
    const sent = await createInngestClient(config, logger).send({
      id: `phase-backfill-${parsed.data.orgId}-${parsed.data.workspaceId}-${key.data}`,
      name: JUDGING_BACKFILL_REQUESTED,
      data: parsed.data,
    });
    process.stdout.write(`${JSON.stringify(sent)}\n`);
    return;
  }
  const database = runtime.createDatabase(config, (error) => {
    logger.error({ err: error }, 'Support database idle client failed');
  });
  const inngest = createInngestClient(config, logger);
  // The Brand Vault's reader lives on the readiness evidence store.
  const snapshots = config.readiness
    ? createSnapshotReader({
        database: database.db,
        store: await runtime.createBlobStore(
          evidenceStoreConfiguration(config.readiness),
        ),
      })
    : undefined;
  try {
    const result = await withDatabaseErrorTranslation(() =>
      executeJudgingSupport({
        argv,
        environment,
        dependencies: {
          database: database.db,
          currentVersionId: snapshots
            ? (scope) => snapshots.currentVersionId(scope)
            : undefined,
          send: async (events) => {
            if (events.length === 0) return;
            await inngest.send(
              events.map((event) => ({
                ...event,
                name: JUDGING_BACKFILL_REQUESTED,
              })),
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

export async function runProcess(runtime: CliRuntime) {
  try {
    await run(runtime, process.env, process.argv.slice(2));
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runProcess(coreCliRuntime);
}
