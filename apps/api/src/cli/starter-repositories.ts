import { createRunnerWorkPublisher } from '../inngest/publishers/runner-work-publisher.js';
import { createNoopTelemetry } from '../observability/reporter.js';
import { createInngestClient } from '../inngest/client.js';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { createApiDatabase } from '../database.js';
import { withDatabaseErrorTranslation } from '../errors/database-error.js';
import {
  createStarterService,
  starterRegistrationSchema,
  type StarterService,
} from '../modules/repositories/starter-service.js';
import { loadConfig } from '../plugins/config.js';
import { createLogger } from '../observability/logger.js';

/**
 * Registering our starter repositories, and rebuilding every repository's
 * prepared image after a new base image, from a terminal. Deploy runs both.
 *
 *   register --name nextjs --display-name "Next.js starter" \
 *            --url https://github.com/agentrail-co/starter-nextjs --ref main \
 *            --setup-command "npm ci" --framework Next.js --default
 *
 *   register-all '<the JSON list in scripts/deployment/starter-repositories.json>'
 *
 *   list
 *
 *   rebuild-all
 */

const USAGE = `  starter-repositories register --name <key> --display-name <text>
                              --url <https url> --ref <branch|tag|commit>
                              [--setup-command <command>]
                              [--framework <name>]...  [--tag <label>]...
                              [--default]
  starter-repositories register-all '<JSON list of registrations>'
  starter-repositories list
  starter-repositories rebuild-all
`;

type Write = (line: string) => void;

async function register(
  argv: readonly string[],
  service: StarterService,
  write: Write,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        name: { type: 'string' },
        'display-name': { type: 'string' },
        url: { type: 'string' },
        ref: { type: 'string' },
        'setup-command': { type: 'string' },
        framework: { type: 'string', multiple: true },
        tag: { type: 'string', multiple: true },
        default: { type: 'boolean' },
      },
    }));
  } catch (error: unknown) {
    // A mistyped flag is the operator's mistake and deserves the usage.
    write(`${describe(error)}\n\n${USAGE}`);
    return 2;
  }

  const result = await service.register({
    name: values.name ?? '',
    displayName: values['display-name'] ?? '',
    url: values.url ?? '',
    ref: values.ref ?? '',
    ...(values['setup-command'] === undefined
      ? {}
      : { setupCommand: values['setup-command'] }),
    frameworks: values.framework ?? [],
    tags: values.tag ?? [],
    isDefault: values.default ?? false,
  });
  write(
    `registered ${values.name ?? ''}${result.queued ? ', queued for a build' : ''}\n`,
  );
  return 0;
}

export async function executeStarterRepositories(input: {
  readonly argv: readonly string[];
  readonly service: StarterService;
  readonly write?: Write;
}): Promise<number> {
  const write = input.write ?? ((line) => process.stdout.write(line));
  const [action] = input.argv;

  if (action === 'list') {
    for (const row of await input.service.list()) {
      write(
        `${row.name}${row.is_default ? ' (default)' : ''}  ${row.url}@${row.ref}  ${row.prepared_commit ?? 'not built'}${row.preparation_state === null ? '' : `  ${row.preparation_state}`}\n`,
      );
    }
    return 0;
  }
  if (action === 'register') {
    return register(input.argv.slice(1), input.service, write);
  }
  if (action === 'register-all') {
    const [, list] = input.argv;
    if (list === undefined) {
      write(USAGE);
      return 2;
    }
    const registrations = z
      .array(starterRegistrationSchema)
      .parse(JSON.parse(list));
    for (const registration of registrations) {
      // eslint-disable-next-line no-await-in-loop
      const result = await input.service.register(registration);
      write(
        `registered ${registration.name}${result.queued ? ', queued for a build' : ''}\n`,
      );
    }
    return 0;
  }
  if (action === 'rebuild-all') {
    await input.service.rebuildAll();
    write('every repository queued for a build\n');
    return 0;
  }
  write(USAGE);
  return 2;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runStarterRepositoriesProcess(): Promise<number> {
  const config = loadConfig(process.env);
  const logger = createLogger(config);
  const wakeRunner = config.simulations?.batch
    ? createRunnerWorkPublisher(
        createInngestClient(config, logger),
        createNoopTelemetry(),
      )
    : undefined;
  const database = createApiDatabase(config, (error) => {
    logger.error(
      { err: error },
      'Starter repositories database idle client failed',
    );
  });
  try {
    return await withDatabaseErrorTranslation(() =>
      executeStarterRepositories({
        argv: process.argv.slice(2),
        service: createStarterService({ database: database.db, wakeRunner }),
      }),
    );
  } finally {
    await database.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await runStarterRepositoriesProcess().catch(
    (error: unknown) => {
      process.stderr.write(`${describe(error)}\n`);
      return 1;
    },
  );
}
