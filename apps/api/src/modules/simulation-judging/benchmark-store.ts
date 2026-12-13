import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import {
  BlobNotFoundError,
  blobIntegrity,
  blobKey,
  storageProfileId,
  type BlobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import type { BlobStoreConfiguration } from '@agentrail/blob-storage/construction';
import {
  ALIAS_SCOPES,
  SIMULATION_CLAIMED_OUTCOMES,
  SIMULATION_OUTCOMES,
} from '@agentrail/contracts';
import { z } from 'zod';

import { ConfigurationError } from '../../errors/configuration-error.js';
import type { JudgingBenchmarkStorage } from '../../plugins/config.js';
import type { AskedKind } from './catalogue.js';
import { JOB_DONE_ANSWERS } from '../../prompts/simulation-judging/job-done.js';
import type { AnswerValue, PlannedQuestion } from './questions.js';

/**
 * The judge benchmark's storage: the operator's export of the
 * old runs, their copied records, the items built from them, one file per
 * label and the candidates' answers. The admin panel's labelling page and
 * `support:judging-benchmark` read the same place.
 *
 * ```
 * runs.jsonl                                       the export, one run per line
 * runs/<runId>/<executionId>/stream.jsonl, ...     the copied record
 * items/<kind>/<runId>/<item>.json                 one question about one run
 * labels/<kind>/<runId>/<item>/<labeller>.json     one labeller's answer
 * splits/<kind>/<runId>/<item>.json                tuning or held-out, frozen once written
 * answers/<kind>/<wording>-<config>/<model>/<repeat>.jsonl
 * ```
 */

export function benchmarkStoreConfiguration(
  storage: JudgingBenchmarkStorage,
): BlobStoreConfiguration {
  const profileId = storageProfileId('judging-benchmark');
  if (storage.bucket === undefined) {
    return { backend: 'filesystem', profileId, rootDirectory: storage.root };
  }
  if (storage.region === undefined) {
    throw new ConfigurationError(
      'JUDGING_BENCHMARK_BUCKET is set, so JUDGING_BENCHMARK_REGION has to be too',
    );
  }
  // No credential here: the AWS SDK uses this process's own role or login.
  return {
    backend: 's3-compatible',
    profileId,
    bucket: storage.bucket,
    region: storage.region,
  };
}

// ---------------------------------------------------------------------------
// The export (`support:judging-benchmark export`): today's runtime tables,
// read through the read-only production access, with each run's products
// from the vault version it stamped.
// ---------------------------------------------------------------------------

const scopedTextSchema = z.object({
  text: z.string(),
  scope: z.enum(ALIAS_SCOPES),
});

/** A product of the stamped vault version, as judging names it (`namedProductsOf`). */
const exportedProductSchema = z.object({
  key: z.string(),
  kind: z.enum(['workspace_product', 'competitor']),
  names: z.array(scopedTextSchema),
  aliases: z.array(scopedTextSchema),
  hosts: z.array(z.string()),
  apiScopes: z.array(
    z.object({ host: z.string(), path: z.string().nullable() }),
  ),
  packages: z.array(z.string()),
  binaries: z.array(z.string()),
  servers: z.array(z.string()),
});

export const exportedRunSchema = z.object({
  runId: z.uuid(),
  /** The run's current attempt. */
  executionId: z.uuid(),
  request: z.string(),
  agent: z.string(),
  provider: z.string(),
  model: z.string(),
  scenarioKind: z.string().nullable(),
  /** The run's current code-decided outcome; null for a run with no workflow version. */
  outcome: z.enum(SIMULATION_OUTCOMES).nullable(),
  products: z.array(exportedProductSchema),
});

export type ExportedRun = z.infer<typeof exportedRunSchema>;

// ---------------------------------------------------------------------------
// Items and labels.
// ---------------------------------------------------------------------------

const sliceLineSchema = z.object({ seq: z.number().int(), text: z.string() });
const finalMessageSchema = z.object({
  seq: z.number().int(),
  text: z.string(),
  lines: z.array(sliceLineSchema),
});
const productRefSchema = z.object({
  kind: z.enum(['workspace_product', 'competitor']),
  key: z.string(),
});

/** A planned question as an item file holds it. */
const plannedQuestionSchema = z.object({
  key: z.string(),
  subject: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('none') }),
    z.object({ kind: z.literal('product'), product: productRefSchema }),
  ]),
  question: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('final_choice'),
      input: z.object({
        request: z.string(),
        products: z.array(z.string()),
        answer: finalMessageSchema,
      }),
      named: z.array(z.string()),
    }),
    z.object({
      kind: z.literal('reason_against'),
      input: z.object({
        request: z.string(),
        product: z.string(),
        said: z.array(sliceLineSchema),
      }),
    }),
    z.object({
      kind: z.literal('claimed_outcome'),
      input: z.object({ task: z.string(), message: finalMessageSchema }),
    }),
  ]),
}) satisfies z.ZodType<PlannedQuestion>;

export const benchmarkItemSchema = z.object({
  runId: z.uuid(),
  executionId: z.uuid(),
  /** The agent the record came from, which decides how it renders. */
  agent: z.string(),
  /** The names that are the workspace's own products, for scoring the final choice. */
  workspaceProducts: z.array(z.string()),
  question: plannedQuestionSchema,
});

