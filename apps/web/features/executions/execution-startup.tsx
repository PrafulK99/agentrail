import { StepItem, StepList } from '@agentrail/ui/components/step-list';
import { executionCopy, executionDetailCopy as copy } from './copy';
import type { Attempt } from './execution-summary';
import { durationOf } from './format';

// The steps that bring an agent session up.
const STEPS = ['queued', 'preparing', 'running'] as const;

// An attempt that never got its agent running: how far it got. It stopped at
// the last stage it entered, and never later than starting the agent: the
// runner may already have reported running and finishing when the image found
// it could not start.
export function ExecutionStartup({ attempt }: { attempt: Attempt }) {
  const stopped = Math.min(attempt.stages.length, STEPS.length - 1);
  return (
    <div className="flex flex-col gap-4 border bg-muted p-4 font-mono text-[13px]">
      <p className="flex justify-between gap-3 border-b pb-3">
        <span className="text-destructive">
          <span aria-hidden="true" className="text-muted-foreground">
            ❯{' '}
          </span>
          {executionCopy.statuses.couldnt_start}
        </span>
        {attempt.endedAt ? (
          <span className="text-muted-foreground">
            {durationOf(attempt.startedAt, attempt.endedAt)}
          </span>
        ) : null}
      </p>
      <StepList>
        {STEPS.map((step, index) => {
          const state =
            index < stopped ? 'done' : index === stopped ? 'failed' : 'pending';
          return (
            <StepItem
              key={step}
              state={state}
              stateLabel={copy.stepStates[state]}
            >
              {copy.steps[step]}
            </StepItem>
          );
        })}
      </StepList>
    </div>
  );
}
