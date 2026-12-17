'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { Plus, TriangleAlert } from 'lucide-react';
import type { Tag, TagListItem, TagPage } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { TablePagination } from '@agentrail/ui/components/pagination';
import { TableFrame } from '@agentrail/ui/components/table';
import { useAllTags, useTagPage } from '../../api/tags/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { useTableWindow, type PageWindow } from '../../lib/page-window';
import { tagCopy as copy } from './copy';
import { groupsInUse, tagRow } from './model';
import { TagDialog } from './tag-dialog';
import { TagRemoveDialog } from './tag-remove-dialog';
import { TagsEmpty, TagsError, TagsLoading } from './tag-states';
import {
  TagGroupFilter,
  TagSortMenu,
  TagTable,
  type TagRow,
} from './tag-table';
import { useTagFilters } from './use-tag-filters';

type Editing = { kind: 'create' } | { kind: 'edit'; tag: Tag };

export function TagsPanel() {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const filters = useTagFilters();
  // Every tag, for the group chips and the dialogs' name checks, and the
  // page of the table on screen, read on its own.
  const query = useAllTags();
  const list = useTagPage({
    page: filters.page,
    pageSize: filters.pageSize,
    sort: filters.sort,
    ...(filters.group === undefined ? {} : { group: filters.group }),
  });
  const online = useOnline();
  const [editing, setEditing] = useState<Editing>();
  const [removing, setRemoving] = useState<TagListItem>();
  const opener = useRef<HTMLElement | null>(null);
  const blocked = hasBlockingQueryError(list);
  const { paginate } = filters;
  const clamp = useCallback((page: number) => paginate({ page }), [paginate]);
  const window = useTableWindow({
    page: filters.page,
    pageSize: filters.pageSize,
    query: list,
    onClamp: clamp,
  });

  function remember(node: EventTarget | null) {
    opener.current = node instanceof HTMLElement ? node : null;
  }

  function close() {
    const node = opener.current;
    opener.current = null;
    setEditing(undefined);
    setRemoving(undefined);
    node?.focus();
  }

  if (list.data === undefined || window === undefined || blocked) {
    return blocked ? (
      <TagsError
        retry={() => {
          void query.refetch();
          void list.refetch();
        }}
      />
    ) : (
      <TagsLoading />
    );
  }

  const refreshError = list.isError
    ? list.error
    : query.isError
      ? query.error
      : undefined;
  return (
    <TagsLoaded
      allTags={query.data}
      page={list.data}
      window={window}
      readAt={list.dataUpdatedAt}
      admin={admin}
      online={online}
      refreshError={online ? refreshError : undefined}
      refetch={() => {
        void query.refetch();
        void list.refetch();
      }}
      filters={filters}
      editing={editing}
      removing={removing}
      onEdit={setEditing}
      onRemove={setRemoving}
      openerRef={opener}
      onClose={close}
      remember={remember}
    />
  );
}

function TagsLoaded({
  allTags,
  page,
  window,
  readAt,
  admin,
  online,
  refreshError,
  refetch,
  filters,
  editing,
  removing,
  onEdit,
  onRemove,
  openerRef,
  onClose,
  remember,
}: {
  allTags: readonly TagListItem[] | undefined;
  page: TagPage;
  window: PageWindow;
  readAt: number;
  admin: boolean;
  online: boolean;
  refreshError: unknown;
  refetch: () => void;
  filters: ReturnType<typeof useTagFilters>;
  editing: Editing | undefined;
  removing: TagListItem | undefined;
  onEdit: (editing: Editing) => void;
  onRemove: (tag: TagListItem | undefined) => void;
  openerRef: { current: HTMLElement | null };
  onClose: () => void;
  remember: (node: EventTarget | null) => void;
}) {
  const knownTags = allTags ?? page.items;
  const hasTags =
    allTags !== undefined
      ? allTags.length > 0
      : page.total > 0 || filters.group !== undefined;
  const counts = groupCounts((allTags ?? []).map((tag) => tagRow(tag, readAt)));
  const groupTotal =
    allTags?.length ?? (filters.group === undefined ? page.total : undefined);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h1 className="sr-only">{copy.title}</h1>
      {online ? null : <OfflineNotice refetch={refetch} />}
      {refreshError !== undefined ? (
        <RequestError
          error={refreshError}
          message={readFailure(refreshError, copy.refreshFailed)}
          presentation="refresh"
          retry={refetch}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {admin && hasTags ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mr-auto"
            onClick={(event) => {
              remember(event.currentTarget);
              onEdit({ kind: 'create' });
            }}
          >
            <Plus aria-hidden="true" />
            {copy.add}
          </Button>
        ) : null}
        <TagSortMenu value={filters.sort} onChange={filters.changeSort} />
        <TagGroupFilter
          groups={allTags ? groupsInUse(allTags.map((tag) => tag.name)) : []}
          counts={counts}
          value={filters.group}
          total={groupTotal}
          onChange={filters.changeGroup}
        />
      </div>
      <TagResults
        hasTags={hasTags}
        rows={page.items.map((tag) => tagRow(tag, readAt))}
        total={page.total}
        window={window}
        admin={admin}
        filters={filters}
        openerRef={openerRef}
        onEdit={onEdit}
        onRemove={onRemove}
      />
      <TagDialogs
        tags={knownTags}
        editing={editing}
        removing={removing}
        onClose={onClose}
        restoreFocus={() => openerRef.current?.focus()}
      />
    </div>
  );
}

