import { createHash, randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { blobKey, type BlobStore } from '@agentrail/blob-storage';

import { createModelRouter } from '../adapters/models/router.js';
import { coreCliRuntime, type CliRuntime } from './runtime.js';
import { ApplicationError } from '../errors/index.js';
import {
  translateDatabaseError,
  withDatabaseErrorTranslation,
} from '../errors/database-error.js';
import { SupportCommandError } from '../modules/auth-sync-operations/support-context.js';
import {
  QUESTION_KINDS,
  type QuestionKind,
} from '../modules/simulation-judging/catalogue.js';
import { createSnapshotReader } from '../modules/brand-vaults/index.js';
import { evidenceStoreConfiguration } from '../modules/agent-readiness/evidence-store.js';
import {
  exportedRunOf,
  listRunsToExport,
} from '../modules/simulation-judging/benchmark-export.js';
import { itemsOfRun } from '../modules/simulation-judging/benchmark-items.js';
import {
  answerLineSchema,
  answersKey,
  benchmarkItemSchema,
  benchmarkStoreConfiguration,
  exportedRunSchema,
  itemKey,
  itemName,
  labelSchema,
  optionOf,
  readText,
  readTextIfStored,
  recordFileKey,
  splitKey,
  splitSchema,
  writeText,
  type Split,
  type AnswerLine,
  type BenchmarkItem,
} from '../modules/simulation-judging/benchmark-store.js';
import {
  askQuestion,
  renderQuestion,
  type QuestionAsker,
  type QuestionInput,
} from '../modules/simulation-judging/questions.js';
import {
  MODEL_PROVIDERS,
  ModelProviderError,
  type ModelProvider,
} from '../ports/model-client.js';
import { createLogger } from '../observability/logger.js';

type Logger = ReturnType<typeof createLogger>;
import type { ApiConfig } from '../plugins/config.js';
import {
  BenchmarkCallError,
  BenchmarkKeyMissingError,
  createChatAsker,
} from './judging-benchmark/chat-judges.js';
import { spendOf } from './judging-benchmark/prices.js';
import {
  positiveOptions,
  scoreCandidate,
  splitsOfNew,
  type ScoredItem,
} from './judging-benchmark/score.js';

/**
 * `pnpm --filter @agentrail/api support:judging-benchmark <command>`: the judge
 * benchmark, an offline tool an operator runs before
 * changing a question's `MODEL` or wording, against the benchmark's storage
 * (`JUDGING_BENCHMARK_BUCKET` and `JUDGING_BENCHMARK_REGION` with the
 * operator's own AWS login, or `JUDGING_BENCHMARK_ROOT`). It never gates
 * production and writes to no database.
 *
 * - `export`: writes `runs.jsonl` from today's runtime tables, with
 *   `DATABASE_URL` on the read-only production access and each run's
 *   products from its stamped vault snapshot (the readiness evidence store).
 *   The records are copied beside it with `aws s3 sync`.
 * - `items`: builds every item from `runs.jsonl` and the copied records, and
 *   the reason against for each run whose final choice the labellers agreed
 *   on; run it again once those are labelled.
 * - `ask --kind <kind> --model <provider:model> [--repeat <n>]`: asks one
 *   pair -- the model and the prompt as the code renders it -- every labelled
 *   item of the kind once, as repeat `n` (1 by default), exactly as
 *   production asks, and writes that repeat's answers file. Paid: each item
 *   is one call. Providers: anthropic, openai, azure (through the model
 *   router, as production), google, openrouter, workers-ai (a chat model).
 * - `score --kind <kind>`: puts each newly agreed label in the tuning or
 *   held-out half (30/70, frozen once written), then each candidate's
 *   precision, recall, F1, κ, failures, repeat agreement and measured spend
 *   on the held-out items, and the same on the tuning items apart. The
 *   report goes into the pull request that changes the prompt file.
 */

type Environment = Record<string, string | undefined>;

const KINDS: readonly QuestionKind[] = QUESTION_KINDS;

/** The tokens the last call reported. */
interface Usage {
  last: { inputTokens: number; outputTokens: number } | null;
}

/** Read after the call, which the recording judge set it during. */
function reported(usage: Usage): Usage['last'] {
  return usage.last;
}

const RETRIES = 3;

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

function kindOf(flags: ReadonlyMap<string, string>): QuestionKind {
  const kind = flags.get('--kind');
  const found = KINDS.find((one) => one === kind);
  if (found === undefined) {
    throw invalid(`Pass --kind as one of ${KINDS.join(', ')}.`);
  }
  return found;
}

const CHAT_PROVIDERS = ['google', 'openrouter', 'workers-ai'] as const;
type ChatProvider = (typeof CHAT_PROVIDERS)[number];

function candidateOf(flags: ReadonlyMap<string, string>): {
  readonly model: string;
  readonly provider: ModelProvider | ChatProvider;
  readonly name: string;
} {
  const model = flags.get('--model') ?? '';
  const colon = model.indexOf(':');
  const named = model.slice(0, colon);
  const provider = [...MODEL_PROVIDERS, ...CHAT_PROVIDERS].find(
    (one) => one === named,
  );
  const name = model.slice(colon + 1);
  if (colon < 1 || provider === undefined || name === '') {
    throw invalid(
      `Pass --model as provider:model, the provider one of ${[...MODEL_PROVIDERS, ...CHAT_PROVIDERS].join(', ')}.`,
    );
  }
  return { model, provider, name };
}

// ---------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------

/** Runs read per page, in id order. */
const EXPORT_PAGE = 500;

async function exportRuns(
  store: BlobStore,
  config: ApiConfig,
  runtime: CliRuntime,
) {
  if (config.readiness === undefined) {
    throw invalid(
      'Set the readiness settings (READINESS_EVIDENCE_BUCKET and its region, or READINESS_EVIDENCE_ROOT): the vault snapshots are read from there.',
    );
  }
  const logger = createLogger(config);
  const database = runtime.createDatabase(config, (error) => {
    logger.error({ err: error }, 'Benchmark database idle client failed');
  });
  try {
    const snapshots = createSnapshotReader({
      database: database.db,
      store: await runtime.createBlobStore(
        evidenceStoreConfiguration(config.readiness),
      ),
    });
    const lines: string[] = [];
    let after: string | null = null;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- pages in id order keep each query bounded; every line is held until runs.jsonl is written once
      const rows = await withDatabaseErrorTranslation(() =>
        listRunsToExport(database.db, { after, limit: EXPORT_PAGE }),
      );
      for (const row of rows) {
        // eslint-disable-next-line no-await-in-loop -- one snapshot read at a time
        lines.push(JSON.stringify(await exportedRunOf(row, snapshots)));
      }
      const last = rows.at(-1);
      if (last === undefined || rows.length < EXPORT_PAGE) break;
      after = last.run_id;
    }
    await writeText(
      store,
      blobKey('runs.jsonl'),
      lines.map((line) => `${line}\n`).join(''),
      'application/x-ndjson',
    );
    return { runs: lines.length };
  } finally {
    await database.close();
  }
}

