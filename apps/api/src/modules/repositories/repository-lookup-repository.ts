import type { DatabaseExecutor } from '@agentrail/db';

/**
 * What this module offers the modules that start runs from a starter
 * repository: prompts and evaluations, which name one, and simulations, which
 * launch from it. Platform data, the same for every workspace, so there is no
 * tenant to predicate.
 */

/** A starter as a launch or a link needs it. */
export interface LinkedStarter {
  readonly id: string;
  readonly displayName: string;
  readonly url: string;
  readonly ref: string;
  /** What a run starts from; null until its first build succeeds. */
  readonly preparedImage: {
    readonly reference: string;
    readonly digest: string;
    readonly commit: string;
  } | null;
  /** A build is queued or running. */
  readonly preparing: boolean;
}

/** A live starter, or nothing for an id that names none or a retired one. */
export async function findLiveStarter(
  executor: DatabaseExecutor,
  starterId: string,
): Promise<LinkedStarter | undefined> {
  const row = await executor
    .selectFrom('simulation_starter_repositories')
    .select([
      'id',
      'display_name',
      'url',
      'ref',
      'prepared_image_reference',
      'prepared_image_digest',
      'prepared_commit',
      'preparation_state',
    ])
    .where('id', '=', starterId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) return undefined;
  return {
    id: row.id,
    displayName: row.display_name,
    url: row.url,
    ref: row.ref,
    // The table's own check sets the three together.
    preparedImage:
      row.prepared_image_reference !== null &&
      row.prepared_image_digest !== null &&
      row.prepared_commit !== null
        ? {
            reference: row.prepared_image_reference,
            digest: row.prepared_image_digest,
            commit: row.prepared_commit,
          }
        : null,
    preparing: row.preparation_state !== null,
  };
}

/**
 * The starter an evaluation starts from when nobody chose one. The command
 * sets it; there is at most one.
 */
export function findDefaultStarter(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select(['id'])
    .where('is_default', '=', true)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/** How many starters one read of the prepared catalogue takes. */
const PREPARED_STARTERS_PAGE = 100;

/**
 * Every live starter with a prepared image, by name: what a scenario with no
 * workflow can start from now. The pick needs the whole set, so it is read
 * in bounded pages by name until a page comes back short.
 */
export async function listPreparedStarters(executor: DatabaseExecutor) {
  const starters: {
    id: string;
    name: string;
    tags: string[];
    isDefault: boolean;
  }[] = [];
  for (;;) {
    const after = starters.at(-1)?.name;
    let query = executor
      .selectFrom('simulation_starter_repositories')
      .select(['id', 'name', 'tags', 'is_default'])
      .where('deleted_at', 'is', null)
      .where('prepared_image_digest', 'is not', null);
    if (after !== undefined) query = query.where('name', '>', after);
    // eslint-disable-next-line no-await-in-loop -- each page starts after the last
    const rows = await query
      .orderBy('name')
      .limit(PREPARED_STARTERS_PAGE)
      .execute();
    starters.push(
      ...rows.map((row) => ({
        id: row.id,
        name: row.name,
        tags: row.tags,
        isDefault: row.is_default,
      })),
    );
    if (rows.length < PREPARED_STARTERS_PAGE) return starters;
  }
}
