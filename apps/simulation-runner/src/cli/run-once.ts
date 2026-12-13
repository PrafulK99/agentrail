import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

import {
  simulationGatewayAddress,
  type SimulationStage,
} from '@agentrail/contracts';
import {
  mintSimulationRunToken,
  simulationRunTokenBaseUrl,
  SIMULATION_RUN_TOKEN_MARGIN_SECONDS,
} from '@agentrail/simulation-tokens';

import { composeRunner } from '../composition.js';
import { readRunnerConfig } from '../config.js';
import { executeRun } from '../execution/execute-run.js';
import { prepareRepository } from '../prepare/prepare-repository.js';

/**
 * One run, from a terminal. The API hands work to the claim loop; this is the
 * operator tool for reproducing a run by hand.
 *
 * It stands in for `agentrail/apps/api`, and the table below is why: resolving an agent
 * name to an image, to its provider, and to the variables that provider's
 * agents expect, is the control plane's job because the control plane owns the
 * catalogue. The claim loop is handed the answers and holds no agent
 * vocabulary of its own -- which is the property that makes adding a third
 * agent zero lines of its code. This table is the exception: an agent needs a
 * row here to be run by hand.
 *
 * **It needs the credential gateway running**, because that is where provider
 * keys are and this tool has none. What it mints is a run token, exactly as
 * the control plane does; a gateway that does not answer means the image never
 * starts the agent, and the run ends `could_not_start` with the image's own
 * words: "the credential gateway did not answer, so the agent was never
 * started".
 *
 * A run from a repository is prepared here first, by the same code a runner
 * prepares one with -- resolved, cloned, built on the local run base with its
 * setup command -- and the run starts from that image through the same copy
 * a claimed run uses. The image is kept on this machine and pushed nowhere.
 */
const PROVIDERS = {
  anthropic: {
    credentialVariable: 'ANTHROPIC_API_KEY',
    baseUrlVariable: 'ANTHROPIC_BASE_URL',
    baseUrlSuffix: '',
  },
  openai: {
    credentialVariable: 'OPENAI_API_KEY',
    baseUrlVariable: 'OPENAI_BASE_URL',
    baseUrlSuffix: '/v1',
  },
  cursor: {
    credentialVariable: 'CURSOR_API_KEY',
    baseUrlVariable: 'CURSOR_API_ENDPOINT',
    baseUrlSuffix: '',
  },
  google: {
    credentialVariable: 'GEMINI_API_KEY',
    baseUrlVariable: 'GOOGLE_GEMINI_BASE_URL',
    baseUrlSuffix: '',
  },
  xai: {
    credentialVariable: 'XAI_API_KEY',
    baseUrlVariable: 'XAI_BASE_URL',
    baseUrlSuffix: '/v1',
  },
  meta: {
    credentialVariable: 'META_API_KEY',
    baseUrlVariable: 'META_BASE_URL',
    baseUrlSuffix: '/v1',
  },
  deepseek: {
    credentialVariable: 'DEEPSEEK_API_KEY',
    baseUrlVariable: 'DEEPSEEK_BASE_URL',
    baseUrlSuffix: '',
  },
} as const;

type ProviderName = keyof typeof PROVIDERS;

/** Every provider whose models a harness open to all of them can be run on. */
const ALL_MODEL_PROVIDERS: readonly ProviderName[] = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'deepseek',
  'meta',
];

/**
 * Each agent's image and the providers it can be run against. An agent with
 * one provider is run against it; one with several (OpenCode, Grok Build, Pi,
 * OpenClaw) is asked which.
 */
const AGENTS: Readonly<
  Record<string, { image: string; providers: readonly ProviderName[] }>
> = {
  'claude-code': {
    image: 'agentrail/run-claude-code:local',
    providers: ['anthropic'],
  },
  codex: { image: 'agentrail/run-codex:local', providers: ['openai'] },
  opencode: {
    image: 'agentrail/run-opencode:local',
    providers: ALL_MODEL_PROVIDERS,
  },
  cursor: { image: 'agentrail/run-cursor:local', providers: ['cursor'] },
  antigravity: {
    image: 'agentrail/run-antigravity:local',
    providers: ['google'],
  },
  'grok-build': {
    image: 'agentrail/run-grok-build:local',
    providers: ['xai', 'anthropic', 'openai', 'deepseek', 'meta'],
  },
  'muse-code': { image: 'agentrail/run-muse-code:local', providers: ['meta'] },
  pi: { image: 'agentrail/run-pi:local', providers: ALL_MODEL_PROVIDERS },
  openclaw: {
    image: 'agentrail/run-openclaw:local',
    providers: ALL_MODEL_PROVIDERS,
  },
};

/** What `images:build` tags the run base as, and what a preparation builds on. */
const LOCAL_BASE_IMAGE = 'agentrail/run-base:local';

/** A flag's value; `parseArgs` gives a boolean only for a flag with none. */
function stringArgument(
  argv: Record<string, string | boolean | undefined>,
  name: string,
): string | undefined {
  const value = argv[name];
  return typeof value === 'string' ? value : undefined;
}