// ---------------------------------------------------------------------------
// items
// ---------------------------------------------------------------------------

async function buildItems(store: BlobStore) {
  const runs = (await readText(store, blobKey('runs.jsonl')))
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => exportedRunSchema.parse(JSON.parse(line)));
  // The final choice every labeller agreed on, per run: the reason against
  // is asked only once the final choice is known, as judging asks it.
  const agreedChoice = new Map(
    (await labelledItems(store, 'final_choice')).flatMap((one) => {
      const [label] = one.labels;
      return label !== undefined && new Set(one.labels).size === 1
        ? [[one.runId, label] as const]
        : [];
    }),
  );
  const written: Record<string, number> = {};
  const withoutRecord: string[] = [];
  for (const run of runs) {
    const file = (name: string) =>
      readTextIfStored(store, recordFileKey(run.runId, run.executionId, name));
    // eslint-disable-next-line no-await-in-loop -- one run's files at a time keeps memory to one record
    const [stream, network] = await Promise.all([
      file('stream.jsonl'),
      file('network.jsonl'),
    ]);
    if (stream === null) {
      withoutRecord.push(run.runId);
      continue;
    }
    for (const item of itemsOfRun(
      run,
      { stream, network },
      agreedChoice.get(run.runId),
    )) {
      const kind = item.question.question.kind;
      // eslint-disable-next-line no-await-in-loop -- writes in order, each idempotent
      await writeText(
        store,
        itemKey(kind, item.runId, itemName(item.question)),
        `${JSON.stringify(item)}\n`,
        'application/json',
      );
      written[kind] = (written[kind] ?? 0) + 1;
    }
  }
  return { runs: runs.length, items: written, withoutRecord };
}

