import { createRunnerWorkPublisher } from '../inngest/publishers/runner-work-publisher.js';
import { createNoopTelemetry } from '../observability/reporter.js';
import { createInngestClient } from '../inngest/client.js';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createApiDatabase } from '../database.js';
import { withDatabaseErrorTranslation } from '../errors/database-error.js';
import { InvariantViolationError } from '../errors/invariant-violation-error.js';
import {
  CATALOGUE_LIST_LIMIT,
  createSimulationCatalogueService,
  type SimulationCatalogueService,
} from '../modules/simulations/catalogue-service.js';
import { loadConfig } from '../plugins/config.js';
import { createLogger } from '../observability/logger.js';

/**
 * Registering an agent, from a terminal.
 *
 * Nothing can be launched until this has run at least once: the API resolves
 * an image digest from the catalogue, and a run without one has nothing to
 * start. Re-running it after a rebuild updates the row in place, and the
 * models it lists are all the agent's: one left out is retired, and what was
 * linked to it moves to the agent's default model.
 *
 *   register --agent claude-code --image agentrail/run-claude-code \
 *            --digest "$(docker image inspect agentrail/run-claude-code:local \
 *                          --format '{{.Id}}')" \
 *            --model anthropic/claude-opus-5
 *
 *   list
 */

const USAGE = `  simulation-catalogue register --agent <name> --image <reference>
                                --digest sha256:<64 hex>
                                --model <provider>/<model>  (repeatable)
                                [--display-name <text>]
  simulation-catalogue list

  The digest is the image's own id, not a tag:
    docker image inspect agentrail/run-claude-code:local --format '{{.Id}}'
`;

type Write = (line: string) => void;

function describeRow(
  row: Awaited<ReturnType<SimulationCatalogueService['list']>>[number],
): string {
  const agent = `${row.agent}${row.agent_deleted_at === null ? '' : ' (retired)'}`;
  const model =
    row.model === null
      ? '(no models)'
      : `${row.provider ?? ''}/${row.model}${row.model_deleted_at === null ? '' : ' (retired)'}`;
  return `${agent}  ${row.image_reference}@${row.image_digest}  ${model}\n`;
}

async function register(
  argv: readonly string[],
  service: SimulationCatalogueService,
  write: Write,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        agent: { type: 'string' },
        'display-name': { type: 'string' },
        image: { type: 'string' },
        digest: { type: 'string' },
        model: { type: 'string', multiple: true },
      },
    }));
  } catch (error: unknown) {
    // A mistyped flag is the operator's mistake and deserves the usage.
    write(`${describe(error)}\n\n${USAGE}`);
    return 2;
  }

  const result = await service.register({
    name: values.agent ?? '',
    ...(values['display-name'] === undefined
      ? {}
      : { displayName: values['display-name'] }),
    imageReference: values.image ?? '',
    imageDigest: values.digest ?? '',
    models: values.model ?? [],
  });

  if (result.kind === 'unsupported_provider') {
    write(
      `provider ${result.provider} has no credential variable, so nothing could launch it\n`,
    );
    return 1;
  }
  if (result.kind === 'no_replacement') {
    const dropped = result.dropped
      .map(({ provider, model }) => `${provider}/${model}`)
      .join(', ');
    const target =
      result.defaultModel === null
        ? `${result.agent} has no default model`
        : `the list does not include ${result.agent}'s default model, ${result.defaultModel}`;
    write(
      `nothing registered: the list leaves out ${dropped}, and scenarios use at least one of them; ${target} to move them to (apps/api/src/modules/simulations/prompt-run-defaults.ts)\n`,
    );
    return 1;
  }

  write(`registered ${result.agent}\n  image  ${result.image}\n`);
  for (const { provider, model } of result.models) {
    write(`  model  ${provider}/${model}\n`);
  }
  for (const { provider, model } of result.retired) {
    write(`  retired  ${provider}/${model}\n`);
  }
  if (result.moved) {
    const { to, scenarios } = result.moved;
    write(
      `  moved  ${String(scenarios)} scenario(s) to ${to.provider}/${to.model}\n`,
    );
  }
  return 0;
}

export async function executeSimulationCatalogue(input: {
  readonly argv: readonly string[];
  readonly service: SimulationCatalogueService;
  readonly write?: Write;
}): Promise<number> {
  const write = input.write ?? ((line) => process.stdout.write(line));
  const [action] = input.argv;

  if (action === 'list') {
    const rows = await input.service.list();
    for (const row of rows) write(describeRow(row));
    if (rows.length === CATALOGUE_LIST_LIMIT) {
      write(`listing stopped at ${String(CATALOGUE_LIST_LIMIT)} rows\n`);
    }
    return 0;
  }
  if (action === 'register') {
    return register(input.argv.slice(1), input.service, write);
  }
  write(USAGE);
  return 2;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runSimulationCatalogueProcess(): Promise<number> {
  const config = loadConfig(process.env);
  // loadConfig always fills it; the type leaves it optional for tests.
  if (config.simulations === undefined) {
    throw new InvariantViolationError(
      'Registering an agent failed: the configuration has no simulation settings',
    );
  }
  const { timeBudgetSeconds } = config.simulations;
  const logger = createLogger(config);
  const database = createApiDatabase(config, (error) => {
    logger.error({ err: error }, 'Catalogue database idle client failed');
  });
  try {
    return await withDatabaseErrorTranslation(() =>
      executeSimulationCatalogue({
        argv: process.argv.slice(2),
        service: createSimulationCatalogueService({
          wakeRunner: config.simulations?.batch
            ? createRunnerWorkPublisher(
                createInngestClient(config, logger),
                createNoopTelemetry(),
              )
            : undefined,
          database: database.db,
          timeBudgetSeconds,
        }),
      }),
    );
  } finally {
    await database.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await runSimulationCatalogueProcess().catch(
    (error: unknown) => {
      process.stderr.write(`${describe(error)}\n`);
      return 1;
    },
  );
}
