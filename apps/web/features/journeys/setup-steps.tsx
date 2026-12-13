import { Badge } from '@agentrail/ui/components/badge';
import { journeySetupCopy as copy } from './setup-copy';

export function SetupSteps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol aria-label={copy.stepsLabel} className="flex flex-wrap gap-x-5 gap-y-2">
      {copy.steps.map((label, index) => (
        <li
          key={label}
          aria-current={current === index + 1 ? 'step' : undefined}
          className="flex items-center gap-2 text-xs text-muted-foreground"
        >
          <Badge variant={current === index + 1 ? 'accent' : 'neutral'}>
            {index + 1}
          </Badge>
          {label}
        </li>
      ))}
    </ol>
  );
}
