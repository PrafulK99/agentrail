import type {
  feedbackPlacementListResponseSchema,
  feedbackProjectPageSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { daysAgo, domain, ids, pageOf, sampleId } from './company.js';

export function feedbackProjects(
  now: Date,
  page: number,
  pageSize: number,
): z.infer<typeof feedbackProjectPageSchema> {
  return pageOf(
    [
      {
        id: ids.project,
        slug: 'repository-setup',
        name: 'Repository setup',
        invitation: 'Tell us where connecting a repository broke down.',
        status: 'accepting',
        slugFixed: false,
        surfaces: ['web', 'mcp'],
        signedOnly: false,
        suspended: false,
        limits: { perHour: 25, perDay: 200 },
        refusals: { last7Days: 3, latestHour: daysAgo(now, 1) },
        pageUrl: `https://${domain}/feedback/repository-setup`,
        cardUrl: `https://${domain}/feedback/repository-setup/card`,
        collectionUrl: `https://api.${domain}/feedback/repository-setup`,
        createdAt: daysAgo(now, 26),
      },
    ] satisfies z.infer<typeof feedbackProjectPageSchema>['items'],
    page,
    pageSize,
  );
}

export function feedbackPlacements(
  now: Date,
): z.infer<typeof feedbackPlacementListResponseSchema> {
  return {
    items: [
      {
        id: sampleId(130),
        label: 'repository-connection-error',
        pageViews: 317,
        firstReportAt: daysAgo(now, 12),
        quiet: false,
      },
      {
        id: sampleId(131),
        label: 'repository-quickstart',
        pageViews: 108,
        firstReportAt: daysAgo(now, 9),
        quiet: false,
      },
    ],
  };
}