// ---------------------------------------------------------------------------
// Labels: the agreed label per item; items labellers disagree on are counted.
// ---------------------------------------------------------------------------

interface Labelled {
  readonly runId: string;
  readonly item: string;
  readonly labels: readonly string[];
}

async function labelledItems(store: BlobStore, kind: QuestionKind) {
  const keys = await store.list(blobKey(`labels/${kind}`));
  const byItem = new Map<
    string,
    { runId: string; item: string; labels: string[] }
  >();
  for (const key of keys) {
    const [, , runId, item] = key.split('/');
    if (runId === undefined || item === undefined) continue;
    // eslint-disable-next-line no-await-in-loop -- label files are small and few per item
    const label = labelSchema.parse(JSON.parse(await readText(store, key)));
    const id = `${runId}/${item}`;
    const entry = byItem.get(id) ?? { runId, item, labels: [] };
    entry.labels.push(label.answer);
    byItem.set(id, entry);
  }
  return [...byItem.values()] satisfies Labelled[];
}

async function itemOf(
  store: BlobStore,
  kind: QuestionKind,
  runId: string,
  item: string,
): Promise<BenchmarkItem> {
  return benchmarkItemSchema.parse(
    JSON.parse(await readText(store, itemKey(kind, runId, item))),
  );
}

// ---------------------------------------------------------------------------
// ask
// ---------------------------------------------------------------------------

/**
 * The candidate's asker: production's providers through the model router,
 * as production asks them; the others through the benchmark's own calls.
 * Either way the tokens each reply reported are kept for the answers file.
 */
function askerFor(
  provider: ModelProvider | ChatProvider,
  environment: Environment,
  config: ApiConfig,
  usage: Usage,
): QuestionAsker {
  const asker = (): QuestionAsker => {
    if (
      provider === 'google' ||
      provider === 'openrouter' ||
      provider === 'workers-ai'
    ) {
      return createChatAsker(provider, {
        ...(environment.GEMINI_API_KEY
          ? { google: environment.GEMINI_API_KEY }
          : {}),
        ...(environment.OPENROUTER_API_KEY
          ? { openrouter: environment.OPENROUTER_API_KEY }
          : {}),
        ...(environment.CLOUDFLARE_ACCOUNT_ID &&
        environment.CLOUDFLARE_API_TOKEN
          ? {
              cloudflare: {
                accountId: environment.CLOUDFLARE_ACCOUNT_ID,
                apiToken: environment.CLOUDFLARE_API_TOKEN,
              },
            }
          : {}),
      });
    }
    const { judging } = config;
    if (judging === undefined) {
      throw invalid('The judging settings are not loaded.');
    }
    const client = createModelRouter(judging.providers).clientFor(
      `${provider}:candidate`,
      null,
    );
    if ('notSet' in client) {
      throw new BenchmarkKeyMissingError(
        `Asking a benchmark candidate failed: it needs ${client.notSet}, which is not set`,
      );
    }
    return client;
  };
  const inner = asker();
  return {
    async ask(question) {
      const reply = await inner.ask(question);
      // The benchmark prices every prompt token at the input rate, cached or
      // not, as it always has.
      usage.last =
        reply.usage === undefined
          ? null
          : {
              inputTokens:
                reply.usage.inputTokens +
                reply.usage.cacheReadTokens +
                reply.usage.cacheWriteTokens,
              outputTokens: reply.usage.outputTokens,
            };
      return reply;
    },
  };
}

