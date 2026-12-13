'use client';

import type { Observation } from '@agentrail/contracts';
import { MetaItem, MetaList } from '@agentrail/ui/components/meta-list';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  Sheet,
  SheetContent,
  SheetBody,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { useReadinessEvidence } from '../../api/agent-readiness/queries';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { dateTime } from '../executions/format';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { evidenceCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';

// One observation, whole: what the scan requested and what came back. The
// body is shown as it was kept, as text, never rendered.
export function EvidenceSheet({
  scanId,
  evidenceId,
  onClose,
}: {
  scanId: string;
  evidenceId: string | undefined;
  onClose: () => void;
}) {
  const evidence = useReadinessEvidence(scanId, evidenceId);
  return (
    <Sheet
      open={evidenceId !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{copy.title}</SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-6">
          {evidence.isPending ? (
            <PageLoading label={copy.loading} presentation="summary" />
          ) : evidence.isError ? (
            <RequestError
              error={evidence.error}
              message={readFailure(evidence.error, copy.unavailable)}
              retry={() => void evidence.refetch()}
            />
          ) : (
            <ObservationView observation={evidence.data} />
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function ObservationView({ observation }: { observation: Observation }) {
  return (
    <>
      <MetaList>
        <MetaItem label={copy.kind}>{observation.kind}</MetaItem>
        <MetaItem label={copy.state}>{observation.state}</MetaItem>
        {observation.reasonCode ? (
          <MetaItem label={copy.reason}>
            <code>{observation.reasonCode}</code>
          </MetaItem>
        ) : null}
        <MetaItem label={copy.captured}>
          {dateTime.format(new Date(observation.capturedAt))}
        </MetaItem>
      </MetaList>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">{copy.request}</h3>
        <MetaList>
          <MetaItem label={copy.requested}>
            <span className="break-all">
              {observation.request.method} {observation.requestedUrl}
            </span>
          </MetaItem>
          {observation.finalUrl !== observation.requestedUrl ? (
            <MetaItem label={copy.landed}>
              <span className="break-all">{observation.finalUrl}</span>
            </MetaItem>
          ) : null}
        </MetaList>
        <Headers headers={observation.request.headers} />
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">{copy.response}</h3>
        <MetaList>
          <MetaItem
            label={copy.status}
            labelTip={
              <InfoTip label={aboutLabel(copy.status)}>
                {tooltips.glossary.httpStatus}
              </InfoTip>
            }
          >
            {observation.response.status ?? copy.noStatus}
          </MetaItem>
        </MetaList>
        <Headers headers={observation.response.headers} />
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-medium text-muted-foreground">
            {copy.body}
          </h4>
          {observation.response.text === null ? (
            <p className="text-[13px] text-muted-foreground">{copy.noBody}</p>
          ) : (
            <pre className="max-h-[60vh] overflow-auto border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap">
              {observation.response.text}
            </pre>
          )}
        </div>
      </section>
    </>
  );
}

function Headers({ headers }: { headers: Observation['response']['headers'] }) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">
        {copy.headers}
      </h4>
      {headers.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{copy.noHeaders}</p>
      ) : (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-xs">
          {headers.map((header, index) => (
            <div key={`${header.name}-${String(index)}`} className="contents">
              <dt className="break-all text-muted-foreground">{header.name}</dt>
              <dd className="break-all">{header.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