function OfflineNotice({ refetch }: { refetch: () => void }) {
  return (
    <Alert variant="warning" className="items-center">
      <TriangleAlert aria-hidden="true" />
      <AlertDescription className="flex-row items-center justify-between gap-3 leading-[18px]">
        <span>{copy.offline}</span>
        <button
          type="button"
          className="shrink-0 font-semibold underline"
          onClick={refetch}
        >
          {copy.retryNow}
        </button>
      </AlertDescription>
    </Alert>
  );
}

// The page on screen, in the order and group the API was asked for.
function TagResults({
  hasTags,
  rows,
  total,
  window,
  admin,
  filters,
  openerRef,
  onEdit,
  onRemove,
}: {
  hasTags: boolean;
  rows: readonly TagRow[];
  total: number;
  window: PageWindow;
  admin: boolean;
  filters: ReturnType<typeof useTagFilters>;
  openerRef: { current: HTMLElement | null };
  onEdit: (editing: Editing) => void;
  onRemove: (tag: TagListItem) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      {!hasTags ? (
        <TagsEmpty
          admin={admin}
          onAdd={(button) => {
            openerRef.current = button;
            onEdit({ kind: 'create' });
          }}
        />
      ) : (
        <div data-tour="group">
          <TableFrame className="rounded-md">
            <TagTable
              rows={rows}
              admin={admin}
              onEdit={(tag) => {
                openerRef.current = document.getElementById(
                  `tag-actions-${tag.id}`,
                );
                onEdit({ kind: 'edit', tag });
              }}
              onRemove={(tag) => {
                openerRef.current = document.getElementById(
                  `tag-actions-${tag.id}`,
                );
                onRemove(tag);
              }}
            />
          </TableFrame>
          {total > 0 ? (
            <TablePagination
              page={window.page}
              pageCount={window.pageCount}
              rowsPerPage={filters.pageSize}
              rowsPerPageOptions={[...filters.pageSizes]}
              range={window.range}
              totalItems={total}
              onPageChange={(nextPage) => filters.paginate({ page: nextPage })}
              onRowsPerPageChange={(nextPageSize) =>
                filters.paginate({ pageSize: nextPageSize })
              }
            />
          ) : null}
        </div>
      )}
      {hasTags && total === 0 ? (
        <div className="flex flex-col items-center gap-3 px-3 py-10 text-center">
          <p className="text-sm text-muted-foreground">{copy.emptyGroup}</p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => filters.changeGroup(undefined)}
          >
            {copy.clearFilters}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function TagDialogs({
  tags,
  editing,
  removing,
  onClose,
  restoreFocus,
}: {
  tags: readonly Tag[];
  editing: Editing | undefined;
  removing: TagListItem | undefined;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const keptEditing = useKept(editing);
  const keptRemoving = useKept(removing);
  const editingTag = keptEditing?.kind === 'edit' ? keptEditing.tag : undefined;
  return (
    <>
      <HoldOpen open={editing !== undefined}>
        {keptEditing ? (
          <TagDialog
            key={editingTag?.id ?? 'create'}
            open={editing !== undefined}
            tag={editingTag}
            tags={tags}
            onClose={onClose}
            restoreFocus={restoreFocus}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={removing !== undefined}>
        {keptRemoving ? (
          <TagRemoveDialog
            open={removing !== undefined}
            tag={keptRemoving}
            onClose={onClose}
            restoreFocus={restoreFocus}
          />
        ) : null}
      </HoldOpen>
    </>
  );
}

function groupCounts(rows: readonly TagRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.group === undefined) continue;
    const key = row.group.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}
