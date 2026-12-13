import { createRunnerWorkPublisher } from '../inngest/publishers/runner-work-publisher.js';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  attemptRecorderInputSchema,
  brandAttemptKindSchema,
  simulationSurfaceSchema,
} from '@agentrail/contracts';
import Fastify from 'fastify';
import { z } from 'zod';

import { createAgentMailClient } from '../adapters/agentmail/agentmail-client.js';
import { createModelRouter } from '../adapters/models/router.js';
import type { DiscoverySandboxes } from '../ports/discovery-sandbox.js';
import { coreCliRuntime, type CliRuntime } from './runtime.js';
import { errorHandlerPlugin } from '../errors/error-handler.js';
import {
  ConfigurationError,
  InvariantViolationError,
} from '../errors/index.js';
import { createInngestClient } from '../inngest/client.js';
import { createAttemptReportedPublisher } from '../inngest/publishers/attempt-reported-publisher.js';
import { createGettingInRequestedPublisher } from '../inngest/publishers/brand-discovery-publisher.js';
import {
  ATTEMPT_CAUSES,
  attemptInternalRoutes,
  createAttemptService,
  createGettingInService,
  exploreKind,
  gettingInInternalRoutes,
  type AttemptKinds,
} from '../modules/brand-vaults/attempts/index.js';
import { createSnapshotReader } from '../modules/brand-vaults/index.js';
import { evidenceStoreConfiguration } from '../modules/agent-readiness/evidence-store.js';
import {
  attemptRequested,
  GETTING_IN_REASONS,
} from '../modules/brand-vaults/attempts/attempt-events.js';
import {
  choose,
  gettingInKind,
  readGettingInRecord,
  rowNameOf,
  rowsFor,
  targetsOf,
  windowStartOf,
  type GettingInTarget,
} from '../modules/brand-vaults/attempts/getting-in-task.js';
import {
  canMakeOrTest,
  KEYS_NO_SESSION_CAUSE,
  keysKind,
  readKeySurfaces,
} from '../modules/brand-vaults/attempts/keys-task.js';
import { openSimulationRecordStore } from '../modules/simulations/index.js';
import { createLogger } from '../observability/logger.js';
import { createNoopTelemetry } from '../observability/reporter.js';
import { requestContextPlugin } from '../plugins/request-context.js';
import { schemaPlugin } from '../plugins/schema.js';
import {
  BRAND_DISCOVERY_MODEL_ROUTES,
  type BrandDiscoveryRole,
} from '../plugins/config.js';

/**
 * Runs one brand discovery attempt with a task given by hand, so each acting
 * prompt is proven alone on real products before the function that runs it
 * exists. It calls the
 * service methods the attempt function's steps call -- `open`, `start`, then
 * the row -- and prints the row once it ends. Not a product path.
 *
 *   brand-attempt \
 *     --org <id> --workspace <id> --kind job --task task.json --port 3031
 *
 * The task file: the agent's task (`prompt`, `maxTurns`, `browser`,
 * `productHosts`, `tools`, `secrets`, `saveBrowserState`, `environment`,
 * `mcpServers`, and optionally `browserState`, `mailWaitMs`), plus `role`,
 * `timeBudgetMs`, `literalFields` and, for a job, `stepsInOrder`.
 *
 * The command serves the attempt's own routes (`attemptInternalRoutes`) on
 * `--port`, with this command's service and its one task: the API server's
 * kind registry holds only the kinds the product runs, so a report for a
 * task given by hand is checked here, where the task is. The sandbox reaches
 * them at `API_PUBLIC_URL`, so that address is a tunnel to `--port`
 * (`ngrok http 3031`), as for agent journeys; no API server need run.
 *
 * Getting in, as the product runs it: `--kind getting_in` with no `--task`
 * builds the task with the real ladder, prompts and secrets (the workspace's
 * address, a stored login and state), opens the attempt for the target
 * `--surface` names (`website`, the default, or `web_app` / `sign_up`, the
 * record's first), serves getting in's mail, credential and browser-state
 * routes beside the attempt's, and deletes the attempt's mail when it ends,
 * as `brand-vault-getting-in` does. It needs the AgentMail key.
 * `--reason invite_sent` runs it as after "I've sent the invite" (the
 * sign-up agent reads the invitation from the mail); the default is no
 * reason, as at website entry.
 *
 * Keys, as the product runs it: `--kind keys` with no `--task` builds the
 * key maker's task for the surface `--surface` (`api` or `mcp_server`) of
 * the line `--product` (omit it for a surface filed under the company), and
 * serves the credential route beside the attempt's, as `brand-vault-keys`
 * does for one surface.
 *
 * A task given by hand that lists `read_mail` gets getting in's routes too,
 * so its mail reads are answered (the service still decides which kinds may
 * read).
 */

