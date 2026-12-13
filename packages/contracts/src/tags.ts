import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  pageNumberQueryShape,
  pageNumberResponseSchema,
  paginatedResponseSchema,
} from './auth-tenancy/common.js';

const TAG_SLUG_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The identifier stored for a tag name. It is lower-cased, each run of
 * characters other than a–z and 0–9 becomes one underscore, and underscores
 * are trimmed from both ends, and it is cut to 64 characters. Two names with
 * the same identifier are the same tag, so "Stage: Migration" and "stage
 * migration" collide. Undefined when the result does not start with a letter:
 * a name that starts with a digit, or has no a–z letter at all.
 *
 * The web form refuses such a name before sending it, and the API derives the
 * stored slug with this same function, so the two cannot disagree.
 */
export function tagSlug(name: string): string | undefined {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return TAG_SLUG_PATTERN.test(slug) ? slug : undefined;
}

export const tagParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, tagId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'TagParams' });

export const tagSchema = z
  .object({
    id: canonicalUuidSchema,
    slug: z
      .string()
      .regex(TAG_SLUG_PATTERN)
      .describe(
        'Derived from the name; two names with the same slug are the same tag',
      ),
    name: z.string().trim().min(1).max(120),
  })
  .strict()
  .meta({ id: 'Tag' });

/** A name an Admin writes. */
const tagNameInputSchema = tagSchema.shape.name.refine(
  (name) => tagSlug(name) !== undefined,
  'Start the name with a letter from A to Z',
);

/** An Admin-authored label. The server derives the slug from the name. */
export const tagCreateRequestSchema = z
  .object({ name: tagNameInputSchema })
  .strict()
  .meta({ id: 'TagCreateRequest' });

/** A rename. The slug is derived again from the new name. */
export const tagUpdateRequestSchema = z
  .object({ name: tagNameInputSchema })
  .strict()
  .meta({ id: 'TagUpdateRequest' });

export const tagDeletionResponseSchema = z
  .object({ deletedTagId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'TagDeletionResponse' });

/** How many tags one prompt or evaluation may carry. */
export const MAX_TAGS_PER_RECORD = 20;

/**
 * The tags assigned to a prompt or an evaluation. Each id may appear once: the
 * assignment tables hold one row per record and tag, so a repeat is a
 * malformed request rather than a second assignment.
 */
export const tagIdsSchema = z
  .array(canonicalUuidSchema)
  .max(MAX_TAGS_PER_RECORD)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate tag id');

/**
 * A listed tag, with how much it is used: the live asks that carry it, and the
 * runs launched from an ask that carried it. Zero is an answer, not a gap.
 */
export const tagListItemSchema = tagSchema
  .extend({
    asks: z.number().int().nonnegative().describe('Live asks that carry it'),
    runs: z
      .number()
      .int()
      .nonnegative()
      .describe('Runs launched from an ask that carried it'),
    lastRunAt: canonicalDateTimeSchema
      .nullable()
      .describe('When the latest of those runs was launched; null before one'),
  })
  .strict()
  .meta({ id: 'TagListItem' });

/**
 * A cursor page of tags, ordered by slug: what agents read through
 * `tags_list`.
 */
export const tagListResponseSchema = paginatedResponseSchema(
  tagListItemSchema,
  'TagListResponse',
);

/**
 * How the Tags table orders its rows: most recently used first, most asks,
 * most runs, or by name. Each breaks a tie by name.
 */
export const TAG_SORTS = ['used', 'asks', 'runs', 'name'] as const;

/**
 * The Tags table, paged by number. A name `Group: Label` belongs to its group
 * (the text before the first `: `, when both sides have text); `group` keeps
 * the tags of one group, in any case. A caller that needs every tag (a
 * filter, the assignment checklist) reads every page.
 */
export const tagPageQuerySchema = z
  .object({
    ...pageNumberQueryShape,
    group: tagSchema.shape.name.optional(),
    sort: z.enum(TAG_SORTS).default('used'),
  })
  .strict()
  .meta({ id: 'TagPageQuery' });

export const tagPageSchema = pageNumberResponseSchema(
  tagListItemSchema,
  'TagPage',
);

export type Tag = z.infer<typeof tagSchema>;
export type TagListItem = z.infer<typeof tagListItemSchema>;
export type TagParams = z.infer<typeof tagParamsSchema>;
export type TagCreateRequest = z.infer<typeof tagCreateRequestSchema>;
export type TagUpdateRequest = z.infer<typeof tagUpdateRequestSchema>;
export type TagDeletionResponse = z.infer<typeof tagDeletionResponseSchema>;
export type TagListResponse = z.infer<typeof tagListResponseSchema>;
export type TagSort = (typeof TAG_SORTS)[number];
export type TagPageQuery = z.infer<typeof tagPageQuerySchema>;
export type TagPage = z.infer<typeof tagPageSchema>;
