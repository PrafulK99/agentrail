import type { DatabaseExecutor } from '@agentrail/db';

import { WORKSPACE_TAG_VOCABULARY } from './vocabulary.js';

/**
 * What this module offers a sibling that is creating a workspace.
 *
 * Seeding runs inside the caller's creation transaction, so a workspace never
 * commits without its vocabulary. `do nothing` on conflict makes a repeated
 * seed harmless rather than a constraint violation: nothing in V1 replays
 * this, but a creation that retries must not fail on a duplicate. Slugs are
 * unique among live tags only, so the conflict target names that predicate.
 */
export async function insertWorkspaceTagVocabulary(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; now: Date },
): Promise<void> {
  await executor
    .insertInto('tags')
    .values(
      WORKSPACE_TAG_VOCABULARY.map((tag) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        slug: tag.slug,
        name: tag.name,
        created_at: input.now,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'slug'])
        .where('deleted_at', 'is', null)
        .doNothing(),
    )
    .execute();
}
