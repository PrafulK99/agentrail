import { routes } from '../../lib/routes';
import {
  DEFAULT_PAGE_SIZE,
  journeyFilterParams,
  readJourneyFilters,
  readPage,
  readPageSize,
} from './filters';

// Only the list's filters and page survive a round trip; never accept a
// return URL as a redirect.
function journeyListHref(params: URLSearchParams) {
  const query = new URLSearchParams();
  const page = readPage(params);
  const pageSize = readPageSize(params);
  for (const [key, value] of Object.entries({
    ...journeyFilterParams(readJourneyFilters(params)),
    page: page > 1 ? String(page) : undefined,
    pageSize: pageSize === DEFAULT_PAGE_SIZE ? undefined : String(pageSize),
  })) {
    if (value !== undefined) query.set(key, value);
  }
  return query.size
    ? `${routes.journeys}?${query.toString()}`
    : routes.journeys;
}

export function journeyHref(id: string, params: URLSearchParams) {
  const list = journeyListHref(params);
  return list === routes.journeys
    ? routes.journey(id)
    : `${routes.journey(id)}?return=${encodeURIComponent(list)}`;
}

// A replaced journey's page: the selected event and the way back still hold.
export function movedJourneyHref(id: string, params: URLSearchParams) {
  const query = params.toString();
  return query ? `${routes.journey(id)}?${query}` : routes.journey(id);
}

export function journeyReturnHref(value: string | null) {
  if (value === routes.journeys) return routes.journeys;
  if (!value?.startsWith(`${routes.journeys}?`)) return routes.journeys;
  return journeyListHref(
    new URLSearchParams(value.slice(routes.journeys.length + 1)),
  );
}
