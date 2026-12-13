'use client';
import { useState } from 'react';
import Link from 'next/link';
import type { WorkflowSummary } from '@agentrail/contracts';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { HoldOpen } from '@agentrail/ui/components/held-open';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useBulkWorkflowAction,
  usePauseWorkflows,
  type BulkWorkflowAction,
} from '../../api/workflows/mutations';
import { useWorkflow } from '../../api/workflows/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { isUnconfirmedWrite } from '../../api/errors';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { RequestError } from '../../components/feedback/request-error';
import { routes } from '../../lib/routes';
import { pauseFailure } from './bulk-actions';
import { workflowCopy as copy } from './copy';
import { WorkflowDialog } from './workflow-dialog';

/** A pending confirmation: which action, on which workflows. */
export interface ActionRequest {
  readonly kind: BulkWorkflowAction;
  readonly workflows: readonly WorkflowSummary[];
}

/** Every action a row offers, in one menu at the end of the row. */
export function RowActions({
  workflow,
  admin,
  request,
}: {
  workflow: WorkflowSummary;
  admin: boolean;
  request: (action: ActionRequest) => void;
}) {
  const [editing, setEditing] = useState(false);
  const pause = usePauseWorkflows();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copy.actionsFor(workflow.title)}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" width="actions">
          <DropdownMenuItem asChild>
            <Link href={routes.workflowAnalytics(workflow.id)}>
              {copy.openInAnalytics}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={pause.isPending}
            onSelect={() =>
              pause.mutate(
                { workflowIds: [workflow.id], paused: !workflow.paused },
                {
                  onSuccess: (result) =>
                    toast.success(
                      copy.pausedWorkflows(
                        result.paused,
                        result.updatedWorkflowIds.length,
                      ),
                    ),
                  onError: (error) => toast.error(pauseFailure(error)),
                },
              )
            }
          >
            {workflow.paused ? copy.resume : copy.pause}
          </DropdownMenuItem>
          {admin ? (
            <>
              <DropdownMenuItem onSelect={() => setEditing(true)}>
                {copy.edit}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() =>
                  request({ kind: 'archive', workflows: [workflow] })
                }
              >
                {copy.archive}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <HoldOpen open={editing}>
        <EditWorkflow
          open={editing}
          workflowId={workflow.id}
          close={() => setEditing(false)}
        />
      </HoldOpen>
    </>
  );
}

/** Opens the definition editor once the workflow's definition has loaded. */
function EditWorkflow({
  open = true,
  workflowId,
  close,
}: {
  open?: boolean;
  workflowId: string;
  close: () => void;
}) {
  const query = useWorkflow(workflowId);
  if (query.data)
    return (
      <WorkflowDialog
        open={open}
        workflow={query.data}
        onClose={close}
        onSaved={close}
      />
    );
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{copy.edit}</DialogTitle>
        </DialogHeader>
        {query.isError ? (
          <RequestError
            error={query.error}
            message={readFailure(query.error, copy.detailFailed)}
            retry={() => void query.refetch()}
          />
        ) : (
          <LoadingSkeleton presentation="form" label={copy.loadingDefinition} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirms an action, runs it once per workflow, and names any that failed.
 * The page keeps the unconfirmed ones out of every later confirmation.
 */
export function ActionConfirm({
  action,
  leftOut,
  close,
  done,
  narrow,
}: {
  action: ActionRequest | undefined;
  /** Workflows kept out because an earlier action on them is unconfirmed. */
  leftOut: number;
  close: () => void;
  done: () => void;
  /** After a partial result: only the workflows that can be retried stay (possibly none, which keeps the outcomes open); the rest leave the selection, and the unconfirmed ones are named. */
  narrow: (
    failed: ActionRequest,
    settledIds: readonly string[],
    unconfirmedIds: readonly string[],
  ) => void;
}) {
  const bulk = useBulkWorkflowAction();
  const [failures, setFailures] = useState<string[]>([]);
  const count = action?.workflows.length ?? 0;
  // Every failure left is unconfirmed: the outcomes stay listed, and nothing
  // can be sent again from here.
  const unsettled = action !== undefined && count === 0;
  return (
    <ConfirmDialog
      open={action !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          setFailures([]);
          close();
        }
      }}
      title={
        unsettled
          ? copy.bulkUnsettled
          : action
            ? copy.bulkConfirm[action.kind](count)
            : ''
      }
      description={
        unsettled
          ? copy.bulkUnsettledHint
          : action
            ? copy.bulkDescription[action.kind]
            : ''
      }
      confirmDisabled={unsettled}
      confirmLabel={copy.archive}
      pendingLabel={copy.requesting}
      cancelLabel={copy.cancel}
      pending={bulk.isPending}
      error={bulk.error}
      onConfirm={() => {
        if (!action || unsettled) return;
        bulk.mutate(action, {
          onSuccess: (results) => {
            const failed = results.filter(
              (result) => result.outcome?.status === 'rejected',
            );
            if (failed.length === 0) {
              toast.success(copy.bulkDone(results.length, results.length));
              setFailures([]);
              done();
              return;
            }
            setFailures(
              failed.map((result) =>
                copy.bulkFailed(
                  result.workflow.title,
                  result.outcome?.status === 'rejected'
                    ? writeErrorMessage(result.outcome.reason)
                    : '',
                ),
              ),
            );
            // A write whose answer was lost may have happened: it is never
            // offered again, so an unconfirmed archive cannot run twice.
            const retryable = failed.filter(
              (result) =>
                result.outcome?.status === 'rejected' &&
                !isUnconfirmedWrite(result.outcome.reason),
            );
            narrow(
              {
                kind: action.kind,
                workflows: retryable.map((result) => result.workflow),
              },
              results
                .filter((result) => !retryable.includes(result))
                .map((result) => result.workflow.id),
              failed
                .filter((result) => !retryable.includes(result))
                .map((result) => result.workflow.id),
            );
          },
        });
      }}
    >
      {leftOut > 0 && !unsettled ? (
        <p className="text-sm text-muted-foreground">
          {copy.bulkLeftOut(leftOut)}
        </p>
      ) : null}
      {failures.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-[var(--tone-error-ink)]">
          {failures.map((failure) => (
            <li key={failure}>{failure}</li>
          ))}
        </ul>
      ) : null}
    </ConfirmDialog>
  );
}
