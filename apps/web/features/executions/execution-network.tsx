'use client';
import { useState, type ReactNode } from 'react';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Button } from '@agentrail/ui/components/button';

import type { SimulationNetworkRow } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { useRunNetworkPages } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { LoadMore } from '../../components/feedback/load-more';
import { RequestError } from '../../components/feedback/request-error';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { executionDetailCopy as copy } from './copy';
import { contactedHosts, sitesByReceived, trafficOf } from './network-summary';
import { readFailure } from '../../lib/api-error-message';

// Bytes as the record counts them, shortened: "48kB".
export const bytes = new Intl.NumberFormat('en', {
  notation: 'compact',
  style: 'unit',
  unit: 'byte',
  unitDisplay: 'narrow',
});
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

/**
 * The attempt's network record: each request, connection and TLS
 * connection not decrypted, in the order the proxy wrote them, with its phase, under the record's own account of what it holds and
 * leaves out. An attempt with no record says why, never that it connected to
 * nothing.
 */
export function ExecutionNetwork({
  runId,
  attempt,
  modelCalls,
}: {
  runId: string;
  attempt: number | undefined;
  modelCalls?: number;
}) {
  const pages = useRunNetworkPages(runId, attempt);
  const retry = () => void pages.refetch();
  if (pages.isPending)
    return (
      <div role="status">
        <span className="sr-only">{copy.loadingNetwork}</span>
        <Skeleton aria-hidden="true" className="h-64 w-full" />
      </div>
    );
  const loaded = pages.data?.pages ?? [];
  const [first] = loaded;
  if (hasBlockingQueryError(pages) || !first)
    return (
      <RequestError
        error={pages.error}
        message={readFailure(pages.error, copy.networkUnavailable)}
        presentation="blocking"
        retry={retry}
      />
    );
  if ('unavailable' in first)
    return (
      <p className="text-[13px] text-muted-foreground">{first.unavailable}</p>
    );
  const rows = loaded.flatMap((page) =>
    'unavailable' in page ? [] : page.rows,
  );
  return (
    <NetworkRecord
      rows={rows}
      recorded={first.recorded}
      damaged={first.damagedLines.length}
      modelCalls={modelCalls}
      refresh={
        pages.isError ? (
          <RequestError
            error={pages.error}
            message={readFailure(pages.error, copy.networkUnavailable)}
            presentation="refresh"
            retry={retry}
          />
        ) : null
      }
      more={
        <LoadMore
          hasNextPage={pages.hasNextPage}
          isFetchingNextPage={pages.isFetchingNextPage}
          fetchNextPage={pages.fetchNextPage}
          label={copy.moreNetwork}
          loadingLabel={copy.loadingMoreLogs}
        />
      }
    />
  );
}

