'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  canonicalUuidSchema,
  type AgentReadinessComparison,
} from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { MetaItem, MetaList } from '@agentrail/ui/components/meta-list';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableState,
} from '@agentrail/ui/components/table';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { ApiError } from '../../api/errors';
import { useReadinessComparison } from '../../api/agent-readiness/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { PageHeader } from '../../components/layout/page-header';
import { aboutLabel } from '../../copy/tooltips';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import {
  comparisonCopy as copy,
  readinessTerms as terms,
  scanCopy,
} from './copy';
import { checkBadge, outcomeBadge, pointsText, scoreText } from './format';
import { ReadinessError } from './readiness-error';

// `from` and `to` come from the URL; one that is not a scan id is answered
// by the page as missing, never sent.
export function ComparisonScreen({
  from,
  to,
}: {
  from: string | undefined;
  to: string | undefined;
}) {
  const { organization, workspace } = useOrganization();
  const ids =
    canonicalUuidSchema.safeParse(from).success &&
    canonicalUuidSchema.safeParse(to).success;
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4"
    >
      {ids && from && to ? (
        <StoredComparison from={from} to={to} />
      ) : (
        <Missing error={undefined} />
      )}
    </div>
  );
}

function Missing({ error }: { error: unknown }) {
  return (
    <ReadinessError
      title={copy.missingTitle}
      description={copy.missing}
      error={error}
    />
  );
}

function StoredComparison({ from, to }: { from: string; to: string }) {
  const comparison = useReadinessComparison(from, to);
  if (comparison.isPending)
    return <PageLoading label={copy.loading} presentation="table" />;
  if (hasBlockingQueryError(comparison) || !comparison.data) {
    // 400: not a scan id; 404: no such scan here; 409: one did not finish.
    const missing =
      comparison.error instanceof ApiError &&
      [400, 404, 409].includes(comparison.error.status);
    if (missing) return <Missing error={comparison.error} />;
    return (
      <ReadinessError
        title={copy.unavailable}
        description={copy.unavailableDescription}
        error={comparison.error}
        retry={() => void comparison.refetch()}
      />
    );
  }
  return <ComparisonPage comparison={comparison.data} />;
}

function ComparisonPage({
  comparison,
}: {
  comparison: AgentReadinessComparison;
}) {
  return (
    <>
      <PageHeader
        title={copy.title}
        actions={
          <>
            <Button asChild size="sm" variant="ghost">
              <Link href={routes.agentReadiness}>{copy.backToList}</Link>
            </Button>
            <Button asChild size="sm" variant="secondary">
              <Link href={routes.agentReadinessScan(comparison.from)}>
                {copy.openEarlier}
              </Link>
            </Button>
            <Button asChild size="sm" variant="secondary">
              <Link href={routes.agentReadinessScan(comparison.to)}>
                {copy.openLater}
              </Link>
            </Button>
          </>
        }
      />
      {comparison.targetsDiffer ? (
        <Alert>
          <AlertDescription>{copy.targetsDiffer}</AlertDescription>
        </Alert>
      ) : null}
      <MetaList>
        <MetaItem label={copy.earlierScore}>
          <span className="text-3xl font-semibold tabular-nums">
            {scoreText(comparison.fromScore)}
          </span>
        </MetaItem>
        <MetaItem label={copy.laterScore}>
          <span className="text-3xl font-semibold tabular-nums">
            {scoreText(comparison.toScore)}
          </span>
        </MetaItem>
      </MetaList>
      {comparison.methodsDiffer ? (
        <Alert>
          <AlertDescription>{copy.methodsDiffer}</AlertDescription>
        </Alert>
      ) : (
        <CheckChanges changes={comparison.checkChanges} />
      )}
      <h2 className="text-sm font-semibold">{copy.findings}</h2>
      <Tabs defaultValue="appeared">
        <div className="flex items-center gap-1">
          <TabsList className="max-w-full overflow-x-auto">
            <TabsTrigger value="appeared">
              {copy.appeared} ({comparison.appeared.length})
            </TabsTrigger>
            <TabsTrigger value="disappeared">
              {copy.disappeared} ({comparison.disappeared.length})
            </TabsTrigger>
            <TabsTrigger value="changed">
              {copy.changed} ({comparison.changed.length})
            </TabsTrigger>
            <TabsTrigger value="notCompared">
              {copy.notCompared} ({comparison.notCompared.length})
            </TabsTrigger>
          </TabsList>
          <InfoTip label={aboutLabel(copy.notCompared)}>
            {copy.notComparedHint}
          </InfoTip>
        </div>
        {(['appeared', 'disappeared'] as const).map((part) => (
          <TabsContent key={part} value={part}>
            <Rows
              columns={[
                COLUMNS.check,
                COLUMNS.url,
                COLUMNS.result,
                COLUMNS.reason,
              ]}
              empty={comparison[part].length === 0}
            >
              {comparison[part].map((row) => (
                <TableRow key={`${row.checkId}-${row.resourceId}`}>
                  <TableCell className="font-medium">
                    {row.checkName ?? row.checkId}
                  </TableCell>
                  <Url url={row.resourceUrl} />
                  <TableCell>
                    <Badge variant={outcomeBadge[row.outcome]}>
                      {terms.outcomes[row.outcome]}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <code className="text-xs">{row.reasonCode}</code>
                  </TableCell>
                </TableRow>
              ))}
            </Rows>
          </TabsContent>
        ))}
        <TabsContent value="changed">
          <Rows
            columns={[
              COLUMNS.check,
              COLUMNS.url,
              COLUMNS.result,
              COLUMNS.reason,
            ]}
            empty={comparison.changed.length === 0}
          >
            {comparison.changed.map((row) => (
              <TableRow key={`${row.checkId}-${row.resourceId}`}>
                <TableCell className="font-medium">
                  {row.checkName ?? row.checkId}
                </TableCell>
                <Url url={row.resourceUrl} />
                <TableCell>
                  {copy.change(
                    terms.outcomes[row.from],
                    terms.outcomes[row.to],
                  )}
                </TableCell>
                <TableCell>
                  <code className="text-xs">{row.reasonCode}</code>
                </TableCell>
              </TableRow>
            ))}
          </Rows>
        </TabsContent>
        <TabsContent value="notCompared">
          <Rows
            columns={[COLUMNS.check, COLUMNS.url, COLUMNS.versions]}
            empty={comparison.notCompared.length === 0}
          >
            {comparison.notCompared.map((row) => (
              <TableRow key={`${row.checkId}-${row.resourceId}`}>
                <TableCell className="font-medium">
                  {row.checkName ?? row.checkId}
                </TableCell>
                <Url url={row.resourceUrl} />
                <TableCell>
                  {copy.change(row.fromVersion, row.toVersion)}
                </TableCell>
              </TableRow>
            ))}
          </Rows>
        </TabsContent>
      </Tabs>
    </>
  );
}

