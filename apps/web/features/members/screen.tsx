'use client';
import { useRef, useState, type RefObject } from 'react';
import { ArrowUpDown } from 'lucide-react';
import type {
  InvitationSummary,
  OrganizationPeopleResponse,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { Input } from '@agentrail/ui/components/input';
import { Pager } from '@agentrail/ui/components/pagination';
import { ReadOnlyNote } from '@agentrail/ui/components/read-only-note';
import { toast } from '@agentrail/ui/components/sonner';
import { TableFrame, TableState } from '@agentrail/ui/components/table';
import { useIdentity } from '../../api/context/queries';
import { useInvitationLinkMutation } from '../../api/invitations/mutations';
import { usePeoplePage } from '../../api/members/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { InvitationAction } from '../invitations/invitation-action';
import { InviteDialog } from '../invitations/invite-dialog';
import { LeaveDialog } from '../organizations/leave-dialog';
import { organizationCopy } from '../organizations/copy';
import { useLeaveEligibility } from '../organizations/use-leave-organization';
import {
  ActiveFilters,
  FilterButton,
  SettingsFilterSheet,
} from '../settings/filter-sheet';
import { memberCopy as copy } from './copy';
import { MemberActionDialog } from './member-action-dialog';
import type { MemberSelection } from './member-actions';
import {
  DEFAULT_PEOPLE_FILTER,
  peopleSorts,
  readPeopleFilter,
  readPeopleSort,
  visiblePeopleFilters,
  type PeopleCounts,
  type PeopleFilter,
  type PeopleSort,
} from './people-data';
import {
  PEOPLE_COLUMNS,
  PeopleTable,
  type InvitationSelection,
} from './people-table';

const PAGE_SIZE = 20;

/**
 * Where the table is in the pages the API cut: the cursor the page on screen
 * was read with and its number. A new search, filter or sort starts again
 * from the first page.
 */
function usePeoplePaging(view: string) {
  const [paging, setPaging] = useState({ view, cursor: '', page: 1 });
  if (paging.view !== view) {
    const first = { view, cursor: '', page: 1 };
    setPaging(first);
    return { ...first, setPaging };
  }
  return { ...paging, setPaging };
}

/** The search, filter, sort and page the URL and the pager ask the API for. */
function usePeopleView(admin: boolean) {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const filter = readPeopleFilter(params.get('status'), admin);
  const sort = readPeopleSort(params.get('sort'));
  const q = (params.get('q') ?? '').trim();
  const [search, setSearch] = useDebouncedSearch(q, (value) =>
    replace({ q: value.trim() || undefined }),
  );
  const paging = usePeoplePaging(`${filter}\0${sort}\0${q}`);
  const people = usePeoplePage({
    status: filter,
    sort,
    limit: PAGE_SIZE,
    ...(q ? { q } : {}),
    ...(paging.cursor ? { cursor: paging.cursor } : {}),
  });
  return {
    filter,
    sort,
    q,
    search,
    setSearch,
    paging,
    people,
    applyFilter: (status: PeopleFilter) =>
      replace({
        status: status === DEFAULT_PEOPLE_FILTER ? undefined : status,
      }),
    changeSort: (value: PeopleSort) =>
      replace({ sort: value === 'name' ? undefined : value }),
    clearFilters: () => {
      setSearch('');
      replace({ status: undefined, q: undefined });
    },
  };
}

export function MembersScreen() {
  const { organization, role } = useOrganization();
  const admin = role === 'admin';
  const userId = useIdentity().data?.userId;
  const view = usePeopleView(admin);
  const { filter, q, people, applyFilter, clearFilters } = view;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const restoreFocus = () => searchRef.current?.focus();
  const eligibility = useLeaveEligibility();
  const [memberAction, setMemberAction] = useState<MemberSelection>();
  const keptMember = useKept(memberAction);
  const [invitationAction, setInvitationAction] =
    useState<InvitationSelection>();
  const keptInvitation = useKept(invitationAction);
  const [leaving, setLeaving] = useState(false);
  const copyLink = useCopyInviteLink(organization.id);

  const blocked = hasBlockingQueryError(people);
  const data = blocked ? undefined : people.data;

  return (
    <div className="flex flex-col gap-4">
      <PeopleToolbar
        view={view}
        admin={admin}
        searchRef={searchRef}
        filtersOpen={filtersOpen}
        onOpenFilters={() => setFiltersOpen(true)}
      />
      {people.isError && !blocked ? (
        <RequestError
          error={people.error}
          message={readFailure(people.error, copy.peopleRefreshFailed)}
          presentation="refresh"
          retry={() => void people.refetch()}
        />
      ) : null}
      <TableFrame>
        <PeopleTable
          rows={data?.items ?? []}
          admin={admin}
          userId={userId}
          onMember={setMemberAction}
          onInvitation={setInvitationAction}
          onCopyLink={copyLink}
          onLeave={() => setLeaving(true)}
          leaveDisabled={eligibility.blocked}
          leaveDisabledReason={leaveReason(eligibility)}
          state={peopleState({
            people,
            blocked,
            filter,
            q,
            onClear: clearFilters,
          })}
        />
        {data && data.items.length > 0 ? (
          <PeoplePager
            page={data}
            total={data.counts[filter] ?? 0}
            paging={view.paging}
          />
        ) : null}
      </TableFrame>
      {!admin ? <ReadOnlyNote>{copy.readOnly}</ReadOnlyNote> : null}
      <SettingsFilterSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        groups={[
          {
            key: 'status',
            label: copy.statusFilter,
            options: filterOptions(admin, data?.counts),
          },
        ]}
        values={{ status: filter }}
        defaults={{ status: DEFAULT_PEOPLE_FILTER }}
        onApply={(values) =>
          applyFilter(readPeopleFilter(values.status ?? null, admin))
        }
      />
      <HoldOpen open={memberAction !== undefined}>
        {keptMember ? (
          <MemberActionDialog
            open={memberAction !== undefined}
            restoreFocus={restoreFocus}
            selection={keptMember}
            currentRole={keptMember.member.role}
            close={() => setMemberAction(undefined)}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={invitationAction !== undefined}>
        {keptInvitation ? (
          <InvitationAction
            restoreFocus={restoreFocus}
            invitation={keptInvitation.invitation}
            action={keptInvitation.action}
            open={invitationAction !== undefined}
            onOpenChange={(open) => {
              if (!open) setInvitationAction(undefined);
            }}
            trigger={null}
          />
        ) : null}
      </HoldOpen>
      <LeaveDialog
        restoreFocus={restoreFocus}
        open={leaving}
        onOpenChange={setLeaving}
        trigger={null}
      />
    </div>
  );
}

function PeopleToolbar({
  view: {
    filter,
    sort,
    search,
    setSearch,
    applyFilter,
    changeSort,
    clearFilters,
  },
  admin,
  searchRef,
  filtersOpen,
  onOpenFilters,
}: {
  view: ReturnType<typeof usePeopleView>;
  admin: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  filtersOpen: boolean;
  onOpenFilters: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          ref={searchRef}
          type="search"
          controlSize="compact"
          name="people-search"
          autoComplete="off"
          aria-label={copy.search}
          placeholder={copy.search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="w-72 max-w-full"
        />
        <div className="ml-auto flex items-center gap-2">
          <FilterButton
            active={filter === DEFAULT_PEOPLE_FILTER ? 0 : 1}
            open={filtersOpen}
            onOpen={onOpenFilters}
          />
          <SortMenu sort={sort} onChange={changeSort} />
          {admin ? <InviteDialog /> : null}
        </div>
      </div>
      <ActiveFilters
        filters={
          filter === DEFAULT_PEOPLE_FILTER
            ? []
            : [
                {
                  key: 'status',
                  label: copy.statusFilter,
                  value: copy[filter],
                  onRemove: () => applyFilter(DEFAULT_PEOPLE_FILTER),
                },
              ]
        }
        onClear={clearFilters}
      />
    </>
  );
}

/** Previous and Next through the API's pages, by its keyset cursors. */
function PeoplePager({
  page,
  total,
  paging,
}: {
  page: OrganizationPeopleResponse;
  total: number;
  paging: ReturnType<typeof usePeoplePaging>;
}) {
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  function go(cursor: string | null, step: number) {
    if (cursor === null) return;
    paging.setPaging((current) => ({
      ...current,
      cursor,
      page: Math.max(1, current.page + step),
    }));
  }
  return (
    <div className="flex items-center justify-end border-t border-[var(--color-border-subtle)] px-3 py-2">
      <Pager
        index={paging.page}
        count={pageCount}
        label={copy.pager(paging.page, pageCount)}
        previousLabel={copy.previousPage}
        nextLabel={copy.nextPage}
        onPrevious={() => go(page.previousCursor, -1)}
        onNext={() => go(page.nextCursor, 1)}
      />
    </div>
  );
}

function filterOptions(admin: boolean, counts: PeopleCounts | undefined) {
  return visiblePeopleFilters(admin).map((value) => ({
    value,
    label: copy[value],
    count: counts?.[value],
  }));
}

function SortMenu({
  sort,
  onChange,
}: {
  sort: PeopleSort;
  onChange: (value: PeopleSort) => void;
}) {
  const label = sort === 'newest' ? copy.sortNewest : copy.sortName;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          aria-label={`${copy.sort}: ${label}`}
        >
          <ArrowUpDown aria-hidden="true" />
          <span className="text-[var(--color-text-tertiary)]">
            {copy.sort}:
          </span>
          <span>{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[200px]">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {copy.sortBy}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => onChange(readPeopleSort(value))}
        >
          {peopleSorts.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {value === 'newest' ? copy.sortNewest : copy.sortName}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The row that stands in for the people while there are none to show. */
function peopleState({
  people,
  blocked,
  filter,
  q,
  onClear,
}: {
  people: ReturnType<typeof usePeoplePage>;
  blocked: boolean;
  filter: PeopleFilter;
  q: string;
  onClear: () => void;
}) {
  if (blocked)
    return (
      <TableState
        columns={PEOPLE_COLUMNS}
        state="error"
        title={readFailure(people.error, copy.peopleUnavailable)}
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={() => void people.refetch()}
          >
            {apiCopy.retry}
          </Button>
        }
      />
    );
  if (people.data === undefined)
    return (
      <TableState
        columns={PEOPLE_COLUMNS}
        state="loading"
        title={copy.peopleLoading}
      />
    );
  if (people.data.items.length > 0) return undefined;
  if (q)
    return (
      <TableState
        columns={PEOPLE_COLUMNS}
        state="empty"
        title={copy.noMatch(q)}
        illustration={<RaccoonIllustration />}
        action={
          <Button type="button" variant="secondary" size="sm" onClick={onClear}>
            {copy.clearSearch}
          </Button>
        }
      />
    );
  return (
    <TableState
      columns={PEOPLE_COLUMNS}
      state="empty"
      title={filter === 'pending' ? copy.pendingEmpty : copy.filteredEmpty}
      illustration={<RaccoonIllustration />}
    />
  );
}

function leaveReason(eligibility: ReturnType<typeof useLeaveEligibility>) {
  if (!eligibility.blocked) return undefined;
  if (eligibility.restricted) return organizationCopy.lastAdminTitle;
  if (eligibility.unavailable) return organizationCopy.leaveUnavailable;
  return organizationCopy.checkingLeave;
}

/**
 * Copy invite link: the API returns the link the email carries, read on click
 * and never kept. Only the invited email can accept it.
 */
function useCopyInviteLink(orgId: string) {
  const link = useInvitationLinkMutation(orgId);
  return (invitation: InvitationSummary) =>
    link.mutate(invitation.id, {
      onSuccess: ({ url }) => {
        navigator.clipboard.writeText(url).then(
          () => toast.success(copy.linkCopied),
          () => toast.error(copy.linkCopyFailed),
        );
      },
      onError: (error) => toast.error(writeErrorMessage(error)),
    });
}
