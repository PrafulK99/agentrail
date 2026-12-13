import {
  repositoryUrlSchema,
  type PageNumberQuery,
  type StarterRepository,
  type StarterRepositoryListQuery,
  type StarterRepositoryPage,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { readNumberedPage } from '../../domain/page-number.js';

import {
  queueEveryStarterBuild,
  queueStarterBuild,
} from '../simulations/preparation-repository.js';
import {
  clearOtherDefaults,
  countStarters,
  listStarters,
  listStartersByPage,
  listStartersPage,
  lockStarterByName,
  upsertStarter,
  type StarterListRow,
} from './starter-repository.js';

const CURSOR_NAMESPACE = 'simulation_starter_repositories';

/**
 * A starter with an image can start a run, even while a rebuild is queued
 * behind it. Without one, it is building, or its last build failed.
 */
function starterOf(row: StarterListRow): StarterRepository {
  return {
    id: row.id,
    displayName: row.display_name,
    url: row.url,
    ref: row.ref,
    frameworks: row.frameworks,
    tags: row.tags,
    isDefault: row.is_default,
    state:
      row.prepared_image_digest !== null
        ? 'ready'
        : row.preparation_state === null && row.preparation_failed_at !== null
          ? 'failed'
          : 'preparing',
  };
}

/**
 * Registering our starter repositories, from a terminal.
 *
 * Starters are platform data, the same for every workspace, so they arrive
 * through a command rather than a migration, as the agents do: adding one is
 * one more registration, with no code change and no migration. Registering a
 * name again updates that starter in place. A new starter, or one whose URL,
 * ref or setup command changed, is queued for a build.
 *
 * The same command queues every repository for a build after a new base image
 * is pushed, because each prepared image is built on the base.
 */

export const starterRegistrationSchema = z
  .object({
    name: z.string().trim().min(1),
    displayName: z.string().trim().min(1),
    url: repositoryUrlSchema,
    ref: z.string().trim().min(1),
    setupCommand: z.string().trim().min(1).optional(),
    frameworks: z.array(z.string().trim().min(1)),
    tags: z.array(z.string().trim().min(1)),
    /** This starter becomes the one evaluations start from by default. */
    isDefault: z.boolean(),
  })
  .strict();

export type StarterRegistration = z.input<typeof starterRegistrationSchema>;

export interface StarterService {
  register(registration: StarterRegistration): Promise<{ queued: boolean }>;
  list(): ReturnType<typeof listStarters>;
  /** What any member may read: the live starters and whether each can run. */
  listPage(query: StarterRepositoryListQuery): Promise<{
    items: StarterRepository[];
    nextCursor: string | null;
  }>;
  /** One numbered page of the live starters and how many there are. */
  page(query: PageNumberQuery): Promise<StarterRepositoryPage>;
  /** After a new base image: every live starter is built again on it. */
  rebuildAll(): Promise<void>;
}

export function createStarterService(deps: {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly now?: () => Date;
}): StarterService {
  const now = deps.now ?? (() => new Date());

  return {
    async register(registration) {
      const input = starterRegistrationSchema.parse(registration);
      const at = now();
      const result = await deps.database.transaction().execute(async (tx) => {
        const before = await lockStarterByName(tx, input.name);
        if (input.isDefault) {
          await clearOtherDefaults(tx, { name: input.name, now: at });
        }
        const setupCommand = input.setupCommand ?? null;
        const row = await upsertStarter(tx, {
          name: input.name,
          fields: {
            displayName: input.displayName,
            url: input.url,
            ref: input.ref,
            setupCommand,
            frameworks: input.frameworks,
            tags: input.tags,
            makeDefault: input.isDefault,
          },
          now: at,
        });

        // Registering a retired starter again revives it, and a revived one
        // is built like a new one.
        const queued =
          before === undefined ||
          before.deleted_at !== null ||
          before.url !== input.url ||
          before.ref !== input.ref ||
          before.setup_command !== setupCommand;
        if (queued) {
          await queueStarterBuild(tx, { id: row.id, now: at });
        }
        return { queued };
      });
      if (result.queued) await deps.wakeRunner?.();
      return result;
    },

    list() {
      return listStarters(deps.database);
    },

    async listPage(query) {
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listStartersPage(deps.database, {
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(starterOf),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async page(query) {
      const page = await readNumberedPage(deps.database, query, {
        rows: (executor, window) => listStartersByPage(executor, window),
        total: (executor) => countStarters(executor),
      });
      return {
        items: page.rows.map(starterOf),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      };
    },

    async rebuildAll() {
      await deps.database.transaction().execute(async (tx) => {
        await queueEveryStarterBuild(tx, now());
      });
      await deps.wakeRunner?.();
    },
  };
}
