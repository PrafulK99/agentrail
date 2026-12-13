import type { DatabaseExecutor } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { PageWindow } from '../../domain/page-number.js';

/**
 * Kysely queries over `simulation_starter_repositories`, for the operator
 * command that registers them. Platform data: no tenant to predicate.
 */

export function lockStarterByName(executor: DatabaseExecutor, name: string) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select(['url', 'ref', 'setup_command', 'deleted_at'])
    .where('name', '=', name)
    .forUpdate()
    .executeTakeFirst();
}

/** Every other starter stops being the default. */
export function clearOtherDefaults(
  executor: DatabaseExecutor,
  input: { name: string; now: Date },
) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set({ is_default: false, updated_at: input.now })
    .where('is_default', '=', true)
    .where('name', '<>', input.name)
    .execute();
}

export interface StarterFields {
  readonly displayName: string;
  readonly url: string;
  readonly ref: string;
  readonly setupCommand: string | null;
  readonly frameworks: readonly string[];
  readonly tags: readonly string[];
  /** True makes it the default; false leaves its default flag as it is. */
  readonly makeDefault: boolean;
}

/**
 * Create the starter, or bring it up to date by name. Registering a retired
 * one revives it.
 */
export function upsertStarter(
  executor: DatabaseExecutor,
  input: { name: string; fields: StarterFields; now: Date },
) {
  const { fields } = input;
  const values = {
    display_name: fields.displayName,
    url: fields.url,
    ref: fields.ref,
    setup_command: fields.setupCommand,
    frameworks: [...fields.frameworks],
    tags: [...fields.tags],
    ...(fields.makeDefault ? { is_default: true } : {}),
    deleted_at: null,
    deleted_by: null,
    updated_at: input.now,
  };
  return executor
    .insertInto('simulation_starter_repositories')
    .values({ name: input.name, ...values, created_at: input.now })
    .onConflict((conflict) => conflict.column('name').doUpdateSet(values))
    .returning('id')
    .executeTakeFirstOrThrow();
}

export function listStarters(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select([
      'name',
      'url',
      'ref',
      'is_default',
      'prepared_commit',
      'preparation_state',
    ])
    .where('deleted_at', 'is', null)
    .orderBy('name')
    .execute();
}

export interface StarterListRow {
  readonly id: string;
  readonly display_name: string;
  readonly url: string;
  readonly ref: string;
  readonly frameworks: string[];
  readonly tags: string[];
  readonly is_default: boolean;
  readonly prepared_image_digest: string | null;
  readonly preparation_state: 'queued' | 'building' | null;
  readonly preparation_failed_at: Date | null;
  readonly created_at: Date;
}

/**
 * Live starters. A numbered page reads its rows and its count from here, so
 * the two always apply the same filters.
 */
function liveStarters(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .where('deleted_at', 'is', null);
}

/** Oldest first; the id breaks a tie in creation time, so pages never overlap. */
function listedStarters(executor: DatabaseExecutor) {
  return liveStarters(executor)
    .select([
      'id',
      'display_name',
      'url',
      'ref',
      'frameworks',
      'tags',
      'is_default',
      'prepared_image_digest',
      'preparation_state',
      'preparation_failed_at',
      'created_at',
    ])
    .orderBy('created_at')
    .orderBy('id');
}

/** One numbered page of the live starters. */
export function listStartersByPage(
  executor: DatabaseExecutor,
  input: PageWindow,
): Promise<StarterListRow[]> {
  return listedStarters(executor)
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/** How many live starters there are. */
export async function countStarters(executor: DatabaseExecutor) {
  const { total } = await liveStarters(executor)
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

/**
 * Live starters, oldest first, paged by (created_at, id): what agents read
 * through `simulations_list_starter_repositories`.
 */
export function listStartersPage(
  executor: DatabaseExecutor,
  input: { cursor?: TimestampIdCursor; limit: number },
): Promise<StarterListRow[]> {
  let query = listedStarters(executor);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((eb) =>
      eb.or([
        eb('created_at', '>', cursor.createdAt),
        eb.and([
          eb('created_at', '=', cursor.createdAt),
          eb('id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query.limit(input.limit).execute();
}
