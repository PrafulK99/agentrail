import { createRunnerWorkPublisher } from '../inngest/publishers/runner-work-publisher.js';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import type { DatabaseRuntime } from '@agentrail/db';

import {
  createLocalIdentityDirectory,
  deriveLocalAuthKeys,
} from '../modules/local-auth/index.js';
import { createInngestClient } from '../inngest/client.js';
import { createReadinessWorkPublisher } from '../inngest/publishers/readiness-work-publisher.js';
import type { WakeReadiness } from '../modules/agent-readiness/index.js';
import { createNoopTelemetry } from '../observability/reporter.js';
import { coreCliRuntime, type CliRuntime } from './runtime.js';
import { ApplicationError, ConfigurationError } from '../errors/index.js';
import {
  translateDatabaseError,
  withDatabaseErrorTranslation,
} from '../errors/database-error.js';
import {
  createAuthTenancySupportService,
  SupportCommandError,
} from '../modules/auth-sync-operations/support-service.js';
import type { IdentityDirectory } from '../ports/external-auth.js';
import type { ApiConfig } from '../plugins/config.js';
import { createLogger } from '../observability/logger.js';

const safeReferenceSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9:._-]+$/);
const uuidSchema = z.uuid();

type Environment = Record<string, string | undefined>;

export interface AuthTenancySupportDependencies {
  wakeReadiness?: WakeReadiness;
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  database: DatabaseRuntime['db'];
  externalAuth: IdentityDirectory;
  now?: () => Date;
  createOwnerToken?: () => string;
}

function parseFlags(argv: string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 2; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith('--') || value === undefined || flags.has(key)) {
      throw new SupportCommandError(
        'SUPPORT_COMMAND_INVALID',
        'Pass each option as --name value, with no option repeated.',
      );
    }
    flags.set(key, value);
  }
  return flags;
}

function requiredFlag(flags: Map<string, string>, name: string): string {
  const value = flags.get(name);
  if (!value) {
    throw new SupportCommandError(
      'SUPPORT_COMMAND_INVALID',
      `This command needs ${name}. Add it and run the command again.`,
    );
  }
  return value;
}

function trustedIdentity(environment: Environment) {
  const operator = safeReferenceSchema.safeParse(
    environment.AGENTRAIL_OPERATOR_REF ?? environment.ARGUS_OPERATOR_REF,
  );
  const execution = safeReferenceSchema.safeParse(
    environment.AGENTRAIL_EXECUTION_ID ?? environment.ARGUS_EXECUTION_ID,
  );
  if (!operator.success || !execution.success) {
    throw new SupportCommandError(
      'SUPPORT_OPERATOR_REQUIRED',
      'Set AGENTRAIL_OPERATOR_REF and AGENTRAIL_EXECUTION_ID to your operator and execution references, then run the command again.',
    );
  }
  return { operatorRef: operator.data, executionId: execution.data };
}

export async function executeAuthTenancySupport(input: {
  argv: string[];
  environment: Environment;
  dependencies: AuthTenancySupportDependencies;
}) {
  const [action, mode] = input.argv;
  if (
    action === undefined ||
    ![
      'disable-user',
      'resolve-invitation',
      'reconcile-disabled-identity',
      'reactivate-organization',
      'disable-organization',
    ].includes(action) ||
    (mode !== 'plan' && mode !== 'apply')
  ) {
    throw new SupportCommandError(
      'SUPPORT_COMMAND_INVALID',
      'Unknown command. Use one of disable-user, resolve-invitation, reconcile-disabled-identity, reactivate-organization or disable-organization, followed by plan or apply.',
    );
  }
  const flags = parseFlags(input.argv);
  const allowed = new Set([
    '--resource-id',
    '--expected-updated-at',
    '--ticket-ref',
    '--reason-code',
    '--plan-hash',
    '--idempotency-key',
    '--confirm',
    '--resolution',
    '--external-id',
  ]);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) {
      throw new SupportCommandError(
        'SUPPORT_COMMAND_INVALID',
        'This command does not take one of the options given. Remove it and run the command again.',
      );
    }
  }
  const resourceId = uuidSchema.parse(requiredFlag(flags, '--resource-id'));
  const expectedUpdatedAt = new Date(
    z.iso
      .datetime({ offset: true })
      .parse(requiredFlag(flags, '--expected-updated-at')),
  );
  const ticketRef = safeReferenceSchema.parse(
    requiredFlag(flags, '--ticket-ref'),
  );
  const reasonCode = safeReferenceSchema.parse(
    requiredFlag(flags, '--reason-code'),
  );
  const identity = trustedIdentity(input.environment);
  const service = createAuthTenancySupportService(input.dependencies);
  const command = (() => {
    const common = { resourceId, expectedUpdatedAt, ticketRef, reasonCode };
    switch (action) {
      case 'disable-user':
        return { action: 'disable-user' as const, ...common };
      case 'reconcile-disabled-identity':
        return { action: 'reconcile-disabled-identity' as const, ...common };
      case 'reactivate-organization':
        return { action: 'reactivate-organization' as const, ...common };
      case 'disable-organization':
        return { action: 'disable-organization' as const, ...common };
      case 'resolve-invitation':
        return {
          action: 'resolve-invitation' as const,
          ...common,
          resolution: z
            .enum(['bind', 'proven-none', 'revoke-all'])
            .parse(requiredFlag(flags, '--resolution')),
          ...(flags.has('--external-id')
            ? {
                externalId: safeReferenceSchema.parse(
                  flags.get('--external-id'),
                ),
              }
            : {}),
        };
      default:
        throw new SupportCommandError(
          'SUPPORT_COMMAND_INVALID',
          'Unknown command. Use one of disable-user, resolve-invitation, reconcile-disabled-identity, reactivate-organization or disable-organization.',
        );
    }
  })();
  if (mode === 'plan') return service.plan(command);

  if (!(await service.hasResolvedTarget(command))) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'Nothing with this --resource-id exists any more. Run plan again.',
    );
  }

  let planHash: string | null = null;
  let idempotencyKey: string | null = null;
  try {
    planHash = z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .parse(requiredFlag(flags, '--plan-hash'));
    idempotencyKey = safeReferenceSchema.parse(
      requiredFlag(flags, '--idempotency-key'),
    );
    if (requiredFlag(flags, '--confirm') !== 'APPLY') {
      throw new SupportCommandError(
        'SUPPORT_COMMAND_INVALID',
        'Applying needs --confirm APPLY. Add it to confirm the change.',
      );
    }
    await service.assertExecutionKeyAvailable({
      command,
      ...identity,
      idempotencyKey,
    });
    return await service.apply({
      command,
      ...identity,
      planHash,
      idempotencyKey,
    });
  } catch (error) {
    await service.auditRejected({
      command,
      ...identity,
      planHash,
      idempotencyKey,
    });
    throw error;
  }
}

