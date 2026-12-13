import type {
  prCheckListResponseSchema,
  prCheckListQuerySchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { daysAgo, sampleId } from './company.js';

export function prChecks(
  now: Date,
  query: z.infer<typeof prCheckListQuerySchema>,
): z.infer<typeof prCheckListResponseSchema> {
  const changes = [
    'Explain missing GitHub installation permissions',
    'Update the repository onboarding guide',
    'Preserve repository selection on reconnect',
    'Improve sync status on installation',
  ];
  return {
    items: changes
      .map(
        (
          prTitle,
          index,
        ): z.infer<typeof prCheckListResponseSchema>['items'][number] => ({
          id: sampleId(120 + index),
          repository: 'kestrel/connect',
          prNumber: 284 - index,
          prTitle,
          headSha: (index + 1).toString(16).repeat(40),
          baseRef: 'main',
          baseSha: 'a'.repeat(40),
          state: 'ended',
          conclusion: index === 0 ? 'failure' : 'success',
          reason: null,
          checkedAt: daysAgo(now, index * 2 + 1),
        }),
      )
      .filter(
        (check) =>
          (!query.conclusion || check.conclusion === query.conclusion) &&
          (!query.repository || check.repository === query.repository),
      )
      .slice(0, query.limit),
    nextCursor: null,
  };
}