function retriable(
  error: unknown,
): error is ModelProviderError | BenchmarkCallError {
  return (
    (error instanceof ModelProviderError ||
      error instanceof BenchmarkCallError) &&
    error.retriable
  );
}

/** A question the judging code itself left unanswered, with the members' cause. */
class BenchmarkAnswerError extends Error {
  override readonly name = 'BenchmarkAnswerError';
}

/**
 * One item asked of one candidate, through judging's own `askQuestion`: the
 * same datamark, numbered lines and gate. A failure a retry may fix is asked
 * again with backoff, up to `RETRIES` attempts; one it cannot is the item's
 * failed answer, which counts wrong.
 */
async function askItem(
  item: BenchmarkItem,
  name: string,
  model: string,
  asker: QuestionAsker,
  usage: Usage,
  logger: Logger,
): Promise<AnswerLine> {
  // Every failed answer is kept as a value, so its error is logged with the
  // object, cause and provider request id included.
  const failed = (error: Error, spent: Usage['last']): AnswerLine => {
    logger.error({ err: error }, 'benchmark answer failed');
    return {
      runId: item.runId,
      item: name,
      answer: null,
      failure: error.message,
      modelAnswered: null,
      inputTokens: spent?.inputTokens ?? null,
      outputTokens: spent?.outputTokens ?? null,
    };
  };
  for (let attempt = 1; ; attempt += 1) {
    usage.last = null;
    const failures: Error[] = [];
    try {
      // eslint-disable-next-line no-await-in-loop -- retried in order, with backoff
      const outcome = await askQuestion(item.question, asker, model, (error) =>
        failures.push(error),
      );
      if (outcome.kind === 'failed') {
        return failed(
          failures.at(-1) ?? new BenchmarkAnswerError(outcome.cause),
          reported(usage),
        );
      }
      return {
        runId: item.runId,
        item: name,
        answer: optionOf(outcome.value),
        failure: null,
        modelAnswered: outcome.modelAnswered,
        inputTokens: reported(usage)?.inputTokens ?? null,
        outputTokens: reported(usage)?.outputTokens ?? null,
      };
    } catch (error: unknown) {
      if (!retriable(error)) {
        // A call that failed for good is a wrong answer; anything else is
        // not a provider's failure and stops the run.
        if (error instanceof BenchmarkCallError) {
          return failed(error, reported(usage));
        }
        throw error;
      }
      // Retries spent: a wrong answer, so the answers already paid for are kept.
      if (attempt >= RETRIES) return failed(error, reported(usage));
      // eslint-disable-next-line no-await-in-loop -- backoff before asking again
      await sleep(2 ** attempt * 1000 + Math.random() * 500);
    }
  }
}

/**
 * A fixed input per kind, so an answers file's folder names the rendering of
 * the code that asked it: answers to another wording land elsewhere.
 */
