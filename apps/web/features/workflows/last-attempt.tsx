'use client';
import type { WorkflowLastAttempt } from '@agentrail/contracts';
import { HelpCircle } from 'lucide-react';
import { ButtonTooltip } from '@agentrail/ui/components/button-tooltip';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { useChat } from '../ask-agentrail/chat-state';
import { workflowCopy as copy } from './copy';
import { asksWhy } from './list-model';

// The pill tone for each result, wherever a last attempt is shown.
export const lastAttemptTones = {
  done: 'success',
  located: 'neutral',
  stopped: 'warning',
  not_made: 'neutral',
} as const;

/**
 * What Agentrail's last attempt at the workflow's job met, in plain words
 * (decided 2026-11-21: never the product's own sentence). Beside an attempt
 * that found where the job is done or was stopped by the product, "Why?"
 * asks Ask Agentrail about the workflow, as a run's "Explain the result"
 * asks about its run. An attempt that could not start on the surface has
 * nothing to explain there.
 */
export function LastAttempt({
  workflow,
}: {
  workflow: {
    readonly id: string;
    readonly title: string;
    readonly lastAttempt: WorkflowLastAttempt | null;
  };
}) {
  const last = workflow.lastAttempt;
  if (last === null)
    return (
      <span className="text-sm text-muted-foreground">
        {copy.lastAttempts.none}
      </span>
    );
  return (
    <span className="relative z-10 inline-flex flex-wrap items-center gap-1.5">
      <StatusPill tone={lastAttemptTones[last.result]}>
        {copy.lastAttempts[last.result]}
      </StatusPill>
      {asksWhy(last.result) ? (
        <AskWhy
          workflow={workflow}
          question={copy.whyQuestion(workflow.title)}
          tooltip={copy.whyTooltip}
        />
      ) : null}
    </span>
  );
}

/** Asks Ask Agentrail about this workflow, naming it in the question and the record. */
function AskWhy({
  workflow,
  question,
  tooltip,
}: {
  workflow: { readonly id: string; readonly title: string };
  question: string;
  tooltip: string;
}) {
  const chat = useChat();
  return (
    <ButtonTooltip
      tooltip={chat.unavailableReason ?? tooltip}
      variant="outline"
      size="compact"
      aria-label={tooltip}
      disabled={!chat.canAsk || chat.writing || chat.asking.isPending}
      onClick={(event) => {
        // Inside a row that opens the workflow: only ask.
        event.stopPropagation();
        chat.ask(question, {
          record: { kind: 'workflow', id: workflow.id, name: workflow.title },
        });
      }}
    >
      <HelpCircle aria-hidden="true" />
      {copy.why}
    </ButtonTooltip>
  );
}
