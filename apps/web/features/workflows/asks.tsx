'use client';
import { useState } from 'react';
import type { Scenario, WorkflowDetail } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { Button } from '@agentrail/ui/components/button';
import { MoreHorizontal, Play } from 'lucide-react';
import { Input } from '@agentrail/ui/components/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import {
  useAllScenarios,
  useScenarioOptions,
} from '../../api/scenarios/queries';
import {
  useDeleteScenario,
  usePauseScenarios,
} from '../../api/scenarios/mutations';
import { toast } from '@agentrail/ui/components/sonner';
import { cn } from '@agentrail/ui/lib/utils';
import { PairNames } from '../../components/named-logo';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { agentLabel } from '../executions/format';
import { ScenarioForm } from '../scenarios/scenario-form';
import { useAllTags } from '../../api/tags/queries';
import { scenarioCopy } from '../scenarios/copy';
import { pauseFailure } from './bulk-actions';
import { workflowCopy as copy } from './copy';
import { TagNames } from './scenario-labels';

export function WorkflowAsks({
  workflow,
  onRun,
}: {
  workflow: WorkflowDetail;
  onRun: (scenario: Scenario) => void;
}) {
  const { role } = useOrganization();
  const scenarios = useAllScenarios();
  // Held-out scenarios are not shown.
  const shown = workflow.scenarios.filter((ask) => !ask.heldOut);
  const options = useScenarioOptions();
  // Read here so a failed read is shown once, with a retry; cards share it.
  const tags = useAllTags();
  const [editing, setEditing] = useState<{ id: string | undefined }>();
  const keptEditing = useKept(editing);
  const [draft, setDraft] = useState('');
  const [removing, setRemoving] = useState<string>();
  const remove = useDeleteScenario();
  const pause = usePauseScenarios();
  return (
    <div className="flex flex-col gap-2.5">
      {tags.isError ? (
        <RequestError error={tags.error} retry={() => void tags.refetch()} />
      ) : null}
      {scenarios.isError ? (
        <RequestError
          error={scenarios.error}
          retry={() => void scenarios.refetch()}
        />
      ) : null}
      {options.isError ? (
        <RequestError
          error={options.error}
          retry={() => void options.refetch()}
        />
      ) : null}
      {shown.length === 0 ? (
        <EmptyState title={copy.noAsks} />
      ) : (
        shown.map((ask) => {
          const scenario = scenarios.data?.find((item) => item.id === ask.id);
          // A paused workflow's scenarios don't run on schedule either.
          const paused = ask.paused || workflow.paused;
          return (
            <article
              key={ask.id}
              className="flex flex-col gap-2.5 rounded-md border bg-[var(--color-bg-surface)] p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="text-xs text-muted-foreground">
                  {paused ? (
                    <Badge variant="neutral" className="mr-2">
                      {copy.paused}
                    </Badge>
                  ) : null}
                  {ask.kind === 'not_named'
                    ? copy.brandNotMentioned
                    : copy.brandMentioned}
                  {ask.kind === 'head_to_head'
                    ? ` · ${copy.kinds.head_to_head}`
                    : null}
                  {scenario ? (
                    <TagNames ids={scenario.tagIds} presentation="metadata" />
                  ) : null}
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={copy.actionsFor(ask.ask)}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" width="actions">
                    <DropdownMenuItem
                      disabled={pause.isPending}
                      onSelect={() =>
                        pause.mutate(
                          { scenarioIds: [ask.id], paused: !ask.paused },
                          {
                            onSuccess: (result) =>
                              toast.success(
                                copy.pausedScenarios(
                                  result.paused,
                                  result.updatedScenarioIds.length,
                                ),
                              ),
                            onError: (error) =>
                              toast.error(pauseFailure(error)),
                          },
                        )
                      }
                    >
                      {ask.paused ? copy.resume : copy.pause}
                    </DropdownMenuItem>
                    {/* Editing and deleting a workflow's scenario stay an
                        Admin's, as the API keeps them; a Member pauses and
                        resumes. */}
                    {role === 'admin' ? (
                      <>
                        <DropdownMenuItem
                          onSelect={() => setEditing({ id: ask.id })}
                        >
                          {copy.editAsk}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => setRemoving(ask.id)}
                        >
                          {copy.deleteAsk}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <p
                className={cn(
                  'text-sm leading-6 whitespace-pre-wrap',
                  paused && 'opacity-60',
                )}
              >
                {ask.ask}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{copy.runsOn}</span>
                {scenario && options.data ? (
                  scenario.agentModelIds.length === 0 ? (
                    <span>{copy.noModelsSelected}</span>
                  ) : (
                    scenario.agentModelIds.map((id) => {
                      const pair = options.data.agentModels.find(
                        (item) => item.id === id,
                      );
                      return (
                        <Badge key={id} variant="outline">
                          {pair ? (
                            <PairNames
                              pair={{
                                ...pair,
                                agentDisplayName: agentLabel(pair.agent),
                              }}
                            />
                          ) : (
                            `${scenarioCopy.unavailablePair} · ${id}`
                          )}
                        </Badge>
                      );
                    })
                  )
                ) : scenarios.isPending || options.isPending ? (
                  <span role="status">
                    <span className="sr-only">{scenarioCopy.loading}</span>
                    <Skeleton className="h-5 w-40" />
                  </span>
                ) : (
                  <span>{copy.unavailable}</span>
                )}
                <Button
                  variant="outline"
                  size="compact"
                  className="ml-auto"
                  disabled={!scenario || scenario.agentModelIds.length === 0}
                  onClick={() => scenario && onRun(scenario)}
                >
                  <Play aria-hidden="true" />
                  {copy.runNow}
                </Button>
              </div>
            </article>
          );
        })
      )}
      {role === 'admin' ? (
        <>
          <form
            className="flex items-center gap-2 rounded-md border border-dashed p-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              setEditing({ id: undefined });
            }}
          >
            <Input
              controlSize="compact"
              aria-label={copy.addScenarioRow}
              placeholder={copy.addScenarioRow}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              className="border-transparent bg-transparent shadow-none"
            />
            <Button type="submit" variant="outline" size="compact">
              {copy.addAsk}
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">{copy.mentionProduct}</p>
        </>
      ) : null}
      <HoldOpen open={editing !== undefined}>
        {keptEditing ? (
          <ScenarioForm
            key={keptEditing.id ?? 'create'}
            open={editing !== undefined}
            scenarioId={keptEditing.id}
            target={{
              productKey: workflow.productKey,
              workflowId: workflow.id,
              initialAsk: draft.trim(),
            }}
            onClose={() => setEditing(undefined)}
            onCreated={() => setDraft('')}
          />
        ) : null}
      </HoldOpen>
      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined);
        }}
        title={scenarioCopy.removeTitle}
        description={scenarioCopy.removeDescription}
        confirmLabel={scenarioCopy.remove}
        pendingLabel={scenarioCopy.removing}
        cancelLabel={copy.cancel}
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (removing)
            remove.mutate(removing, {
              onSuccess: () => setRemoving(undefined),
            });
        }}
      />
    </div>
  );
}