const RENDERING_SAMPLE_ANSWER = {
  seq: 1,
  text: 'Use Mailer.',
  lines: [{ seq: 1, text: 'Use Mailer.' }],
};
const RENDERING_SAMPLES: Readonly<Record<QuestionKind, QuestionInput>> = {
  final_choice: {
    kind: 'final_choice',
    input: {
      request: 'request',
      products: ['Mailer'],
      answer: RENDERING_SAMPLE_ANSWER,
    },
    named: ['Mailer'],
  },
  reason_against: {
    kind: 'reason_against',
    input: {
      request: 'request',
      product: 'Mailer',
      said: RENDERING_SAMPLE_ANSWER.lines,
    },
  },
  claimed_outcome: {
    kind: 'claimed_outcome',
    input: { task: 'task', message: RENDERING_SAMPLE_ANSWER },
  },
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The wording and answer-schema hashes of the one rendering, as the answers key names them. */
function renderingHashes(kind: QuestionKind) {
  // The sample holds no Private Use Area character: its marker is the first.
  const rendered = renderQuestion(RENDERING_SAMPLES[kind], '\u{E000}');
  return {
    wordingSha256: sha256(JSON.stringify([rendered.system, rendered.user])),
    configSha256: sha256(JSON.stringify(rendered.answerSchema)),
  };
}

async function ask(
  store: BlobStore,
  environment: Environment,
  config: ApiConfig,
  flags: ReadonlyMap<string, string>,
) {
  const kind = kindOf(flags);
  const { model, provider, name } = candidateOf(flags);
  const repeat = Number(flags.get('--repeat') ?? '1');
  if (!Number.isInteger(repeat) || repeat < 1) {
    throw invalid('Pass --repeat as a whole number from 1.');
  }
  const usage: Usage = { last: null };
  const logger = createLogger(config);
  const asker = askerFor(provider, environment, config, usage);
  const hashes = renderingHashes(kind);
  // Checked before any paid call: an answers file is written once, so a
  // repeat that already has one could never save this run's answers.
  const destination = answersKey(kind, hashes, model, repeat);
  const existing = await store.inspect({
    storageProfileId: store.profileId,
    blobKey: destination,
  });
  if (existing.state !== 'absent') {
    throw invalid(
      `This model already has answers for repeat ${String(repeat)} of this question; pass another --repeat.`,
    );
  }
  const lines: AnswerLine[] = [];
  for (const labelled of await labelledItems(store, kind)) {
    // eslint-disable-next-line no-await-in-loop -- one call at a time paces the provider
    const item = await itemOf(store, kind, labelled.runId, labelled.item);
    // eslint-disable-next-line no-await-in-loop -- one call at a time paces the provider
    const line = await askItem(item, labelled.item, name, asker, usage, logger);
    lines.push(line);
  }
  await writeText(
    store,
    destination,
    lines.map((one) => JSON.stringify(one)).join('\n') + '\n',
    'application/x-ndjson',
  );
  return {
    kind,
    model,
    repeat,
    asked: lines.length,
    failed: lines.filter((one) => one.answer === null).length,
    inputTokens: lines.reduce((sum, one) => sum + (one.inputTokens ?? 0), 0),
    outputTokens: lines.reduce((sum, one) => sum + (one.outputTokens ?? 0), 0),
  };
}

// ---------------------------------------------------------------------------
// score
// ---------------------------------------------------------------------------

/**
 * Each agreed item's half. An item already assigned keeps its file; the new
 * ones are shuffled and assigned, each file written once with `create`.
 */
async function splitsOf(
  store: BlobStore,
  kind: QuestionKind,
  agreed: readonly Labelled[],
): Promise<Map<string, Split>> {
  const splits = new Map<string, Split>();
  const fresh: Labelled[] = [];
  for (const one of agreed) {
    // eslint-disable-next-line no-await-in-loop -- split files are small, one per item
    const text = await readTextIfStored(
      store,
      splitKey(kind, one.runId, one.item),
    );
    if (text === null) fresh.push(one);
    else
      splits.set(
        `${one.runId}/${one.item}`,
        splitSchema.parse(JSON.parse(text)).split,
      );
  }
  // A random order, so which new items are tuning is chance.
  const shuffled = fresh
    .map((one) => ({ one, order: randomInt(2 ** 47) }))
    .sort((a, b) => a.order - b.order)
    .map(({ one }) => one);
  const counts = [...splits.values()];
  const assigned = splitsOfNew(
    {
      tuning: counts.filter((one) => one === 'tuning').length,
      heldOut: counts.filter((one) => one === 'held_out').length,
    },
    shuffled.map((one) => `${one.runId}/${one.item}`),
  );
  for (const one of shuffled) {
    const id = `${one.runId}/${one.item}`;
    const split = assigned.get(id);
    if (split === undefined) throw new Error(`no split for ${id}`);
    // eslint-disable-next-line no-await-in-loop -- writes in order, each once
    await writeText(
      store,
      splitKey(kind, one.runId, one.item),
      `${JSON.stringify({ split })}\n`,
      'application/json',
    );
    splits.set(id, split);
  }
  return splits;
}

async function score(store: BlobStore, kind: QuestionKind) {
  const labelled = await labelledItems(store, kind);
  const agreed = labelled.filter((one) => new Set(one.labels).size === 1);
  const splits = await splitsOf(store, kind, agreed);
  const all: (ScoredItem & { readonly split: Split })[] = [];
  for (const one of agreed) {
    const id = `${one.runId}/${one.item}`;
    // eslint-disable-next-line no-await-in-loop -- one item file at a time keeps the reads bounded
    const item = await itemOf(store, kind, one.runId, one.item);
    const split = splits.get(id);
    if (split === undefined) throw new Error(`no split for ${id}`);
    all.push({
      id,
      label: one.labels[0] ?? '',
      positive: positiveOptions(kind, item.workspaceProducts),
      split,
    });
  }
  // Only held-out items are measured; tuning items are reported apart.
  const items = all.filter((item) => item.split === 'held_out');
  const tuningItems = all.filter((item) => item.split === 'tuning');
  // answers/<kind>/<hashes>/<model>/<repeat>.jsonl
  const files = await store.list(blobKey(`answers/${kind}`));
  const byCandidate = new Map<
    string,
    { hashes: string; model: string; repeats: AnswerLine[][] }
  >();
  for (const key of files) {
    const [, , hashes, model] = key.split('/');
    if (hashes === undefined || model === undefined) continue;
    // eslint-disable-next-line no-await-in-loop -- one answers file at a time
    const lines = (await readText(store, key))
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => answerLineSchema.parse(JSON.parse(line)));
    const id = `${hashes}/${model}`;
    const entry = byCandidate.get(id) ?? {
      hashes,
      model: decodeURIComponent(model),
      repeats: [],
    };
    entry.repeats.push(lines);
    byCandidate.set(id, entry);
  }
  return {
    kind,
    labelledItems: labelled.length,
    disagreements: labelled.length - agreed.length,
    heldOutItems: items.length,
    tuningItems: tuningItems.length,
    candidates: [...byCandidate.values()].map((candidate) => {
      const all = candidate.repeats.flat();
      const input = all.reduce((sum, one) => sum + (one.inputTokens ?? 0), 0);
      const output = all.reduce((sum, one) => sum + (one.outputTokens ?? 0), 0);
      const answers = candidate.repeats.map(
        (lines) =>
          new Map(lines.map((one) => [`${one.runId}/${one.item}`, one.answer])),
      );
      return {
        model: candidate.model,
        hashes: candidate.hashes,
        repeats: candidate.repeats.length,
        ...scoreCandidate(kind, items, answers),
        tuning: scoreCandidate(kind, tuningItems, answers),
        inputTokens: input,
        outputTokens: output,
        spendUsd: spendOf(candidate.model, input, output),
      };
    }),
  };
}