const taskFileSchema = attemptRecorderInputSchema
  .pick({
    prompt: true,
    maxTurns: true,
    browser: true,
    productHosts: true,
    tools: true,
    secrets: true,
    browserState: true,
    saveBrowserState: true,
    environment: true,
    mcpServers: true,
    mailWaitMs: true,
    timeBudgetMs: true,
    literalFields: true,
    outcomeFiles: true,
    stepsInOrder: true,
  })
  .extend({
    role: z.enum(
      Object.keys(BRAND_DISCOVERY_MODEL_ROUTES) as [
        BrandDiscoveryRole,
        ...BrandDiscoveryRole[],
      ],
    ),
  })
  .strict();

/** How often the row is read while the attempt runs. */
const POLL_MS = 10_000;

export async function runBrandAttempt(
  environment: NodeJS.ProcessEnv,
  argv: readonly string[],
  createSandboxes: (config: {
    token: string;
    teamId: string;
    projectId: string;
    image: string;
  }) => DiscoverySandboxes,
  runtime: CliRuntime = coreCliRuntime,
) {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      org: { type: 'string' },
      workspace: { type: 'string' },
      kind: { type: 'string' },
      task: { type: 'string' },
      port: { type: 'string' },
      product: { type: 'string' },
      capability: { type: 'string' },
      surface: { type: 'string' },
      reason: { type: 'string' },
    },
    strict: true,
  });
  const scope = {
    orgId: z.uuid().parse(values.org),
    workspaceId: z.uuid().parse(values.workspace),
  };
  const kind = brandAttemptKindSchema.parse(values.kind);
  const realGettingIn = kind === 'getting_in' && values.task === undefined;
  const reason =
    values.reason === undefined
      ? undefined
      : z.enum(GETTING_IN_REASONS).parse(values.reason);
  const realKeys = kind === 'keys' && values.task === undefined;
  const realExplore = kind === 'explore' && values.task === undefined;
  const handTask =
    realGettingIn || realKeys || realExplore
      ? undefined
      : taskFileSchema.parse(
          JSON.parse(await readFile(z.string().parse(values.task), 'utf8')),
        );

  const config = runtime.loadConfig(environment);
  const discovery = config.brandDiscovery;
  const journeys = config.agentJourneys;
  if (discovery === undefined || journeys === undefined)
    throw new ConfigurationError(
      'BRAND_DISCOVERY_IMAGE and BRAND_DISCOVERY_TOKEN_SECRET must be set to run an attempt',
    );
  if (journeys.vercel === undefined)
    throw new ConfigurationError(
      'The Cloud brand-attempt command requires Vercel sandbox settings',
    );
  const logger = createLogger(config);
  const store =
    config.simulations &&
    (await openSimulationRecordStore(
      config.simulations,
      logger,
      createNoopTelemetry(),
      runtime.createBlobStore,
    ));
  if (!store)
    throw new ConfigurationError(
      'The simulations record store (SIMULATION_RECORD_ROOT) could not be opened',
    );
  const database = runtime.createDatabase(config, (error) => {
    logger.error({ err: error }, 'database pool error');
  });
  const agentMail = config.simulationPersona?.agentMail;
  const inbox =
    agentMail === undefined ? undefined : createAgentMailClient(agentMail);
  if (
    realGettingIn &&
    (inbox === undefined || config.simulations === undefined)
  )
    throw new ConfigurationError(
      'AGENTMAIL_API_KEY and the simulations settings must be set to run getting in',
    );
  let kinds: AttemptKinds;
  if (realExplore) {
    if (config.readiness === undefined)
      throw new ConfigurationError(
        'The readiness settings (READINESS_EVIDENCE_BUCKET and its region, or READINESS_EVIDENCE_ROOT) must be set to explore: the brand record is read from there',
      );
    kinds = {
      explore: exploreKind({
        database: database.db,
        tokenKey: z
          .instanceof(Buffer)
          .parse(config.simulations?.testCredentialKey),
        inbox,
        snapshots: createSnapshotReader({
          database: database.db,
          store: await runtime.createBlobStore(
            evidenceStoreConfiguration(config.readiness),
          ),
        }),
      }),
    };
  } else if (realKeys) {
    kinds = {
      keys: keysKind({
        database: database.db,
        tokenKey: z
          .instanceof(Buffer)
          .parse(config.simulations?.testCredentialKey),
        inbox,
      }),
    };
  } else if (handTask === undefined) {
    kinds = {
      getting_in: gettingInKind({
        database: database.db,
        tokenKey: z
          .instanceof(Buffer)
          .parse(config.simulations?.testCredentialKey),
        inbox,
      }),
    };
  } else {
    const { timeBudgetMs, literalFields, stepsInOrder } = handTask;
    // The task the attempt is handed: the file less what the kind's entry
    // holds (its time budget, literal fields and step order) and the model
    // role.
    const task = taskFileSchema
      .omit({
        timeBudgetMs: true,
        literalFields: true,
        stepsInOrder: true,
        role: true,
      })
      .strip()
      .parse(handTask);
    kinds = {
      [kind]: {
        timeBudgetMs,
        literalFields,
        ...(stepsInOrder === undefined ? {} : { stepsInOrder }),
        build: () => Promise.resolve(task),
        productHostsOf: () => Promise.resolve(task.productHosts),
        outcomeFilesOf: () => task.outcomeFiles,
      },
    };
  }
  const wakeRunner = config.inngest?.eventKey
    ? createRunnerWorkPublisher(
        createInngestClient(config, logger),
        createNoopTelemetry(),
      )
    : undefined;
  const attempts = createAttemptService({
    wakeRunner,
    database: database.db,
    store,
    sandboxes: createSandboxes({
      ...journeys.vercel,
      image: discovery.image,
    }),
    kinds,
    models: createModelRouter(discovery.providers),
    publisher: createAttemptReportedPublisher(
      createInngestClient(config, logger),
    ),
    settings: {
      tokenSecret: discovery.tokenSecret,
      publicUrl: journeys.publicUrl,
      marginSeconds: discovery.marginSeconds,
      routes: discovery.routes,
    },
  });

  // The attempt's routes, served from this process: the same plugin, error
  // contract and request context the API registers them with.
  const routes = Fastify({ loggerInstance: logger });
  await routes.register(schemaPlugin);
  await routes.register(requestContextPlugin);
  await routes.register(errorHandlerPlugin, {
    telemetry: createNoopTelemetry(),
  });
  await routes.register(attemptInternalRoutes, {
    attempts,
    reportFailure: (error) => {
      logger.error({ err: error }, 'the attempt route refused a report');
    },
  });
  // Getting in's mail, credential and browser-state routes: for the real
  // getting-in and keys tasks, and for a task given by hand that reads mail.
  if (realGettingIn || realKeys || handTask?.tools.includes('read_mail'))
    await routes.register(gettingInInternalRoutes, {
      gettingIn: createGettingInService({
        wakeRunner,
        database: database.db,
        tokenKey: z
          .instanceof(Buffer)
          .parse(config.simulations?.testCredentialKey),
        inbox,
        publisher: createGettingInRequestedPublisher(
          createInngestClient(config, logger),
        ),
      }),
      tokenSecret: discovery.tokenSecret,
    });
  await routes.listen({
    host: '127.0.0.1',
    port: z.coerce.number().int().positive().parse(values.port),
  });

  try {
    const opening = realGettingIn
      ? await gettingInOpening(database.db, scope, inbox, values.surface)
      : undefined;
    if (opening?.kind === 'waiting') {
      process.stdout.write(`${JSON.stringify(opening)}\n`);
      return;
    }
    // Exactly one of the two is set: getting in as the product runs it, or
    // the task file's.
    const role =
      opening?.kind === 'open'
        ? opening.role
        : realKeys
          ? ('keyMaker' as const)
          : handTask?.role;
    if (role === undefined)
      throw new ConfigurationError(
        'No role: give --task, or --kind getting_in or keys',
      );
    const opened = await attempts.open(
      scope,
      {
        kind,
        role,
        productKey: opening?.productKey ?? values.product ?? null,
        capabilityKey: values.capability ?? null,
        surface:
          opening?.surface ??
          (values.surface === undefined
            ? null
            : simulationSurfaceSchema.parse(values.surface)),
      },
      // No Inngest run opens it: the gone-runs sweep leaves it alone.
      null,
    );
    if (opened.kind === 'held') {
      process.stdout.write(`${JSON.stringify(opened)}\n`);
      return;
    }
    const { attemptId } = opened;
    process.stdout.write(`${JSON.stringify({ attemptId })}\n`);
    if (realKeys) {
      // Nothing to make a key from: ended as brand-vault-keys ends it.
      const { targets } = await readKeySurfaces(database.db, scope);
      const target = targets.find(
        (one) =>
          one.surface.kind === values.surface &&
          one.surface.productKey === (values.product ?? null),
      );
      if (target !== undefined && !canMakeOrTest(target)) {
        await attempts.end(scope, attemptId, KEYS_NO_SESSION_CAUSE);
        process.stdout.write(
          `${JSON.stringify(await attempts.find(scope, attemptId))}\n`,
        );
        return;
      }
    }
    let timeLimitMs: number | undefined;
    while (timeLimitMs === undefined) {
      // eslint-disable-next-line no-await-in-loop -- one start at a time, as the function's steps
      const started = await attempts.start(
        scope,
        attemptId,
        reason === undefined
          ? undefined
          : attemptRequested({
              ...scope,
              attemptId,
              parentRunId: 'brand-attempt-cli',
              // An operator's own try may make the account it validates.
              gettingIn: { reason, canSignUp: true },
            }),
      );
      if (started.kind === 'started') timeLimitMs = started.timeLimitMs;
      else if (started.kind === 'busy') {
        const until =
          started.retryAt === null
            ? Date.now() + 60_000
            : Date.parse(started.retryAt);
        // eslint-disable-next-line no-await-in-loop -- waits on Vercel, as the function does
        await sleep(Math.max(0, until - Date.now()));
      } else {
        if (started.kind === 'not_started') {
          process.stderr.write(`${started.error.message}\n`);
          await attempts.end(scope, attemptId, ATTEMPT_CAUSES.notStarted);
        }
        await attempts.stop(attemptId);
        process.stdout.write(
          `${JSON.stringify(await attempts.find(scope, attemptId))}\n`,
        );
        return;
      }
    }
    const deadline = Date.now() + timeLimitMs + discovery.marginSeconds * 1000;
    // eslint-disable-next-line no-await-in-loop -- polls the row until it ends
    while ((await attempts.find(scope, attemptId)).ended_at === null) {
      if (Date.now() > deadline) {
        await attempts.settle(scope, attemptId);
        break;
      }
      // eslint-disable-next-line no-await-in-loop -- see above
      await sleep(POLL_MS);
    }
    await attempts.stop(attemptId);
    if (opening !== undefined && inbox !== undefined) {
      // As brand-vault-getting-in does when the attempt ends.
      const record = await readGettingInRecord(database.db, scope);
      const row = record.rows.find((one) => one.id === attemptId);
      if (row !== undefined)
        await inbox.deleteMessages(
          inbox.addressOf(scope.workspaceId),
          windowStartOf(row, rowsFor(opening.target, record.rows)),
        );
    }
    process.stdout.write(
      `${JSON.stringify(await attempts.find(scope, attemptId))}\n`,
    );
  } finally {
    await routes.close();
    await database.close();
  }
}

