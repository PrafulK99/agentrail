'use client';

import { useCallback } from 'react';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import {
  feedbackProjectSurfaceSchema,
  type FeedbackProjectSurface,
} from '@agentrail/contracts';
import {
  PROJECT_PAGE_SIZES,
  PROJECT_STATUS_FILTERS,
  type ProjectStatusFilter,
} from './project-list';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 10;
const DEFAULT_STATUS: ProjectStatusFilter = 'all';

function pickStatus(value: string | null): ProjectStatusFilter {
  return (
    PROJECT_STATUS_FILTERS.find((option) => option === value) ?? DEFAULT_STATUS
  );
}

function positiveInteger(value: string | null) {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

// Search, status, page and page size live in the URL, so a view can be shared.
export function useProjectFilters() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const query = params.get('q') ?? '';
  const status = pickStatus(params.get('status'));
  const surface: FeedbackProjectSurface | undefined =
    feedbackProjectSurfaceSchema.safeParse(params.get('surface')).data;
  const page = positiveInteger(params.get('page')) ?? DEFAULT_PAGE;
  const requestedPageSize = positiveInteger(params.get('perPage'));
  const pageSize =
    PROJECT_PAGE_SIZES.find((size) => size === requestedPageSize) ??
    DEFAULT_PAGE_SIZE;

  const changeQuery = useCallback(
    (next: string) => {
      replaceParams({
        q: next.length > 0 ? next : undefined,
        page: undefined,
      });
    },
    [replaceParams],
  );

  // The drawer's filters, applied together; a new filter starts at page one.
  const changeFilters = useCallback(
    (next: {
      status: ProjectStatusFilter;
      surface: FeedbackProjectSurface | undefined;
    }) => {
      replaceParams({
        status: next.status === DEFAULT_STATUS ? undefined : next.status,
        surface: next.surface,
        page: undefined,
      });
    },
    [replaceParams],
  );

  const paginate = useCallback(
    (next: { page?: number; pageSize?: number }) => {
      const nextPageSize =
        PROJECT_PAGE_SIZES.find((size) => size === next.pageSize) ?? pageSize;
      const nextPage = next.pageSize === undefined ? (next.page ?? page) : 1;
      replaceParams({
        page: nextPage === DEFAULT_PAGE ? undefined : String(nextPage),
        perPage:
          nextPageSize === DEFAULT_PAGE_SIZE ? undefined : String(nextPageSize),
      });
    },
    [page, pageSize, replaceParams],
  );

  return {
    query,
    status,
    surface,
    page,
    pageSize,
    pageSizes: PROJECT_PAGE_SIZES,
    changeQuery,
    changeFilters,
    paginate,
  };
}