// A check's result and points in each scan, for checks scored by the same
// method whose result or points changed.
function CheckChanges({
  changes,
}: {
  changes: AgentReadinessComparison['checkChanges'];
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-sm font-semibold">{copy.checkChanges}</h2>
      <Rows
        columns={[COLUMNS.changedCheck, COLUMNS.checkResult, COLUMNS.points]}
        empty={changes.length === 0}
        emptyTitle={copy.noCheckChanges}
      >
        {changes.map((change) => (
          <TableRow key={change.checkId}>
            <TableCell className="font-medium">
              {change.checkName ?? change.checkId}
            </TableCell>
            <TableCell>
              <span className="flex items-center gap-2">
                <Badge variant={checkBadge[change.from.status]}>
                  {terms.checkStatuses[change.from.status]}
                </Badge>
                <span aria-hidden="true">→</span>
                <span className="sr-only">{copy.changedTo}</span>
                <Badge variant={checkBadge[change.to.status]}>
                  {terms.checkStatuses[change.to.status]}
                </Badge>
              </span>
            </TableCell>
            <TableCell className="tabular-nums">
              {copy.change(
                pointsText(change.from.earned),
                pointsText(change.to.earned),
              )}
            </TableCell>
          </TableRow>
        ))}
      </Rows>
    </section>
  );
}

function Url({ url }: { url: string | null }) {
  return (
    <TableCell className="max-w-0 truncate" title={url ?? undefined}>
      {url ?? scanCopy.noUrl}
    </TableCell>
  );
}

// The URL takes the width the fixed columns leave, as in a scan's findings.
const COLUMNS = {
  check: { label: copy.check, className: 'w-48' },
  url: { label: copy.url, className: undefined },
  result: { label: copy.result, className: 'w-56' },
  reason: { label: copy.reason, className: 'w-56' },
  versions: { label: copy.versions, className: 'w-56' },
  changedCheck: { label: copy.check, className: undefined },
  checkResult: { label: copy.result, className: 'w-72' },
  points: { label: copy.points, className: 'w-40' },
};

function Rows({
  columns,
  empty,
  emptyTitle = copy.none,
  children,
}: {
  columns: readonly { label: string; className: string | undefined }[];
  empty: boolean;
  emptyTitle?: string;
  children: ReactNode;
}) {
  return (
    <Table presentation="people" className="min-w-[820px]">
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead key={column.label} className={column.className}>
              {column.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {children}
        {empty ? (
          <TableState
            columns={columns.length}
            state="empty"
            title={emptyTitle}
            illustration={<RaccoonIllustration />}
          />
        ) : null}
      </TableBody>
    </Table>
  );
}
