'use client';

import { PageSample } from '../tour/page-sample';
import { useRef, useState, type ReactNode } from 'react';
import { SlidersHorizontal, RefreshCw } from 'lucide-react';
import { JOURNEY_COUNT_CAP } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { TablePagination } from '@agentrail/ui/components/pagination';
import { TableFrame } from '@agentrail/ui/components/table';
import { useJourneyPage } from '../../api/journeys/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { ShellTopBarActions } from '../../components/layout/top-bar-actions';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { pageWindow, useClampedPage } from '../../lib/page-window';
import { journeysCopy as copy } from './copy';
import {
  JOURNEY_PAGE_SIZES,
  hasJourneyFilters,
  pageSizeOf,
  type JourneyListFilters,
} from './filters';
import { JourneyToolbar } from './journey-filters';
import { JourneyTable } from './journey-table';
import { DbIpCredit } from './parts';
import { SetupChooser } from './setup-chooser';
import { useSourceFlow } from './source-flow';
import type { InstalledKind } from './source-dialog';
import { useJourneyFilters } from './use-journey-filters';

/**
 * The journeys list. `notice` is the edition's own line above the toolbar,
 * such as the hosted product's journeys its plan hides.
 */
export function JourneysScreen({ notice }: { notice?: ReactNode } = {}) {
  const state = useJourneyFilters();
  const real = useJourneyPage(state.query, state.page, state.pageSize);
  return (
    <PageSample
      pending={real.isPending}
      sample={<SampleJourneys state={state} notice={notice} />}
      empty={
        real.isSuccess &&
        !real.isPlaceholderData &&
        real.data.total === 0 &&
        !hasJourneyFilters(state.filters)
      }
    >
      <JourneysScreenContent state={state} page={real} notice={notice} />
    </PageSample>
  );
}

function SampleJourneys({
  state,
  notice,
}: {
  state: JourneyFilters;
  notice: ReactNode;
}) {
  const page = useJourneyPage(state.query, state.page, state.pageSize);
  return <JourneysScreenContent state={state} page={page} notice={notice} />;
}

type JourneysProps = {
  state: JourneyFilters;
  page: JourneyPage;
  notice: ReactNode;
};

function JourneysScreenContent({ state, page, notice }: JourneysProps) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-5"
    >
      <JourneysPanel state={state} page={page} notice={notice} />
    </div>
  );
}

type JourneyFilters = ReturnType<typeof useJourneyFilters>;

function JourneysPanel({ state, page, notice }: JourneysProps) {
  const { workspace, role } = useOrganization();
  const admin = role === 'admin';
  const list = journeyList(page, state.filters, state.page, state.pageSize);
  const { setPage } = state;
  useClampedPage({
    requested: state.page,
    pageCount: list.pageCount,
    settled: page.isSuccess && !page.isPlaceholderData,
    onClamp: setPage,
  });
  const button = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const setup = useJourneySetup(() =>
    (opener.current ?? button.current)?.focus(),
  );

  function open(target: HTMLButtonElement) {
    opener.current = target;
    setup.setChooser(true);
  }

  return (
    <>
      <h1 className="sr-only">{copy.title}</h1>
      <ShellTopBarActions>
        <Button
          variant="outline"
          size="sm"
          disabled={page.isFetching}
          onClick={() => {
            state.setPage(1);
            void page.refresh();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            data-icon="inline-start"
            className={page.isFetching ? 'motion-safe:animate-spin' : undefined}
          />
          {page.isFetching ? copy.refreshing : copy.refresh}
        </Button>
        {admin ? (
          <Button
            ref={button}
            size="sm"
            disabled={setup.unconfirmed}
            onClick={(event) => open(event.currentTarget)}
          >
            <SlidersHorizontal aria-hidden="true" data-icon="inline-start" />
            {copy.setupAction}
          </Button>
        ) : null}
      </ShellTopBarActions>
      <JourneyListError page={page} hidden={list.blocked} />
      {notice}
      {setup.notice}
      <JourneyToolbar
        filters={state.filters}
        total={list.total}
        counting={page.isPending}
        onUpdate={state.update}
      />
      <TableFrame>
        <JourneyTable
          journeys={list.rows}
          site={workspace.normalizedDomain}
          now={page.dataUpdatedAt}
          loading={list.loading}
          failed={list.blocked}
          onRetry={() => void page.refetch()}
          empty={list.none}
          noMatches={list.noMatches}
          admin={admin}
          setupDisabled={setup.unconfirmed}
          onSetup={open}
          onClear={state.clear}
        />
        {list.paged ? (
          <TablePagination
            page={list.page}
            pageCount={list.pageCount}
            rowsPerPage={state.pageSize}
            rowsPerPageOptions={JOURNEY_PAGE_SIZES}
            range={list.range}
            totalItems={copy.count(list.total ?? 0)}
            openEnded={list.openEnded}
            onPageChange={state.setPage}
            onRowsPerPageChange={(rows) => state.setPageSize(pageSizeOf(rows))}
          />
        ) : null}
      </TableFrame>
      {list.rows.some((journey) => journey.location?.source === 'dbip') ? (
        <DbIpCredit className="self-end" />
      ) : null}
      {admin ? (
        <SetupChooser
          open={setup.chooser}
          onOpenChange={setup.setChooser}
          onChoose={setup.choose}
          restoreFocus={setup.restoreFocus}
        />
      ) : null}
      {setup.dialogs}
    </>
  );
}

type JourneyPage = ReturnType<typeof useJourneyPage>;

// The page on screen, one request per page. Past the cap the list stops
// counting, so it offers pages only up to the cap and says there are more.
function journeyList(
  query: JourneyPage,
  filters: JourneyListFilters,
  page: number,
  pageSize: number,
) {
  const blocked = hasBlockingQueryError(query);
  const shown = blocked ? undefined : query.data;
  const total = shown?.total ?? null;
  const settled = query.isSuccess && !blocked;
  const filtered = hasJourneyFilters(filters);
  const none = settled && total === 0 && !filtered;
  const window = pageWindow({
    page,
    pageSize,
    total: total ?? 0,
    shown: shown?.items.length ?? 0,
    cap: JOURNEY_COUNT_CAP,
  });
  return {
    ...window,
    rows: none || shown === undefined ? [] : shown.items,
    blocked,
    total,
    none,
    loading: !blocked && shown === undefined,
    noMatches: settled && filtered && total === 0,
    openEnded: total !== null && total > JOURNEY_COUNT_CAP,
    paged: !blocked && total !== null && total > 0,
  };
}

function JourneyListError({
  page,
  hidden,
}: {
  page: JourneyPage;
  hidden: boolean;
}) {
  if (!page.isError || hidden) return null;
  return (
    <RequestError
      error={page.error}
      message={readFailure(page.error, copy.refreshFailed)}
      presentation="refresh"
      retry={() => void page.refetch()}
    />
  );
}

function useJourneySetup(focusOpener: () => void) {
  const openingKind = useRef(false);
  const [chooser, setChooser] = useState(false);
  const flow = useSourceFlow({
    onRecover: focusOpener,
    onBack: () => setChooser(true),
  });

  function choose(kind: InstalledKind) {
    openingKind.current = true;
    setChooser(false);
    flow.start(kind, focusOpener);
  }

  function restoreFocus() {
    if (openingKind.current) {
      openingKind.current = false;
      return;
    }
    focusOpener();
  }

  return {
    chooser,
    setChooser,
    unconfirmed: flow.unconfirmed,
    notice: flow.notice,
    dialogs: flow.dialogs,
    choose,
    restoreFocus,
  };
}
