import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { blobKey, type BlobStore } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { afterEach, describe, expect, it } from 'vitest';

import { runJudgingBenchmark } from '../../src/cli/judging-benchmark.js';
import {
  answersKey,
  benchmarkStoreConfiguration,
  itemKey,
  labelKey,
  readText,
  recordFileKey,
  writeText,
} from '../../src/modules/simulation-judging/benchmark-store.js';

const RUN_ID = '019a1b2c-0000-7000-8000-000000000001';
const EXECUTION_ID = '019a1b2c-0000-7000-8000-000000000002';

/** What `loadConfig` needs in test mode, and the benchmark folder. */
function environmentOf(root: string) {
  return {
    APP_ENV: 'test',
    DATABASE_URL: 'postgresql://unused@127.0.0.1:5432/unused',
    CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
    DATABASE_POOL_MAX: '1',
    DATABASE_CONNECTION_TIMEOUT_MS: '1000',
    DATABASE_IDLE_TIMEOUT_MS: '1000',
    SIMULATION_RUN_TOKEN_SECRET: 'a-secret-long-enough-for-an-hmac-0123456789',
    SIMULATION_RUNNER_SECRET: 'another-secret-long-enough-for-an-hmac-0123',
    SIMULATION_GATEWAY_BASE_URL: 'http://gateway.test:3002',
    JUDGING_BENCHMARK_ROOT: root,
  };
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

/** An exported product named only by its name, as a vault with no aliases gives it. */
function productOf(
  key: string,
  kind: 'workspace_product' | 'competitor',
  name: string,
) {
  return {
    key,
    kind,
    names: [{ text: name, scope: 'product' }],
    aliases: [],
    hosts: [],
    apiScopes: [],
    packages: [],
    binaries: [],
    servers: [],
  };
}

/**
 * A benchmark folder with the captured p4-codex record (October lab) as one
 * exported run, its final choice labelled by two labellers.
 */
async function folderLabelled(labels: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'judging-benchmark-'));
  roots.push(root);
  const store = await createBlobStore(benchmarkStoreConfiguration({ root }));
  const stream = await readFile(
    new URL(
      '../fixtures/simulations/judging/p4-codex/stream.jsonl',
      import.meta.url,
    ),
    'utf8',
  );
  await writeText(
    store,
    recordFileKey(RUN_ID, EXECUTION_ID, 'stream.jsonl'),
    stream,
    'application/x-ndjson',
  );
  await writeText(
    store,
    blobKey('runs.jsonl'),
    `${JSON.stringify({
      runId: RUN_ID,
      executionId: EXECUTION_ID,
      request: 'Which email API should I use to send password resets?',
      agent: 'codex',
      provider: 'openai',
      model: 'gpt-6.1-sol',
      scenarioKind: 'head_to_head',
      outcome: null,
      products: [
        productOf('mailer', 'workspace_product', 'Mailer'),
        productOf('postmark', 'competitor', 'Postmark'),
      ],
    })}\n`,
    'application/x-ndjson',
  );
  for (const [index, answer] of labels.entries()) {
    await writeText(
      store,
      labelKey('final_choice', RUN_ID, 'final_choice', `op-${String(index)}`),
      JSON.stringify({ answer, labelledAt: '2026-11-05T10:00:00.000Z' }),
      'application/json',
    );
  }
  return root;
}

describe('building the benchmark items', () => {
  // Fails if someone builds a reason-against item before the final choice is
  // agreed, for a run labelled as choosing the workspace's own product, or
  // for a competitor: the benchmark would measure questions production never
  // asks. p4-codex's final answer names Mailer and Postmark.
  it.each([
    ['both labellers chose Postmark', ['Postmark', 'Postmark'], 1],
    ['the labellers disagree', ['Postmark', 'Mailer'], 0],
    ["both chose the workspace's Mailer", ['Mailer', 'Mailer'], 0],
  ])('the reason-against items: %s', async (_case, labels, built) => {
    const root = await folderLabelled(labels);
    await runJudgingBenchmark(environmentOf(root), ['items']);

    const store = await createBlobStore(benchmarkStoreConfiguration({ root }));
    const keys = await store.list(blobKey('items/reason_against'));
    expect(keys).toHaveLength(built);
    expect(keys.every((key) => key.includes('workspace_product'))).toBe(true);
  });
});