export interface AuthTenancySupportRuntime {
  dependencies: AuthTenancySupportDependencies;
  close(): Promise<void>;
}

/**
 * The support commands over the deployment's directory: `directoryOf` builds
 * it from the configuration. Core's own (`AUTH_PROVIDER=local`) by default;
 * the hosted product's WorkOS adapter.
 */
export function createSupportRuntime(
  environment: Environment,
  directoryOf: (
    config: ApiConfig,
    database: DatabaseRuntime,
  ) => IdentityDirectory = localDirectoryOf,
  runtime: Pick<CliRuntime, 'loadConfig' | 'createDatabase'> = coreCliRuntime,
): Promise<AuthTenancySupportRuntime> {
  const config = runtime.loadConfig(environment);
  const logger = createLogger(config);
  const database = runtime.createDatabase(config, (error) => {
    logger.error({ err: error }, 'Support database idle client failed');
  });
  return Promise.resolve({
    dependencies: {
      database: database.db,
      externalAuth: directoryOf(config, database),
      ...(config.inngest?.eventKey
        ? {
            wakeRunner: createRunnerWorkPublisher(
              createInngestClient(config, logger),
              createNoopTelemetry(),
            ),
            wakeReadiness: createReadinessWorkPublisher(
              createInngestClient(config, logger),
              createNoopTelemetry(),
            ),
          }
        : {}),
    },
    close: () => database.close(),
  });
}

function localDirectoryOf(
  config: ApiConfig,
  database: DatabaseRuntime,
): IdentityDirectory {
  if (!config.localAuth) {
    throw new ConfigurationError(
      'Support commands for WorkOS sign-in run through support:auth-tenancy in the hosted API',
    );
  }
  return createLocalIdentityDirectory({
    database: database.db,
    invitationKey: deriveLocalAuthKeys(config.localAuth.sessionSecret)
      .invitation,
    webAppUrl: config.localAuth.webAppUrl,
  });
}

export async function runAuthTenancySupport(
  input: {
    argv?: string[];
    environment?: Environment;
    createRuntime?: (
      environment: Environment,
    ) => Promise<AuthTenancySupportRuntime>;
    writeOutput?: (output: string) => void;
  } = {},
): Promise<void> {
  const environment = input.environment ?? process.env;
  const runtime = await withDatabaseErrorTranslation(() =>
    (input.createRuntime ?? createSupportRuntime)(environment),
  );
  try {
    const result = await withDatabaseErrorTranslation(() =>
      executeAuthTenancySupport({
        argv: input.argv ?? process.argv.slice(2),
        environment,
        dependencies: runtime.dependencies,
      }),
    );
    (input.writeOutput ?? ((output) => process.stdout.write(output)))(
      `${JSON.stringify(result)}\n`,
    );
  } finally {
    await withDatabaseErrorTranslation(() => runtime.close());
  }
}

export async function runAuthTenancySupportProcess(
  input: Parameters<typeof runAuthTenancySupport>[0] & {
    writeError?: (output: string) => void;
  } = {},
): Promise<number> {
  try {
    await runAuthTenancySupport(input);
    return 0;
  } catch (error) {
    const safeError = translateDatabaseError(error);
    const details = safeError as {
      constructor: { name: string };
      code?: unknown;
      sqlState?: unknown;
      table?: unknown;
      constraint?: unknown;
      routine?: unknown;
    };
    (input.writeError ?? ((output) => process.stderr.write(output)))(
      `${JSON.stringify({
        type: details.constructor.name,
        code:
          typeof details.code === 'string' ? details.code : 'INTERNAL_ERROR',
        // A refusal says what to change; any other failure's text stays in
        // the logs, like the API's.
        ...(safeError instanceof ApplicationError
          ? { message: safeError.message }
          : {}),
        ...(typeof details.sqlState === 'string'
          ? { sqlState: details.sqlState }
          : {}),
        ...(typeof details.table === 'string' ? { table: details.table } : {}),
        ...(typeof details.constraint === 'string'
          ? { constraint: details.constraint }
          : {}),
        ...(typeof details.routine === 'string'
          ? { routine: details.routine }
          : {}),
      })}\n`,
    );
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await runAuthTenancySupportProcess();
}
