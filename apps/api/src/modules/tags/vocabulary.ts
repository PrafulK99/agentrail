/**
 * The V1 tag vocabulary, seeded identically into every workspace when it is
 * created.
 *
 * Seeding matches on the slug; the name is what a person reads. After that an
 * Admin may add, rename, or delete any tag, so a workspace's tags can differ
 * from this list.
 *
 * `agentrail/packages/db` cannot import this, so the tags migration carries its own copy
 * for backfilling workspaces that predate the table. That copy is frozen with
 * the migration, which is never edited once applied, so a change here reaches
 * only workspaces created afterwards.
 */
export const WORKSPACE_TAG_VOCABULARY = [
  { slug: 'intent_research', name: 'Intent: Research' },
  { slug: 'intent_implement', name: 'Intent: Implement' },
  { slug: 'stage_installation', name: 'Stage: Installation' },
  { slug: 'stage_integration', name: 'Stage: Integration' },
  { slug: 'stage_troubleshooting', name: 'Stage: Troubleshooting' },
] as const;
