import type {
  OrganizationPeopleQuery,
  OrganizationPeopleResponse,
} from '@agentrail/contracts';

export type PersonRow = OrganizationPeopleResponse['items'][number];
export type PeopleFilter = OrganizationPeopleQuery['status'];
export type PeopleSort = OrganizationPeopleQuery['sort'];
export type PeopleCounts = OrganizationPeopleResponse['counts'];

// The status choices in the filter drawer, in order. Invited and History are
// invitations, which only an Admin sees.
const peopleFilters = [
  'current',
  'active',
  'inactive',
  'pending',
  'history',
  'all',
] as const satisfies readonly PeopleFilter[];
export const DEFAULT_PEOPLE_FILTER: PeopleFilter = 'current';
export const peopleSorts = ['name', 'newest'] as const;

export function visiblePeopleFilters(admin: boolean): PeopleFilter[] {
  return peopleFilters.filter(
    (value) => admin || (value !== 'pending' && value !== 'history'),
  );
}

export function readPeopleFilter(
  value: string | null,
  admin: boolean,
): PeopleFilter {
  return (
    visiblePeopleFilters(admin).find((filter) => filter === value) ??
    DEFAULT_PEOPLE_FILTER
  );
}

export function readPeopleSort(value: string | null): PeopleSort {
  return value === 'newest' ? 'newest' : 'name';
}

export function personKey(row: PersonRow) {
  return `${row.kind}:${row.entity.id}`;
}
