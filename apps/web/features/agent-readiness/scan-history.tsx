'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { AgentReadinessScanView } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { Delta } from '@agentrail/ui/components/delta';
import { TablePagination } from '@agentrail/ui/components/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
  TableState,
} from '@agentrail/ui/components/table';
import { useReadinessScanPage } from '../../api/agent-readiness/queries';
import { RequestError } from '../../components/feedback/request-error';
import { apiCopy } from '../../copy/api';
import { readFailure } from '../../lib/api-error-message';
import { useTableWindow } from '../../lib/page-window';
import { routes } from '../../lib/routes';
import { timeAgo } from '../executions/format';
import { readinessCopy as copy, readinessTerms as terms } from './copy';
import { previousFinished, scanWhen, scoreDelta, scoreText } from './format';

const COLUMNS = 7;
const PAGE_SIZES = [5, 10, 20, 50] as const;

function canCompare(scan: AgentReadinessScanView) {
  return scan.ending === 'finished' && scan.score !== null;
}

// The scans read so far, each once, newest first: a row's score moves from
// the finished scan before it, which may sit on the next page or among the
// newest scans the overview read.
function knownScans(
  ...lists: readonly (readonly AgentReadinessScanView[])[]
): AgentReadinessScanView[] {
  const byId = new Map<string, AgentReadinessScanView>();
  for (const scan of lists.flat()) byId.set(scan.id, scan);
  return [...byId.values()].toSorted((left, right) =>
    left.createdAt < right.createdAt ? 1 : -1,
  );
}

// A page of the history not read yet: still being read, or its read failed.
function UnreadPage({ error, retry }: { error: unknown; retry: () => void }) {
  if (error === undefined) {
    return (
      <TableState columns={COLUMNS} state="loading" title={copy.loading} />
    );
  }
  return (
    <TableState
      columns={COLUMNS}
      state="error"
      title={readFailure(error, copy.refreshFailed)}
      action={
        <Button type="button" size="sm" variant="secondary" onClick={retry}>
          {apiCopy.retry}
        </Button>
      }
    />
  );
}

// The comparison two ticked scans open, the older as "from"; none until two
// are ticked, wherever they were ticked.
function comparisonOf(selected: readonly AgentReadinessScanView[]) {
  const [newer, older] = selected.toSorted((left, right) =>
    left.createdAt < right.createdAt ? 1 : -1,
  );
  return selected.length === 2 && newer && older
    ? routes.agentReadinessComparison(older.id, newer.id)
    : undefined;
}

// Every scan opens its page, whatever its state. Two finished scans can be
// ticked and compared, the older as "from", on the same page or not. The
// history reads one page at a time.
export function ScanHistory({
  recent,
}: {
  recent: readonly AgentReadinessScanView[];
}) {
  const [selected, setSelected] = useState<readonly AgentReadinessScanView[]>(
    [],
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const history = useReadinessScanPage(page, pageSize);
  const shown = history.data;
  const window = useTableWindow({
    page,
    pageSize,
    query: history,
    onClamp: setPage,
  });
  const rows = shown?.items ?? [];
  const total = shown?.total;
  const scans = knownScans(recent, rows);
  const selectedIds = selected.map((scan) => scan.id);
  const compare = comparisonOf(selected);
  const selectionFull = selected.length >= 2;
  // Everything fits on one page: no pager.
  const onePage = total !== undefined && total <= pageSize && page === 1;

  function toggle(scan: AgentReadinessScanView, on: boolean) {
    setSelected((current) =>
      on ? [...current, scan] : current.filter((item) => item.id !== scan.id),
    );
  }

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <HistoryHeading selected={selected.length} compare={compare} />
      {history.isError && shown !== undefined ? (
        <RequestError
          error={history.error}
          message={readFailure(history.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void history.refetch()}
        />
      ) : null}
      <TableFrame>
        <Table presentation="people">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <span className="sr-only">{copy.selectScans}</span>
              </TableHead>
              <TableHead className="w-44">{copy.startedAt}</TableHead>
              <TableHead className="w-56">{copy.howStarted}</TableHead>
              <TableHead>{copy.ending}</TableHead>
              <TableHead className="w-24">{copy.score}</TableHead>
              <TableHead>{copy.coverage}</TableHead>
              <TableHead className="w-16">
                <span className="sr-only">{copy.open}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown === undefined ? (
              <UnreadPage
                error={history.isError ? history.error : undefined}
                retry={() => void history.refetch()}
              />
            ) : (
              rows.map((scan) => (
                <ScanRow
                  key={scan.id}
                  scan={scan}
                  scans={scans}
                  readAt={history.dataUpdatedAt}
                  selected={selectedIds.includes(scan.id)}
                  selectionFull={selectionFull}
                  onToggle={toggle}
                />
              ))
            )}
          </TableBody>
        </Table>
        {onePage ? null : (
          <HistoryPager
            page={page}
            pageSize={pageSize}
            total={total}
            window={window}
            onPage={setPage}
            onPageSize={(next) => {
              setPageSize(next);
              setPage(1);
            }}
          />
        )}
      </TableFrame>
    </section>
  );
}

