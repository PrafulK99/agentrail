import { z } from 'zod';

import { simulationRenderedRowSchema } from './executions.js';

/**
 * The admin panel's labelling page for the judge benchmark (judging LLD,
 * section 8). A labeller sees one item at a time: the question, its options,
 * the part of the record the question reads, and the whole record for
 * context. Never another labeller's label, never a model's answer.
 */

export const JUDGING_BENCHMARK_KINDS = [
  'final_choice',
  'reason_against',
  'claimed_outcome',
] as const;

export const adminBenchmarkKindQuerySchema = z
  .object({ kind: z.enum(JUDGING_BENCHMARK_KINDS) })
  .strict();

export const adminBenchmarkItemListSchema = z
  .object({
    /** The items this labeller has not labelled yet, in storage order. */
    items: z.array(z.object({ runId: z.uuid(), item: z.string() }).strict()),
    /** How many of the kind's items this labeller has labelled. */
    labelled: z.number().int().nonnegative(),
  })
  .strict();

export const adminBenchmarkItemParamsSchema = z
  .object({
    kind: z.enum(JUDGING_BENCHMARK_KINDS),
    runId: z.uuid(),
    // An item's name is its question key through encodeURIComponent, so only
    // that output is a name; anything else (a backslash, a slash) is refused
    // here instead of reaching the store. No length cap: an encoded product
    // name can be longer than the name itself.
    item: z
      .string()
      .min(1)
      .regex(/^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-F]{2})+$/),
  })
  .strict();

export const adminBenchmarkItemSchema = z
  .object({
    kind: z.enum(JUDGING_BENCHMARK_KINDS),
    question: z.string(),
    /** What else the question's model is given: the request or task, the products offered. */
    context: z.array(
      z.object({ label: z.string(), text: z.string() }).strict(),
    ),
    options: z.array(z.string()),
    /** What the question reads, each line with its step. */
    slice: z.array(
      z.object({ seq: z.number().int(), text: z.string() }).strict(),
    ),
    /** The whole copied record, as the run page renders it. */
    rows: z.array(simulationRenderedRowSchema),
  })
  .strict();

export const adminBenchmarkLabelRequestSchema = z
  .object({ answer: z.string().trim().min(1).max(500) })
  .strict();

export const adminBenchmarkLabelSchema = z
  .object({ answer: z.string() })
  .strict();

export type JudgingBenchmarkKind = (typeof JUDGING_BENCHMARK_KINDS)[number];
export type AdminBenchmarkItemList = z.infer<
  typeof adminBenchmarkItemListSchema
>;
export type AdminBenchmarkItem = z.infer<typeof adminBenchmarkItemSchema>;
