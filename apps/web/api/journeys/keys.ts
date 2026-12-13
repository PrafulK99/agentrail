import type { NormalizedJourneyFilters } from '@agentrail/contracts';
import type { WorkspaceKeyScope } from '../workspace-scope';
import type { JourneySourceFilters } from './requests';

export const journeyKeys = {
  // A workspace's journeys, and below them each one read on its own.
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['journeys', userId, orgId, workspaceId] as const,
  // Every page of the Journeys table, whatever its filters.
  pages: (scope: WorkspaceKeyScope) =>
    [...journeyKeys.all(scope), 'page'] as const,
  // One numbered page of the Journeys table.
  page: (
    scope: WorkspaceKeyScope,
    filters: NormalizedJourneyFilters,
    page: number,
    pageSize: number,
  ) => [...journeyKeys.all(scope), 'page', filters, page, pageSize] as const,
  inspection: (scope: WorkspaceKeyScope, journeyId: string) =>
    [...journeyKeys.all(scope), 'inspection', journeyId] as const,
  // A run that replaces a journey reorders its steps, so its pages are read
  // under the representation they belong to.
  stepPages: (
    scope: WorkspaceKeyScope,
    journeyId: string,
    representation: string,
  ) =>
    [
      ...journeyKeys.all(scope),
      'step-pages',
      journeyId,
      representation,
    ] as const,
  // The components that send them; Admins only.
  sources: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['journey-sources', userId, orgId, workspaceId] as const,
  sourcePages: (
    scope: WorkspaceKeyScope,
    limit: number,
    filters: JourneySourceFilters,
  ) => [...journeyKeys.sources(scope), 'pages', limit, filters] as const,
};
