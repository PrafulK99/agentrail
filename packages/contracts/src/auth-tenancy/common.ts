import { z } from 'zod';

import { hasScheme, urlOf, websiteHost } from '../site.js';

const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PRINTABLE_ASCII_PATTERN = /^[\x20-\x7e]+$/;

export const canonicalUuidSchema = z
  .string()
  .regex(CANONICAL_UUID_PATTERN)
  .pipe(z.uuid());
export const canonicalDateTimeSchema = z.iso.datetime({ offset: true });
export const displayNameSchema = z.string().trim().min(1).max(120);
export const canonicalEmailSchema = z.string().trim().max(254).pipe(z.email());

/**
 * What the API's normalizeWebsite accepts, read with the same rule
 * (`urlOf`, `websiteHost`): an http or https address, no user name or
 * password, a host naming a domain. The API refuses further (an IP address,
 * a private name) with its own message.
 */
function acceptableWebsiteInput(value: string): boolean {
  if (/\s/.test(value)) return false;
  if (hasScheme(value) && !/^https?:\/\//i.test(value)) return false;
  const url = urlOf(value);
  if (url === null) return false;
  if (url.username || url.password) return false;
  return websiteHost(url.hostname) !== null;
}

export const websiteInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_048)
  .refine(acceptableWebsiteInput, 'Enter a valid website URL');
export const cursorSchema = z.string().min(1).max(2_048);
export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(PRINTABLE_ASCII_PATTERN);

/** A list's free-text search. The caller omits it when there is nothing to match. */
export const listSearchSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\u0000]*$/u);

/** Whether an item is paused in the workflow and scenario lists. */
export const runScheduleStatusSchema = z.enum(['active', 'paused']);

/** Closed choices selected together in a query parameter. */
export function commaSeparatedChoices(values: readonly string[]) {
  const choice = values.join('|');
  return z
    .string()
    .max(500)
    .regex(new RegExp(`^(${choice})(,(${choice}))*$`));
}

export const paginationQuerySchema = z
  .object({
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .meta({ id: 'PaginationQuery' });

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export function paginatedResponseSchema<Schema extends z.ZodType>(
  itemSchema: Schema,
  id: string,
) {
  return z
    .object({
      items: z.array(itemSchema),
      nextCursor: cursorSchema.nullable(),
    })
    .strict()
    .meta({ id });
}

/**
 * A table a person pages by number: which page, counted from 1, and how many
 * rows a page holds. A page past the last answers no rows and the true total.
 * Lists read by "Load more", feeds and agents page by cursor instead.
 */
export const pageNumberQueryShape = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
};

/**
 * Text a table's search box sent, matched anywhere in the column it searches,
 * in any case. PostgreSQL text cannot hold the NUL character.
 */
/** The longest search a table's search box sends; its input stops there. */
export const SEARCH_TEXT_MAX_LENGTH = 300;

export const searchTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(SEARCH_TEXT_MAX_LENGTH)
  .regex(/^[^\u0000]*$/u);

export const pageNumberQuerySchema = z
  .object(pageNumberQueryShape)
  .strict()
  .meta({ id: 'PageNumberQuery' });

export type PageNumberQuery = z.infer<typeof pageNumberQuerySchema>;

/**
 * One page of a page-number table. `total` is how many rows match the
 * request's filters across every page, counted in the same snapshot as the
 * rows; `page` and `pageSize` echo the request.
 */
export function pageNumberResponseSchema<Schema extends z.ZodType>(
  itemSchema: Schema,
  id: string,
) {
  return z
    .object({
      items: z.array(itemSchema),
      total: z.number().int().min(0),
      page: z.number().int().min(1),
      pageSize: z.number().int().min(1).max(100),
    })
    .strict()
    .meta({ id });
}