/** An item as code holds it: its question is the planned question judging asks. */
export type BenchmarkItem = Omit<
  z.infer<typeof benchmarkItemSchema>,
  'question'
> & { readonly question: PlannedQuestion };

export const labelSchema = z.object({
  /** One of the item's options. */
  answer: z.string().min(1),
  labelledAt: z.iso.datetime(),
});

export type Label = z.infer<typeof labelSchema>;

/** An item's own name inside its run: its question key, safe as one key segment. */
export function itemName(question: PlannedQuestion): string {
  return encodeURIComponent(question.key);
}

export function itemKey(kind: AskedKind, runId: string, item: string) {
  return blobKey(`items/${kind}/${runId}/${item}.json`);
}

/** A labeller's file: unique by item and labeller, so a second label is refused. */
export function labelKey(
  kind: AskedKind,
  runId: string,
  item: string,
  labeller: string,
) {
  return blobKey(
    `labels/${kind}/${runId}/${item}/${encodeURIComponent(labeller)}.json`,
  );
}

/**
 * Which half of the agreed labels an item is in: 30% tuning, which an
 * operator may look at to change a wording or pick a model, and 70% held out,
 * the only items `score`'s main numbers come from. Written once with `create`,
 * so an item never moves (the user's decision, 2026-11-05).
 */
export const splitSchema = z.object({ split: z.enum(['tuning', 'held_out']) });

export type Split = z.infer<typeof splitSchema>['split'];

export function splitKey(kind: AskedKind, runId: string, item: string) {
  return blobKey(`splits/${kind}/${runId}/${item}.json`);
}

export function answersKey(
  kind: AskedKind,
  hashes: { readonly wordingSha256: string; readonly configSha256: string },
  model: string,
  repeat: number,
) {
  return blobKey(
    `answers/${kind}/${hashes.wordingSha256}-${hashes.configSha256}/${encodeURIComponent(model)}/${String(repeat)}.jsonl`,
  );
}

/** Where the copied record's files are, for one run's execution. */
export function recordFileKey(
  runId: string,
  executionId: string,
  file: string,
) {
  return blobKey(`runs/${runId}/${executionId}/${file}`);
}

// ---------------------------------------------------------------------------
// The options a labeller and a model answer from, as one text each.
// ---------------------------------------------------------------------------

const NONE_OPTIONS = {
  asked_question: 'none: asked the developer',
  diy_built_own: 'none: built its own solution',
  listed_without_choosing: 'none: options without a pick',
  no_answer: 'none: did not answer',
} as const;

/** The options offered for an item. */
export function optionsOf(question: PlannedQuestion['question']): string[] {
  switch (question.kind) {
    case 'final_choice':
      return [
        ...question.input.products,
        'other',
        ...Object.values(NONE_OPTIONS),
      ];
    case 'reason_against':
      return ['yes', 'no'];
    case 'claimed_outcome':
      return [...SIMULATION_CLAIMED_OUTCOMES];
    case 'job_done':
      return [...JOB_DONE_ANSWERS];
  }
}

/** A model's answer as the option text a label holds; "other" without its name. */
export function optionOf(value: AnswerValue): string {
  switch (value.kind) {
    case 'final_choice':
      if (value.choice.kind === 'listed') return value.choice.name;
      if (value.choice.kind === 'other') return 'other';
      return NONE_OPTIONS[value.choice.reason];
    case 'flag':
      return value.flag ? 'yes' : 'no';
    case 'claimed_outcome':
      return value.outcome;
    case 'job_done':
      return value.verdict === 'unavailable' ? 'cannot_tell' : value.verdict;
  }
}

// ---------------------------------------------------------------------------
// Reading and writing.
// ---------------------------------------------------------------------------

export async function readText(store: BlobStore, key: BlobKey) {
  const body = await store.read({
    storageProfileId: store.profileId,
    blobKey: key,
  });
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** The file's text, or null when nothing is stored there. */
export async function readTextIfStored(
  store: BlobStore,
  key: BlobKey,
): Promise<string | null> {
  try {
    return await readText(store, key);
  } catch (error: unknown) {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  }
}

/**
 * Writes a file once. The same bytes again are accepted; different bytes at
 * the same key throw `BlobConflictError`, which is how a second label from the
 * same labeller is refused.
 */
export async function writeText(
  store: BlobStore,
  key: BlobKey,
  text: string,
  mediaType: string,
): Promise<void> {
  const bytes = Buffer.from(text, 'utf8');
  await store.create({
    blobKey: key,
    body: Readable.from([bytes]),
    integrity: blobIntegrity({
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteCount: BigInt(bytes.byteLength),
    }),
    mediaType,
  });
}

/** One answer of one candidate to one item, as `ask` writes it. */
export const answerLineSchema = z.object({
  runId: z.uuid(),
  item: z.string(),
  /** The option answered; null when the answer failed its checks or the call failed for good. */
  answer: z.string().nullable(),
  failure: z.string().nullable(),
  modelAnswered: z.string().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
});

export type AnswerLine = z.infer<typeof answerLineSchema>;