/** The one an agent serves, or the one asked for among those it serves. */
function chosenProvider(
  providers: readonly ProviderName[],
  asked: string | undefined,
): ProviderName | undefined {
  if (asked === undefined && providers.length === 1) return providers[0];
  return providers.find((one) => one === asked);
}

/**
 * What the caller asked for, once it is known to be askable. Reading the
 * arguments is separate from running anything, so that every refusal happens
 * before a machine is touched and the sequence below has nothing left to
 * validate.
 */
interface LaunchRequest {
  readonly image: string;
  readonly provider: string;
  readonly credentialVariable: string;
  readonly baseUrlVariable: string;
  readonly baseUrlSuffix: string;
  readonly model: string;
  readonly promptText: string;
  readonly repository:
    | {
        readonly url: string;
        readonly ref: string;
        readonly setupCommand: string | undefined;
      }
    | undefined;
}

function readLaunchRequest(
  argv: Record<string, string | boolean | undefined>,
): LaunchRequest | string {
  const agentName = stringArgument(argv, 'agent') ?? '';
  const agent = Object.hasOwn(AGENTS, agentName)
    ? AGENTS[agentName]
    : undefined;
  if (agent === undefined) {
    return `--agent must be one of ${Object.keys(AGENTS).join(', ')}`;
  }
  const provider = chosenProvider(
    agent.providers,
    stringArgument(argv, 'provider'),
  );
  if (provider === undefined) {
    return `--provider must be one of ${agent.providers.join(', ')} for ${agentName}`;
  }
  const model = stringArgument(argv, 'model') ?? '';
  if (model.length === 0) return '--model is required';

  // An empty prompt cannot measure anything, so it is refused before a machine
  // is touched rather than producing a run that says nothing.
  const promptText = stringArgument(argv, 'prompt') ?? '';
  if (promptText.length === 0) return '--prompt is required';

  const repository = readRepository(argv);
  if (typeof repository === 'string') return repository;

  return {
    image: agent.image,
    provider,
    ...PROVIDERS[provider],
    model,
    promptText,
    repository,
  };
}

/**
 * `--repository <url>[@<ref>]` and `--setup <command>`. A setup command
 * without a repository is a request nobody can satisfy. A repository without
 * a ref starts from the source host's default branch, resolved to a commit
 * before anything is built. The ref is whatever follows the last `@`; a URL
 * whose only `@` belongs to a credential is refused by the preparation
 * anyway.
 */
function readRepository(
  argv: Record<string, string | boolean | undefined>,
): LaunchRequest['repository'] | string {
  const repository = stringArgument(argv, 'repository');
  const setupCommand = stringArgument(argv, 'setup');
  if (repository === undefined) {
    return setupCommand === undefined
      ? undefined
      : '--setup needs --repository';
  }
  const at = repository.lastIndexOf('@');
  return at === -1
    ? { url: repository, ref: 'HEAD', setupCommand }
    : {
        url: repository.slice(0, at),
        ref: repository.slice(at + 1),
        setupCommand,
      };
}

