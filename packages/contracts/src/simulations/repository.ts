import { z } from 'zod';

import {
  canonicalUuidSchema,
  cursorSchema,
  pageNumberResponseSchema,
  paginatedResponseSchema,
} from '../auth-tenancy/common.js';

/**
 * Where a run's starting code comes from.
 *
 * Public repositories only, over http or https with no username or password
 * -- the same rule the runner applies before it clones. A URL it would always
 * refuse is refused at the boundary instead, naming the field; and a
 * credential in the URL would otherwise be stored and audited.
 */
export const repositoryUrlSchema = z
  .url({
    protocol: /^https?$/,
    error: 'repository URL must be an http or https URL',
  })
  .max(2048)
  .refine(
    (value) => {
      // Null only for a value the check above has already refused.
      const parsed = URL.parse(value);
      return (
        parsed === null || (parsed.username === '' && parsed.password === '')
      );
    },
    { error: 'repository URL must not carry a username or password' },
  );

/** A branch, a tag or a commit. */
export const repositoryRevisionSchema = z.string().trim().min(1).max(255);

/**
 * Whether a starter can start a run. `ready`: it has a prepared image (a
 * rebuild may be queued or running behind it). `preparing`: no image yet, a
 * build is queued or running. `failed`: no image, and its last build failed.
 */
export const STARTER_REPOSITORY_STATES = [
  'ready',
  'preparing',
  'failed',
] as const;

/**
 * One of our starter repositories, the same for every workspace. Its setup
 * command is ours and is not part of what the API says about it.
 */
export const starterRepositorySchema = z
  .object({
    id: canonicalUuidSchema,
    displayName: z.string(),
    url: z.string(),
    ref: z.string(),
    frameworks: z.array(z.string()),
    tags: z.array(z.string()),
    /** The starter an evaluation starts from when nobody chose one. */
    isDefault: z.boolean(),
    state: z.enum(STARTER_REPOSITORY_STATES),
  })
  .strict()
  .meta({ id: 'StarterRepository' });

export const starterRepositoryListQuerySchema = z
  .object({
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .meta({ id: 'StarterRepositoryListQuery' });

/**
 * A cursor page of starters: what agents read through
 * `simulations_list_starter_repositories`.
 */
export const starterRepositoryListResponseSchema = paginatedResponseSchema(
  starterRepositorySchema,
  'StarterRepositoryListResponse',
);

/** One numbered page of the live starters, oldest first, and how many there are. */
export const starterRepositoryPageSchema = pageNumberResponseSchema(
  starterRepositorySchema,
  'StarterRepositoryPage',
);
export type StarterRepositoryPage = z.infer<typeof starterRepositoryPageSchema>;

export type StarterRepository = z.infer<typeof starterRepositorySchema>;
export type StarterRepositoryListQuery = z.infer<
  typeof starterRepositoryListQuerySchema
>;
