'use client';

import { useCallback, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { Topic } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { TablePagination } from '@agentrail/ui/components/pagination';
import { TableFrame } from '@agentrail/ui/components/table';
import { useTopicPage } from '../../api/topics/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { useTableWindow } from '../../lib/page-window';
import { topicCopy as copy } from './copy';
import { TopicDeleteDialog } from './topic-delete-dialog';
import { TopicDialog } from './topic-dialog';
import { TopicsEmpty, TopicsError, TopicsLoading } from './topic-states';
import { TopicTable } from './topic-table';
import { useTopicFilters } from './use-topic-filters';

type Editing = { kind: 'create' } | { kind: 'edit'; topic: Topic };

export function TopicsPanel() {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const filters = useTopicFilters();
  const query = useTopicPage(filters.page, filters.pageSize);
  const [editing, setEditing] = useState<Editing>();
  const [removing, setRemoving] = useState<Topic>();
  const opener = useRef<HTMLElement | null>(null);
  const blocked = hasBlockingQueryError(query);
  const { paginate } = filters;
  const clamp = useCallback((page: number) => paginate({ page }), [paginate]);
  const window = useTableWindow({
    page: filters.page,
    pageSize: filters.pageSize,
    query: query,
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

  if (query.data === undefined || window === undefined || blocked) {
    return blocked ? (
      <TopicsError error={query.error} retry={() => void query.refetch()} />
    ) : (
      <TopicsLoading />
    );
  }

  const { items: topics, total } = query.data;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h1 className="sr-only">{copy.title}</h1>
      {admin && total > 0 ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={(event) => {
              remember(event.currentTarget);
              setEditing({ kind: 'create' });
            }}
          >
            <Plus aria-hidden="true" />
            {copy.add}
          </Button>
        </div>
      ) : null}
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void query.refetch()}
        />
      ) : null}
      <section className="flex min-w-0 flex-col gap-3">
        {total === 0 ? (
          <TopicsEmpty
            admin={admin}
            onAdd={(button) => {
              opener.current = button;
              setEditing({ kind: 'create' });
            }}
          />
        ) : (
          <div data-tour="need">
            <TableFrame className="rounded-md">
              <TopicTable
                topics={topics}
                admin={admin}
                onEdit={(topic) => {
                  opener.current = document.getElementById(
                    `topic-actions-${topic.id}`,
                  );
                  setEditing({ kind: 'edit', topic });
                }}
                onRemove={(topic) => {
                  opener.current = document.getElementById(
                    `topic-actions-${topic.id}`,
                  );
                  setRemoving(topic);
                }}
              />
            </TableFrame>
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
          </div>
        )}
      </section>
      <TopicDialogs
        editing={editing}
        removing={removing}
        onClose={close}
        restoreFocus={() => opener.current?.focus()}
      />
    </div>
  );
}

function TopicDialogs({
  editing,
  removing,
  onClose,
  restoreFocus,
}: {
  editing: Editing | undefined;
  removing: Topic | undefined;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const keptEditing = useKept(editing);
  const keptRemoving = useKept(removing);
  return (
    <>
      <HoldOpen open={editing?.kind === 'edit'}>
        {keptEditing?.kind === 'edit' ? (
          <TopicDialog
            open={editing?.kind === 'edit'}
            topic={keptEditing.topic}
            onClose={onClose}
            restoreFocus={restoreFocus}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={editing?.kind === 'create'}>
        <TopicDialog
          open={editing?.kind === 'create'}
          topic={undefined}
          onClose={onClose}
          restoreFocus={restoreFocus}
        />
      </HoldOpen>
      <HoldOpen open={removing !== undefined}>
        {keptRemoving ? (
          <TopicDeleteDialog
            open={removing !== undefined}
            topic={keptRemoving}
            onClose={onClose}
            restoreFocus={restoreFocus}
          />
        ) : null}
      </HoldOpen>
    </>
  );
}