/**
 * Getting in's target and ladder line, as `brand-vault-getting-in` opens
 * them: the website, or the record's first surface of the kind named.
 */
async function gettingInOpening(
  database: Parameters<typeof readGettingInRecord>[0],
  scope: { readonly orgId: string; readonly workspaceId: string },
  inbox: { addressOf(id: string): string } | undefined,
  surface: string | undefined,
) {
  const record = await readGettingInRecord(database, scope);
  const named = surface ?? 'website';
  const target: GettingInTarget | undefined =
    named === 'website'
      ? targetsOf({
          reason: 'website_saved',
          surfaceEntityId: undefined,
          website: record.website,
          surfaces: record.surfaces,
          credentials: record.credentials,
          rows: [],
        })[0]
      : record.surfaces
          .filter((one) => one.kind === named)
          .map((one): GettingInTarget => ({ kind: one.kind, surface: one }))[0];
  if (target === undefined || inbox === undefined)
    throw new ConfigurationError(
      `The workspace has no ${named} to get into, or no inbox is set`,
    );
  const choice = choose({
    target,
    credentials: record.credentials,
    rows: rowsFor(target, record.rows),
    address: inbox.addressOf(scope.workspaceId),
    now: new Date(),
    // An operator's own try: it may make the account, refused or not.
    canSignUp: true,
    refused: false,
  });
  if (choice.kind === 'waiting')
    return { kind: 'waiting' as const, until: choice.until };
  if (choice.kind === 'skipped')
    throw new InvariantViolationError(
      'An operator try with canSignUp is never skipped',
    );
  return {
    kind: 'open' as const,
    target,
    role: choice.role,
    ...rowNameOf(target),
  };
}