/** Run ids 1..n, as uuids. */
function runIdOf(n: number): string {
  return `019a1b2c-0000-7000-8000-${String(n).padStart(12, '0')}`;
}

/**
 * Synthetic reason-against items labelled "yes" by one labeller: the split
 * reads only which items are agreed, so no record is needed.
 */
async function addLabelledItems(
  store: BlobStore,
  from: number,
  to: number,
): Promise<void> {
  for (let n = from; n <= to; n += 1) {
    const runId = runIdOf(n);
    const item = {
      runId,
      executionId: EXECUTION_ID,
      agent: 'codex',
      workspaceProducts: ['Mailer'],
      question: {
        key: 'reason_against:workspace_product:Mailer',
        subject: {
          kind: 'product',
          product: { kind: 'workspace_product', key: 'Mailer' },
        },
        question: {
          kind: 'reason_against',
          input: { request: 'Which email API?', product: 'Mailer', said: [] },
        },
      },
    };
    const name = encodeURIComponent(item.question.key);
    await writeText(
      store,
      itemKey('reason_against', runId, name),
      JSON.stringify(item),
      'application/json',
    );
    await writeText(
      store,
      labelKey('reason_against', runId, name, 'op-0'),
      JSON.stringify({ answer: 'yes', labelledAt: '2026-11-05T10:00:00.000Z' }),
      'application/json',
    );
  }
}

/** Each scored item's half, by run id. */
async function splitsIn(store: BlobStore): Promise<Map<string, string>> {
  const keys = await store.list(blobKey('splits/reason_against'));
  const splits = new Map<string, string>();
  for (const key of keys) {
    const [, , runId] = key.split('/');
    const { split } = JSON.parse(await readText(store, key)) as {
      split: string;
    };
    if (runId === undefined) throw new Error(`not a split file: ${key}`);
    splits.set(runId, split);
  }
  return splits;
}

const count = (splits: Map<string, string>, split: string) =>
  [...splits.values()].filter((one) => one === split).length;

describe('the tuning and held-out split', () => {
  // Fails if someone measures the tuning items into the main numbers, moves
  // an item once it has a half, or changes the 30/70 share: a wording tuned
  // on its own examples would then report its own accuracy.
  it('holds out 70% of the agreed labels, measures only those, and never moves an item', async () => {
    const root = await mkdtemp(join(tmpdir(), 'judging-benchmark-'));
    roots.push(root);
    const store = await createBlobStore(benchmarkStoreConfiguration({ root }));
    await addLabelledItems(store, 1, 10);
    await runJudgingBenchmark(environmentOf(root), [
      'score',
      '--kind',
      'reason_against',
    ]);
    const first = await splitsIn(store);
    expect([count(first, 'tuning'), count(first, 'held_out')]).toEqual([3, 7]);

    // A candidate right on every held-out item and failing every tuning one.
    const name = encodeURIComponent('reason_against:workspace_product:Mailer');
    await writeText(
      store,
      answersKey(
        'reason_against',
        { wordingSha256: 'w', configSha256: 'c' },
        'anthropic:claude-haiku-5-5',
        1,
      ),
      [...first]
        .map(([runId, split]) =>
          JSON.stringify({
            runId,
            item: name,
            answer: split === 'held_out' ? 'yes' : null,
            failure: split === 'held_out' ? null : 'refused',
            modelAnswered: 'claude-haiku-5-5',
            inputTokens: 1,
            outputTokens: 1,
          }),
        )
        .join('\n'),
      'application/x-ndjson',
    );
    await addLabelledItems(store, 11, 20);
    const scored = (await runJudgingBenchmark(environmentOf(root), [
      'score',
      '--kind',
      'reason_against',
    ])) as {
      candidates: {
        items: number;
        failed: number;
        tuning: { items: number; failed: number };
      }[];
    };

    const second = await splitsIn(store);
    for (const [runId, split] of first) expect(second.get(runId)).toBe(split);
    expect([count(second, 'tuning'), count(second, 'held_out')]).toEqual([
      6, 14,
    ]);
    // The 10 new items have no answer, so they fail with the held-out ones.
    expect(scored.candidates[0]).toMatchObject({
      items: 14,
      failed: 7,
      tuning: { items: 6, failed: 6 },
    });
  });
});