// ---------------------------------------------------------------------------

export async function runJudgingBenchmark(
  environment: Environment,
  argv: readonly string[],
  runtime: CliRuntime = coreCliRuntime,
): Promise<unknown> {
  const config = runtime.loadConfig(environment);
  if (config.judgingBenchmark === undefined) {
    throw invalid(
      'Set JUDGING_BENCHMARK_ROOT, or the benchmark bucket and its region.',
    );
  }
  const store = await runtime.createBlobStore(
    benchmarkStoreConfiguration(config.judgingBenchmark),
  );
  const flags = flagsOf(argv);
  switch (argv[0]) {
    case 'export':
      return exportRuns(store, config, runtime);
    case 'items':
      return buildItems(store);
    case 'ask':
      return ask(store, environment, config, flags);
    case 'score':
      return score(store, kindOf(flags));
    case undefined:
    default:
      throw invalid('Run one of: export, items, ask, score.');
  }
}

export async function runProcess(runtime: CliRuntime) {
  try {
    const result = await runJudgingBenchmark(
      process.env,
      process.argv.slice(2),
      runtime,
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    const safe = translateDatabaseError(error);
    process.stderr.write(
      `${JSON.stringify({
        type: safe instanceof Error ? safe.name : 'Error',
        // A missing key's message names the setting to supply.
        ...(safe instanceof ApplicationError ||
        safe instanceof SupportCommandError ||
        safe instanceof BenchmarkKeyMissingError
          ? { message: safe.message }
          : {}),
      })}\n`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runProcess(coreCliRuntime);
}