function HistoryPager({
  page,
  pageSize,
  total,
  window,
  onPage,
  onPageSize,
}: {
  page: number;
  pageSize: number;
  total: number | undefined;
  window: ReturnType<typeof useTableWindow>;
  onPage: (page: number) => void;
  onPageSize: (pageSize: number) => void;
}) {
  return (
    <TablePagination
      page={window?.page ?? page}
      pageCount={window?.pageCount ?? page}
      rowsPerPage={pageSize}
      rowsPerPageOptions={PAGE_SIZES}
      range={window?.range ?? '…'}
      totalItems={total ?? '…'}
      onPageChange={onPage}
      onRowsPerPageChange={onPageSize}
    />
  );
}

// The history's title, how many scans are ticked, and Compare, which opens
// once two are.
function HistoryHeading({
  selected,
  compare,
}: {
  selected: number;
  compare: string | undefined;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 data-tour="history" className="text-[15px] font-semibold">
        {copy.history}
      </h2>
      <div className="flex items-center gap-3">
        {selected > 0 ? (
          <p className="text-xs text-muted-foreground">
            {copy.scansSelected(selected)}
          </p>
        ) : null}
        {compare ? (
          <Button asChild size="sm" variant="secondary">
            <Link href={compare}>{copy.compare}</Link>
          </Button>
        ) : (
          <Button type="button" size="sm" variant="secondary" disabled>
            {copy.compare}
          </Button>
        )}
      </div>
    </div>
  );
}

function ScanRow({
  scan,
  scans,
  readAt,
  selected,
  selectionFull,
  onToggle,
}: {
  scan: AgentReadinessScanView;
  scans: readonly AgentReadinessScanView[];
  readAt: number;
  selected: boolean;
  selectionFull: boolean;
  onToggle: (scan: AgentReadinessScanView, on: boolean) => void;
}) {
  return (
    <TableRow data-state={selected ? 'selected' : undefined}>
      <TableCell>
        {canCompare(scan) ? (
          <Checkbox
            className="relative z-10"
            aria-label={copy.selectScan(scanWhen(scan))}
            checked={selected}
            disabled={selectionFull && !selected}
            onCheckedChange={(on) => onToggle(scan, on === true)}
          />
        ) : null}
      </TableCell>
      <TableCell>
        <div className="flex min-w-0 flex-col">
          <TableRowLink>
            <Link
              href={routes.agentReadinessScan(scan.id)}
              title={scanWhen(scan)}
              className="font-medium text-foreground"
            >
              {timeAgo(scan.createdAt, readAt)}
            </Link>
          </TableRowLink>
          <time
            dateTime={scan.createdAt}
            className="text-[11px] leading-4 text-muted-foreground"
          >
            {scanWhen(scan)}
          </time>
        </div>
      </TableCell>
      <TableCell className="truncate text-[var(--color-text-muted-strong)]">
        {copy.historyTriggers[scan.trigger]}
      </TableCell>
      <TableCell className="max-w-0" title={scan.endingCause ?? undefined}>
        {scan.ending ? (
          <span className="flex min-w-0 flex-col text-[var(--color-text-muted-strong)]">
            <span>{terms.endings[scan.ending]}</span>
            {scan.ending !== 'finished' && scan.endingCause ? (
              <span className="truncate text-xs text-muted-foreground">
                {scan.endingCause}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="text-muted-foreground">
            {terms.states[scan.state]}
          </span>
        )}
      </TableCell>
      <TableCell>
        <ScoreCell
          score={scan.score}
          delta={scoreDelta(scan, previousFinished(scans, scan))}
        />
      </TableCell>
      <TableCell
        className={
          scan.coverage && scan.coverage !== 'done'
            ? 'text-[var(--tone-warning-ink)]'
            : 'text-muted-foreground'
        }
      >
        {scan.coverage ? terms.coverages[scan.coverage] : '—'}
      </TableCell>
      <TableCell>
        <span className="font-medium text-[var(--color-text-accent)]">
          {copy.open}
        </span>
      </TableCell>
    </TableRow>
  );
}

// A scan's score and how it moved from the finished scan before it.
function ScoreCell({
  score,
  delta,
}: {
  score: number | null;
  delta: number | undefined;
}) {
  return (
    <>
      {score === null ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <span className="inline-flex items-baseline gap-1.5">
          <span className="font-numeric text-[15px] leading-[22px] font-semibold">
            {scoreText(score)}
          </span>
          {delta !== undefined && delta !== 0 ? (
            <Delta
              value={delta > 0 ? `+${String(delta)}` : String(delta)}
              tone={delta > 0 ? 'positive' : 'negative'}
            />
          ) : null}
        </span>
      )}
    </>
  );
}
