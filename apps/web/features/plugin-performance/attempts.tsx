'use client';
import Link from 'next/link';
import type {
  WorkflowAttempt,
  PerformanceFreshness,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { routes } from '../../lib/routes';
import { performanceCopy as copy, performanceDate } from './copy';
export function Freshness({ value }: { value: PerformanceFreshness }) {
  return (
    <div className="flex flex-col gap-2 text-sm text-muted-foreground">
      {value.stale ? (
        <Alert>
          <AlertDescription>
            {value.runState === 'limited'
              ? copy.limited
              : value.overdueAttempts > 0
                ? copy.overdue
                : copy.stale}
          </AlertDescription>
        </Alert>
      ) : null}
      <p>
        {copy.freshness(value.pendingEvents, value.overdueAttempts)}
        {value.projectedAt
          ? ` · ${copy.projected}: ${performanceDate.format(new Date(value.projectedAt))}`
          : ''}
      </p>
    </div>
  );
}
export function AttemptTable({ items }: { items: readonly WorkflowAttempt[] }) {
  if (items.length === 0)
    return (
      <EmptyState
        className="min-h-[280px] py-10"
        illustration={<RaccoonIllustration />}
        title={copy.noAttempts}
      />
    );
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{copy.workflow}</TableHead>
          <TableHead>{copy.started}</TableHead>
          <TableHead>{copy.outcome}</TableHead>
          <TableHead>{copy.elapsed}</TableHead>
          <TableHead>
            <span className="sr-only">{copy.inspect}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((attempt) => (
          <TableRow key={attempt.id}>
            <TableCell>
              <Link
                className="underline"
                href={routes.workflow(attempt.workflowId)}
              >
                {attempt.workflowTitle}
              </Link>
              <div className="text-xs text-muted-foreground">
                {copy.ruleVersion(attempt.trackingVersion)} ·{' '}
                {copy.environments[attempt.environment]}
              </div>
            </TableCell>
            <TableCell>
              {performanceDate.format(new Date(attempt.startedAt))}
            </TableCell>
            <TableCell>
              {copy.status[attempt.state]}
              {attempt.diagnostic ? (
                <div className="text-xs text-muted-foreground">
                  {copy.diagnostics[attempt.diagnostic]}
                </div>
              ) : null}
            </TableCell>
            <TableCell>
              {attempt.durationMs === null
                ? copy.noRate
                : `${(attempt.durationMs / 1000).toLocaleString()} s`}
            </TableCell>
            <TableCell>
              <Button asChild size="sm" variant="outline">
                <Link href={routes.workflowAttempt(attempt.id)}>
                  {copy.inspect}
                </Link>
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
