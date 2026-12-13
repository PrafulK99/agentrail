'use client';

import { PageSample } from '../tour/page-sample';
import { TourPending } from '../tour/tour-pending';
import { productTourSampleIdPrefix } from '@agentrail/contracts';
import { Fragment, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, Clock, Globe } from 'lucide-react';
import type {
  AgentReadinessScanDetail,
  AgentReadinessScanView,
} from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { ApiError } from '../../api/errors';
import {
  useReadinessScan,
  useRecentReadinessScans,
} from '../../api/agent-readiness/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { useChatPageRecord } from '../ask-agentrail/page-record';
import { durationOf } from '../executions/format';
import { readinessTerms as terms, scanCopy as copy } from './copy';
import { EvidenceSheet } from './evidence-sheet';
import { FixActions } from './fix-actions';
import { addressHost, scanWhen } from './format';
import { ReadinessError } from './readiness-error';
import { LayerTabs, ScanChecks, useCheckBrowser } from './scan-checks';
import { ScanFixNext, ScanHero } from './score-summary';

type Result = NonNullable<AgentReadinessScanDetail['result']>;

export function ScanScreen({ scanId }: { scanId: string }) {
  const router = useRouter();
  const sampleRecord = scanId.startsWith(productTourSampleIdPrefix);
  return (
    <PageSample
      pending={false}
      empty={sampleRecord}
      sampleRecord={sampleRecord}
      exitHref={sampleRecord ? routes.agentReadiness : undefined}
      onExit={() => router.replace(routes.agentReadiness)}
    >
      <ScanScreenContent scanId={scanId} />
    </PageSample>
  );
}

function ScanScreenContent({ scanId }: { scanId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4"
    >
      <StoredScan scanId={scanId} />
    </div>
  );
}

function StoredScan({ scanId }: { scanId: string }) {
  const detail = useReadinessScan(scanId);
  const scan = detail.data?.scan;
  useChatPageRecord(
    scan
      ? {
          kind: 'readiness_scan',
          id: scan.id,
          name: copy.title(scanWhen(scan)),
        }
      : null,
  );
  if (detail.isPending)
    return (
      <TourPending>
        <PageLoading label={copy.loading} presentation="summary" />
      </TourPending>
    );
  if (hasBlockingQueryError(detail) || !detail.data) {
    // The API refuses an id that is not an id at all (400) and finds nothing
    // for one that names no scan here, or a deleted one (404).
    const missing =
      detail.error instanceof ApiError &&
      (detail.error.status === 400 || detail.error.status === 404);
    return (
      <ReadinessError
        title={missing ? copy.missing : copy.unavailable}
        description={
          missing ? copy.missingDescription : copy.unavailableDescription
        }
        error={detail.error}
        {...(missing ? {} : { retry: () => void detail.refetch() })}
      />
    );
  }
  return (
    <ScanPage
      detail={detail.data}
      refreshError={detail.isError ? detail.error : undefined}
      retry={() => void detail.refetch()}
    />
  );
}

function ScanPage({
  detail,
  refreshError,
  retry,
}: {
  detail: AgentReadinessScanDetail;
  refreshError: unknown;
  retry: () => void;
}) {
  const { scan, result } = detail;
  return (
    <>
      <Link
        href={routes.agentReadiness}
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        {copy.back}
      </Link>
      {result ? null : (
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="text-xl font-semibold">
            {copy.title(scanWhen(scan))}
          </h1>
          <ScanFacts scan={scan} />
        </div>
      )}
      {refreshError ? (
        <RequestError
          error={refreshError}
          message={readFailure(refreshError, copy.refreshFailed)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {scan.ending && scan.ending !== 'finished' && scan.endingCause ? (
        <Alert variant="error">
          <AlertDescription>
            <p className="font-medium">{terms.endings[scan.ending]}</p>
            <p className="break-words">{scan.endingCause}</p>
            <p>{copy.noScore}</p>
          </AlertDescription>
        </Alert>
      ) : null}
      {scan.state !== 'ended' ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          {copy.notEnded}
        </p>
      ) : null}
      {result ? <ScanResult scan={scan} result={result} /> : null}
    </>
  );
}

// A finished scan's score, its checks and their findings. Findings selected
// anywhere on the page make one fix prompt.
function ScanResult({
  scan,
  result,
}: {
  scan: AgentReadinessScanView;
  result: Result;
}) {
  // The newest scans, for the finished scan this one's score moved from.
  const recent = useRecentReadinessScans();
  const browser = useCheckBrowser(result);
  const [evidenceId, setEvidenceId] = useState<string>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const select = (findingIds: readonly string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of findingIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  return (
    <>
      {recent.isError ? (
        <RequestError
          error={recent.error}
          message={readFailure(recent.error, copy.movementFailed)}
          presentation="refresh"
          retry={() => void recent.refetch()}
        />
      ) : null}
      <div data-tour="finding" className="flex flex-col gap-4">
        <ScanHero
          scan={scan}
          scans={recent.data?.items ?? []}
          result={result}
        />
        <LayerTabs layers={result.layers} browser={browser} />
        <ScanFixNext result={result} onCheck={browser.choose} />
      </div>
      <div data-tour="scanEvidence">
        <ScanChecks
          scanId={scan.id}
          result={result}
          browser={browser}
          selected={selected}
          onSelect={select}
          onEvidence={setEvidenceId}
        />
      </div>
      <FixActions
        scanId={scan.id}
        selected={[...selected]}
        onClear={() => setSelected(new Set())}
      />
      <EvidenceSheet
        scanId={scan.id}
        evidenceId={evidenceId}
        onClose={() => setEvidenceId(undefined)}
      />
    </>
  );
}

const stateDot = 'size-2 shrink-0 rounded-full';

function stateTone(scan: AgentReadinessScanView) {
  if (scan.state !== 'ended') return 'bg-[var(--dot-warning)]';
  if (scan.ending === 'finished') return 'bg-[var(--color-bg-success)]';
  return 'bg-[var(--color-bg-danger-solid)]';
}

// A scan with no score: how it ended (or where it is), how it was started,
// how long it took, how far it got, and the addresses it was given.
function ScanFacts({ scan }: { scan: AgentReadinessScanView }) {
  const hosts = [
    ...new Set(scan.surfaces.map((surface) => addressHost(surface.url))),
  ];
  const facts = [
    <span key="state" className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className={`${stateDot} ${stateTone(scan)}`} />
      {scan.ending ? terms.endings[scan.ending] : terms.states[scan.state]}
    </span>,
    <span key="trigger">{terms.triggers[scan.trigger]}</span>,
    scan.claimedAt && scan.endedAt ? (
      <span key="took" className="inline-flex items-center gap-1.5">
        <Clock aria-hidden="true" className="size-3.5" />
        {copy.took(durationOf(scan.claimedAt, scan.endedAt))}
      </span>
    ) : null,
    scan.coverage ? (
      <span key="coverage">{terms.coverages[scan.coverage]}</span>
    ) : null,
    hosts.length > 0 ? (
      <span key="hosts" className="inline-flex min-w-0 items-center gap-1.5">
        <Globe aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="sr-only">{copy.surfaces}: </span>
        <span className="min-w-0 break-all">{hosts.join(', ')}</span>
      </span>
    ) : null,
  ].filter((fact) => fact !== null);
  return (
    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-muted-foreground">
      {facts.map((fact, index) => (
        <Fragment key={fact.key}>
          {index > 0 ? <MetaSeparator /> : null}
          {fact}
        </Fragment>
      ))}
    </p>
  );
}
