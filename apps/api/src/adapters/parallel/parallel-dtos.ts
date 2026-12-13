import { brandResearchConfidenceSchema } from '@agentrail/contracts';
import { z } from 'zod';

/**
 * Parallel's Task API, read non-strictly: the provider returns fields this
 * adapter has no use for, and a strict object would turn an additive provider
 * change into an outage. The fields that are read are enforced exactly.
 */
export const taskRunSchema = z.object({
  run_id: z.string().min(1),
  status: z.string().min(1),
});

/**
 * `basis` has one entry per top-level field and, for a list, one per
 * element as `<field>.<index>`; each carries the provider's confidence and
 * its citations, each with the page and the excerpts read there.
 * Citations and excerpts are optional: the docs say only some processors
 * give excerpts, and a value without one is dropped by the checker.
 */
export const taskRunResultSchema = z.object({
  output: z.object({
    content: z.unknown(),
    basis: z.array(
      z.object({
        field: z.string(),
        confidence: brandResearchConfidenceSchema.nullable().optional(),
        citations: z
          .array(
            z.object({
              url: z.string(),
              excerpts: z.array(z.string()).nullable().optional(),
            }),
          )
          .nullable()
          .optional(),
      }),
    ),
  }),
});

/** The alternatives question's output, as its schema asked for it. */
export const alternativesContentSchema = z.object({
  alternatives: z.array(
    z.object({
      alternative_name: z.string(),
      alternative_domain: z.string(),
      alternative_page: z.string().nullable(),
      why_weighed: z.string(),
      product_line: z.string().optional(),
    }),
  ),
});

const errorRefSchema = z.object({
  error: z.object({ ref_id: z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/) }),
});

/** The provider's own reference for a failure, for logs and support. */
export function parseProviderRef(input: unknown): string | null {
  const parsed = errorRefSchema.safeParse(input);
  return parsed.success ? parsed.data.error.ref_id : null;
}

/**
 * Parallel's own sentence for a failed request, which says what was wrong
 * with the key or the request, never the request's content. It answers in
 * two shapes: its documented `{error: {message}}`, and `{code, message}`,
 * which is what a refused key was seen to answer (captured 2026-10-19 and
 * 2026-11-03).
 */
const errorSentenceSchema = z.union([
  z.object({ error: z.object({ message: z.string().min(1) }) }),
  z.object({ code: z.number(), message: z.string().min(1) }),
]);

export function parseProviderSentence(input: unknown): string | null {
  const parsed = errorSentenceSchema.safeParse(input);
  if (!parsed.success) return null;
  return 'error' in parsed.data
    ? parsed.data.error.message
    : `${parsed.data.message} (code ${String(parsed.data.code)})`;
}