function NetworkRecord({
  rows,
  recorded,
  damaged,
  modelCalls,
  refresh,
  more,
}: {
  rows: SimulationNetworkRow[];
  recorded: string;
  damaged: number;
  modelCalls: number | undefined;
  refresh: ReactNode;
  more: ReactNode;
}) {
  const [raw, setRaw] = useState(false);
  const traffic = trafficOf(rows);
  const sites = sitesByReceived(rows);
  const hosts = contactedHosts(rows);
  const totalReceived = sites.reduce((sum, site) => sum + site.received, 0);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="flex items-center gap-1 text-[13px] text-muted-foreground">
        {copy.networkTitle}
        <InfoTip label={copy.networkAbout}>{recorded}</InfoTip>
      </p>
      {refresh}
      {damaged > 0 ? (
        <Badge variant="warning">{copy.damaged(damaged)}</Badge>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{copy.noNetwork}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <SummaryStat label={copy.hostsContacted} value={String(hosts)} />
            <SummaryStat
              label={copy.connections}
              value={String(traffic.connections)}
            />
            <SummaryStat
              label={copy.received}
              value={bytes.format(traffic.received)}
              caption={copy.acrossHosts}
            />
            <SummaryStat
              label={copy.sent}
              value={bytes.format(traffic.sent)}
              caption={copy.requestsAndUploads}
            />
          </div>
          <section className="rounded-md border bg-card">
            <div className="flex items-baseline justify-between gap-3 border-b px-4 py-3">
              <h2 className="text-sm font-medium">{copy.sitesContacted}</h2>
              <p className="text-xs text-muted-foreground">{copy.sitesOrder}</p>
            </div>
            <ul>
              {sites.map((site) => {
                const share =
                  totalReceived === 0
                    ? 0
                    : Math.round((site.received / totalReceived) * 100);
                return (
                  <li
                    key={site.host}
                    className="grid items-center gap-3 border-b px-4 py-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_8rem_auto]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {site.host}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {copy.siteRequests(site.requests)}
                      </p>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full bg-[var(--chart-1)]"
                        style={{ width: `${String(share)}%` }}
                      />
                    </div>
                    <p className="text-right text-xs text-muted-foreground">
                      {copy.trafficShare(share)}
                      <span className="block">
                        {bytes.format(site.received)}
                      </span>
                    </p>
                  </li>
                );
              })}
            </ul>
          </section>
          {modelCalls !== undefined && modelCalls > 0 ? (
            <p className="rounded-md border bg-card px-4 py-3 text-[13px] text-muted-foreground">
              {copy.modelCallsAside(modelCalls)}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-3 rounded-md border bg-card px-4 py-3">
            <div>
              <p className="text-sm font-medium">{copy.rawEvents}</p>
              <p className="text-xs text-muted-foreground">
                {copy.rawEventsHint(rows.length)}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={raw}
              onClick={() => setRaw((open) => !open)}
            >
              {raw ? copy.hideRaw : copy.showAll}
            </Button>
          </div>
          {raw ? (
            <Table wrapperClassName="max-h-[560px] overflow-y-auto rounded-md">
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow>
                  <TableHead className="w-28">
                    {copy.networkColumns.at}
                  </TableHead>
                  <TableHead className="w-20">
                    {copy.networkColumns.phase}
                  </TableHead>
                  <TableHead className="w-28">
                    {copy.networkColumns.kind}
                  </TableHead>
                  <TableHead>{copy.networkColumns.name}</TableHead>
                  <TableHead>{copy.networkColumns.what}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="font-mono text-xs">
                {rows.map((row) => (
                  <NetworkRow key={row.seq} row={row} />
                ))}
              </TableBody>
            </Table>
          ) : null}
        </>
      )}
      {raw ? more : null}
    </div>
  );
}

function SummaryStat({
  label,
  value,
  caption,
}: {
  label: string;
  value: string;
  caption?: string;
}) {
  return (
    <div className="rounded-md border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold">{value}</p>
      {caption ? (
        <p className="text-xs text-muted-foreground">{caption}</p>
      ) : null}
    </div>
  );
}

function NetworkRow({ row }: { row: SimulationNetworkRow }) {
  return (
    <TableRow>
      <TableCell className="text-muted-foreground">
        <time dateTime={row.startedAt}>
          {time.format(new Date(row.startedAt))}
        </time>
      </TableCell>
      <TableCell>{copy.networkPhases[row.phase]}</TableCell>
      <TableCell>
        <span className="inline-flex items-center gap-1">
          {copy.networkKinds[row.type]}
          {row.type === 'tls_refused' || row.type === 'tls_abandoned' ? (
            <InfoTip label={aboutLabel(copy.networkKinds[row.type])}>
              {tooltips.executions.connectionClosed}
            </InfoTip>
          ) : null}
        </span>
      </TableCell>
      <TableCell className="break-all whitespace-normal">
        {nameOf(row)}
      </TableCell>
      <TableCell className="break-all whitespace-normal">
        <NetworkDetail row={row} />
      </TableCell>
    </TableRow>
  );
}

// One network row as a line of the agent's log, in the tab's words.
export function NetworkLine({ row }: { row: SimulationNetworkRow }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <span>
        {copy.networkKinds[row.type]} {nameOf(row)}
      </span>
      <MetaSeparator />
      <NetworkDetail row={row} />
    </span>
  );
}

// What identifies the row: the request, the port or the TLS server name.
function nameOf(row: SimulationNetworkRow): string {
  switch (row.type) {
    case 'exchange':
      return `${row.method} ${row.url}`;
    case 'tcp':
      return copy.port(row.port);
    case 'passthrough':
    case 'tls_refused':
    case 'tls_abandoned':
      return row.serverName ?? copy.noServerName;
  }
}

// An exchange's status or error, time taken and whether the key was placed;
// a connection's bytes; why a TLS connection was not decrypted.
function NetworkDetail({ row }: { row: SimulationNetworkRow }) {
  switch (row.type) {
    case 'exchange':
      return (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {row.error === undefined ? (
            row.status
          ) : (
            <span className="text-destructive">{row.error}</span>
          )}
          {[
            copy.networkMs(row.ms),
            ...(row.decrypted ? [] : [copy.notDecrypted]),
            ...(row.keyPlaced ? [copy.keyPlaced] : []),
          ].map((part) => (
            <span key={part} className="inline-flex items-center gap-x-1.5">
              <MetaSeparator />
              {part}
            </span>
          ))}
        </span>
      );
    case 'tcp':
      return (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {copy.networkBytes(
            bytes.format(row.sent),
            bytes.format(row.received),
          )}
          {row.error === undefined ? null : (
            <>
              <MetaSeparator />
              <span className="text-destructive">{row.error}</span>
            </>
          )}
        </span>
      );
    case 'passthrough':
      return <span>{row.why}</span>;
    case 'tls_refused':
    case 'tls_abandoned':
      return <span className="text-destructive">{row.why}</span>;
  }
}
