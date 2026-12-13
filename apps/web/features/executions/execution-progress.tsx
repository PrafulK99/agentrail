import type {
  SimulationRunHeader,
  SimulationStage,
} from '@agentrail/contracts';
import { StepItem, StepList } from '@agentrail/ui/components/step-list';
import { executionDetailCopy as copy } from './copy';

const STEPS = ['queued', 'preparing', 'running', 'finishing'] as const;
type Step = (typeof STEPS)[number];

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

// Queued from the moment it was launched; each later stage once the runner
// entered it. The last one entered is under way.
export function ExecutionProgress({ header }: { header: SimulationRunHeader }) {
  const entered = new Map<Step, string>([['queued', header.createdAt]]);
  for (const { stage, enteredAt } of header.execution.stages)
    entered.set(stage satisfies SimulationStage, enteredAt);
  const current = STEPS.findLastIndex((step) => entered.has(step));
  return (
    <section aria-labelledby="run-progress" className="flex flex-col gap-3">
      <h2 id="run-progress" className="text-[13px] font-semibold">
        {copy.progress}
      </h2>
      <StepList className="font-mono text-[13px]">
        {STEPS.map((step, index) => {
          const state =
            index < current
              ? 'done'
              : index === current
                ? 'current'
                : 'pending';
          const at = entered.get(step);
          return (
            <StepItem
              key={step}
              state={state}
              stateLabel={copy.stepStates[state]}
            >
              <span className="flex gap-3">
                {copy.progressSteps[step]}
                {at ? (
                  <time dateTime={at} className="text-muted-foreground">
                    {time.format(new Date(at))}
                  </time>
                ) : null}
              </span>
            </StepItem>
          );
        })}
      </StepList>
    </section>
  );
}
