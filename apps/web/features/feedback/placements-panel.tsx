'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  feedbackPlacementCreateRequestSchema,
  type FeedbackPlacement,
  type FeedbackPlacementCreateRequest,
} from '@agentrail/contracts';
import { Plus } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import { toast } from '@agentrail/ui/components/sonner';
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
  useCreateFeedbackPlacementMutation,
  useRemoveFeedbackPlacementMutation,
} from '../../api/feedback/mutations';
import { ApiError } from '../../api/errors';
import { aboutLabel } from '../../copy/tooltips';
import { useFeedbackPlacements } from '../../api/feedback/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { feedbackCopy as copy } from './copy';
import { date } from './format';
import { PLACEMENTS } from './kits';

// The placements a project's Admins named, and what each brought.
export function PlacementsPanel({
  projectId,
  admin,
}: {
  projectId: string;
  admin: boolean;
}) {
  const placements = useFeedbackPlacements(projectId);
  const [removing, setRemoving] = useState<FeedbackPlacement>();
  const keptRemoving = useKept(removing);
  const items = placements.data?.items ?? [];
  const named = new Set(items.map((placement) => placement.label));
  const suggestions = Object.values(PLACEMENTS).filter(
    (label) => !named.has(label),
  );
  const columns = admin ? 5 : 4;
  return (
    <div className="flex flex-col gap-4">
      {placements.isError ? (
        <RequestError
          error={placements.error}
          message={readFailure(placements.error, copy.placementsUnavailable)}
          retry={() => void placements.refetch()}
        />
      ) : null}
      {admin ? (
        <NamePlacement projectId={projectId} suggestions={suggestions} />
      ) : null}
      <Table className="table-fixed text-[13px]">
        <TableHeader>
          <TableRow>
            <TableHead>{copy.placementLabel}</TableHead>
            <TableHead className="w-28 text-right">
              {copy.placementViews}
            </TableHead>
            <TableHead className="w-36">{copy.placementFirstReport}</TableHead>
            <TableHead className="w-56">{copy.placementStatus}</TableHead>
            {admin ? (
              <TableHead className="w-24">
                <span className="sr-only">{copy.remove}</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((placement) => (
            <TableRow
              key={placement.id}
              className="hover:bg-[var(--color-bg-highlight)]"
            >
              <TableCell className="py-4 font-mono">
                {placement.label}
              </TableCell>
              <TableCell className="py-4 text-right tabular-nums">
                {placement.pageViews.toLocaleString()}
              </TableCell>
              <TableCell className="py-4 whitespace-nowrap text-muted-foreground">
                {placement.firstReportAt
                  ? date.format(new Date(placement.firstReportAt))
                  : copy.noneYet}
              </TableCell>
              <TableCell className="py-4 whitespace-normal">
                <PlacementStatus placement={placement} />
              </TableCell>
              {admin ? (
                <TableCell className="py-4">
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={copy.removeLabel(placement.label)}
                    onClick={() => setRemoving(placement)}
                  >
                    {copy.remove}
                  </Button>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
          {placements.isPending ? (
            <TableState
              columns={columns}
              state="loading"
              title={copy.placementsLoading}
            />
          ) : null}
          {placements.isSuccess && items.length === 0 ? (
            <TableState
              columns={columns}
              state="empty"
              title={admin ? copy.noPlacementsAdmin : copy.noPlacements}
              illustration={<RaccoonIllustration />}
            />
          ) : null}
        </TableBody>
      </Table>
      <HoldOpen open={removing !== undefined}>
        {keptRemoving ? (
          <RemovePlacementDialog
            open={removing !== undefined}
            projectId={projectId}
            placement={keptRemoving}
            onClose={() => setRemoving(undefined)}
          />
        ) : null}
      </HoldOpen>
    </div>
  );
}

function PlacementStatus({ placement }: { placement: FeedbackPlacement }) {
  if (placement.quiet) {
    return (
      <span className="flex items-center gap-1">
        <Badge variant="warning">{copy.placementQuiet}</Badge>
        <InfoTip label={aboutLabel(copy.placementQuiet)}>
          {copy.placementQuietHint}
        </InfoTip>
      </span>
    );
  }
  if (placement.firstReportAt) {
    return <Badge variant="success">{copy.placementReporting}</Badge>;
  }
  return placement.pageViews > 0 ? (
    <Badge variant="neutral">{copy.placementViewed}</Badge>
  ) : (
    <span className="text-xs text-muted-foreground">
      {copy.placementWaiting}
    </span>
  );
}

function NamePlacement({
  projectId,
  suggestions,
}: {
  projectId: string;
  suggestions: readonly string[];
}) {
  const create = useCreateFeedbackPlacementMutation(projectId);
  const form = useForm<FeedbackPlacementCreateRequest>({
    resolver: zodResolver(feedbackPlacementCreateRequestSchema),
    defaultValues: { label: '' },
  });
  const { errors } = form.formState;
  // The refusal shown on the field, so it is not shown twice; any other
  // refusal, a later one included, is shown below the form.
  const [onField, setOnField] = useState<unknown>();

  // A label the project already has is the field's error, in the API's words;
  // a label named in one click leaves whatever was typed alone.
  function name(label: string, typed: boolean) {
    create.mutate(label, {
      onSuccess: (placement) => {
        toast.success(copy.placementAdded(placement.label));
        if (typed) form.reset({ label: '' });
      },
      onError: (error) => {
        if (
          typed &&
          error instanceof ApiError &&
          error.code === 'FEEDBACK_PLACEMENT_EXISTS'
        ) {
          form.setError('label', { message: error.message });
          setOnField(error);
        }
      },
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <form
        noValidate
        className="flex items-start gap-2"
        onSubmit={(event) =>
          void form.handleSubmit(({ label }) => name(label, true))(event)
        }
      >
        <div className="flex flex-col gap-1">
          <Input
            aria-label={copy.placementLabel}
            controlSize="compact"
            className="w-80 font-mono"
            autoComplete="off"
            spellCheck={false}
            placeholder={copy.placementPlaceholder}
            disabled={create.isPending}
            aria-invalid={Boolean(errors.label)}
            aria-describedby={errors.label ? 'placement-error' : undefined}
            {...form.register('label')}
          />
          {errors.label ? (
            <p id="placement-error" className="text-xs text-destructive">
              {errors.label.message}
            </p>
          ) : null}
        </div>
        <Button size="sm" variant="secondary" disabled={create.isPending}>
          <Plus aria-hidden="true" />
          {copy.addPlacement}
        </Button>
      </form>
      {suggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {copy.kitPlacements}
          </span>
          {suggestions.map((suggestion) => (
            <Button
              key={suggestion}
              type="button"
              variant="ghost"
              aria-label={`+ ${suggestion}`}
              className="h-7 gap-1 rounded border border-dashed border-[var(--color-border-control)] px-2.5 font-mono text-xs font-medium text-[var(--color-text-primary)]"
              disabled={create.isPending}
              onClick={() => name(suggestion, false)}
            >
              <Plus aria-hidden="true" className="size-3" />
              {suggestion}
            </Button>
          ))}
        </div>
      ) : null}
      {create.error && create.error !== onField ? (
        <RequestError
          error={create.error}
          message={writeErrorMessage(create.error)}
        />
      ) : null}
    </div>
  );
}

function RemovePlacementDialog({
  open = true,
  projectId,
  placement,
  onClose,
}: {
  open?: boolean;
  projectId: string;
  placement: FeedbackPlacement;
  onClose: () => void;
}) {
  const remove = useRemoveFeedbackPlacementMutation(projectId);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={copy.removeTitle(placement.label)}
      description={copy.removeDescription}
      confirmLabel={copy.confirmRemove}
      pendingLabel={copy.removing}
      cancelLabel={copy.cancel}
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() =>
        remove.mutate(placement.id, {
          onSuccess: () => {
            toast.success(copy.placementRemoved);
            onClose();
          },
        })
      }
    />
  );
}