async function runOnce(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        agent: { type: 'string' },
        provider: { type: 'string' },
        model: { type: 'string' },
        prompt: { type: 'string' },
        repository: { type: 'string' },
        setup: { type: 'string' },
      },
    }));
  } catch (error: unknown) {
    // A mistyped flag is a person's mistake and deserves the usage. Nothing
    // else does: printing it for an unrelated failure claims the operator got
    // the command wrong when they did not.
    return usage(describe(error));
  }

  const launch = readLaunchRequest(values);
  if (typeof launch === 'string') return usage(launch);

  const config = readRunnerConfig(process.env);
  const runId = randomUUID();
  // One execution: this tool makes a single attempt. The API mints a second
  // one when a lease expires and the run is retried, which is why the record
  // is addressed by both and not by the run alone.
  const executionId = randomUUID();
  const startedAt = Date.now();

  // Minted here exactly as the control plane mints it, and worth nothing
  // anywhere else: the gateway checks the signature and the clock, so a tool
  // that shares the secret is not a second way in.
  const token = mintSimulationRunToken({
    secret: config.AGENTRAIL_RUN_TOKEN_SECRET,
    executionId,
    provider: launch.provider,
    expiresAt: new Date(
      startedAt +
        (config.AGENTRAIL_RUN_TIME_BUDGET_SECONDS +
          SIMULATION_RUN_TOKEN_MARGIN_SECONDS) *
          1000,
    ),
  });

  const { container, runDependencies, preparationSteps } = await composeRunner(
    config,
    {
      // Every command is a trace, shown only when asked for.
      command: (line) => {
        if (process.env.AGENTRAIL_RUN_TRACE ?? process.env.ARGUS_RUN_TRACE)
          report('docker', line);
      },
      // Something went wrong. It never changes how the run ended, and it is
      // never silent either.
      problem: (error) => {
        report('problem', error.message);
      },
    },
  );

  // The image a repository run starts from, built here and kept here: the
  // daemon asks the control plane whether a commit is already built and
  // pushes what it builds, and this tool has neither.
  let prepared: { preparedImage: string; commit: string } | undefined;
  if (launch.repository !== undefined) {
    const imageTag = `argus/prepared-local:${executionId}`;
    report(
      'repository',
      `${launch.repository.url} at ${launch.repository.ref}`,
    );
    const outcome = await prepareRepository(
      {
        ...preparationSteps,
        // The local base is built here and is in no registry, so it is only
        // looked for, as a run's image is.
        pullBaseImage: (image) => container.ensureImage(image),
        decide: () => Promise.resolve('build'),
        publish: () =>
          Promise.resolve({ kind: 'published', published: imageTag }),
        problem: (error) => {
          report('problem', error.message);
        },
      },
      {
        url: launch.repository.url,
        ref: launch.repository.ref,
        setupCommand: launch.repository.setupCommand,
        baseImage: LOCAL_BASE_IMAGE,
        imageTag,
      },
      // Nothing stops a preparation here but the process itself.
      new AbortController().signal,
    );
    if (outcome.kind !== 'built') {
      report(
        'not prepared',
        outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      );
      return 1;
    }
    report('prepared', `${imageTag} at ${outcome.commit}`);
    prepared = { preparedImage: imageTag, commit: outcome.commit };
  }

  const result = await executeRun(
    {
      ...runDependencies,
      onStage: (stage: SimulationStage) => {
        report(stage, stage === 'running' ? `argus-run-${executionId}` : '');
      },
    },
    {
      runId,
      executionId,
      promptText: launch.promptText,
      image: launch.image,
      model: launch.model,
      environment: {
        [launch.credentialVariable]: token,
        // Built through the same function the control plane uses, so the one
        // shape the gateway parses has one author. A gateway address ending
        // in `/` would otherwise produce `//r/<token>`, and every call in the
        // run would 404 as an unmounted path.
        [launch.baseUrlVariable]: simulationRunTokenBaseUrl({
          gatewayBaseUrl: config.AGENTRAIL_GATEWAY_URL,
          token,
          suffix: launch.baseUrlSuffix,
        }),
      },
      gateway: simulationGatewayAddress(config.AGENTRAIL_GATEWAY_URL),
      repository: prepared,
      timeBudgetSeconds: config.AGENTRAIL_RUN_TIME_BUDGET_SECONDS,
      recordPrefix: `records/${runId}/${executionId}/`,
      livePrefix: `live/${runId}/${executionId}/`,
      overlayKey: undefined,
      mcpConfig: undefined,
      browserSetup: undefined,
      // No test key, seeds, sign-in, state reads, product hosts or test
      // rules: those come from a workflow or a test, which this tool does not
      // read, so the network record keeps only failed responses' bodies.
      proxy: {
        personaBaseUrl: simulationRunTokenBaseUrl({
          gatewayBaseUrl: config.AGENTRAIL_GATEWAY_URL,
          token,
          suffix: '',
        }),
        productHosts: [],
        rules: [],
        seedRequests: [],
        stateReads: [],
      },
      // The run token is the one secret this run is handed.
      secretValues: [token],
    },
  );

  const elapsed = Math.round((Date.now() - startedAt) / 1000);
  report(
    result.outcome.ending,
    `${result.outcome.cause}    ${String(elapsed)}s`,
  );
  if (result.observedExitCode !== undefined) {
    report('exit', String(result.observedExitCode));
  }
  if (result.repositoryCommit !== undefined) {
    report('commit', result.repositoryCommit);
  }
  // What went wrong on our side, in its own words: the ending above is the
  // sentence a customer reads.
  for (const failure of result.failures) report('failure', failure.message);
  for (const note of result.imageNotes) report('image', note);
  if (result.workspace) report('workspace', result.workspace.root);
  for (const artifact of result.artifacts) {
    report(
      artifact.kind,
      `${artifact.storageKey}  ${String(artifact.byteCount)} bytes  ${artifact.sha256.slice(0, 12)}`,
    );
  }
  for (const [part, state] of Object.entries(result.parts)) {
    report(
      `part ${part}`,
      state.state === 'incomplete' ? `incomplete: ${state.note}` : state.state,
    );
  }

  return result.outcome.ending === 'finished' ? 0 : 1;
}

function report(label: string, detail: string): void {
  process.stderr.write(`  ${label.padEnd(20)}${detail}\n`);
}

function usage(problem: string): number {
  process.stderr.write(
    `${problem}\n\n` +
      '  run-once --agent <name> [--provider <name>] --model <model>\n' +
      '           --prompt <text>\n' +
      '           [--repository <url>[@<branch|tag|commit>]] [--setup <command>]\n\n' +
      '  AGENTRAIL_RUN_TIME_BUDGET_SECONDS  shorten the budget for a stop test\n' +
      '  AGENTRAIL_RUN_TRACE                print every docker command\n',
  );
  return 2;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

process.exitCode = await runOnce().catch((error: unknown) => {
  // Anything reaching here is a real fault -- storage that would not open, a
  // directory that cannot be created -- and is reported as one, in its own
  // words, with the stack kept for whoever has to diagnose it.
  process.stderr.write(`  failed              ${describe(error)}\n`);
  if (error instanceof Error && error.stack) {
    process.stderr.write(`${error.stack}\n`);
  }
  return 1;
});
