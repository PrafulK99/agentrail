import { CircleAlert, CircleCheck } from 'lucide-react';

import { cn } from '../lib/utils';
import { Kbd } from './kbd';

type StagePillProps = { className?: string | undefined } & (
  | {
      /** What the agent did, its command or click target and the key. */
      variant: 'caption';
      title: string;
      detail?: string;
      keyHint?: string;
    }
  | {
      /** The agent is idle, and for how long, such as "2s". */
      variant: 'idle';
      title: string;
      value: string;
    }
  | {
      /** How the run ended. */
      variant: 'outcome';
      title: string;
      tone: 'success' | 'error';
    }
);

/**
 * The pill over a replayed terminal or browser stage: a caption of the
 * current step, the idle time, or the outcome. It holds on a light and a dark
 * stage alike: 88% inverse fill with a hairline border.
 */
function StagePill(props: StagePillProps) {
  const surface =
    'inline-flex items-center rounded-md border border-[color-mix(in_srgb,var(--color-text-inverse)_14%,transparent)] bg-[color-mix(in_srgb,var(--color-bg-inverse)_88%,transparent)] font-sans whitespace-nowrap text-[var(--color-text-inverse)]';
  if (props.variant === 'idle') {
    return (
      <span
        data-slot="stage-pill"
        data-variant="idle"
        className={cn(
          surface,
          'h-[26px] gap-1 px-2.5 text-xs',
          props.className,
        )}
      >
        {props.title}
        <span className="font-numeric font-semibold">{props.value}</span>
      </span>
    );
  }
  if (props.variant === 'outcome') {
    const Icon = props.tone === 'success' ? CircleCheck : CircleAlert;
    return (
      <span
        data-slot="stage-pill"
        data-variant="outcome"
        data-tone={props.tone}
        className={cn(
          surface,
          'h-7 gap-1.5 px-2.5 text-[12.5px] font-medium',
          props.className,
        )}
      >
        <Icon
          aria-hidden="true"
          className={cn(
            'size-3.5',
            props.tone === 'success'
              ? 'text-[var(--dot-success)]'
              : 'text-[var(--color-text-danger)]',
          )}
        />
        {props.title}
      </span>
    );
  }
  return (
    <span
      data-slot="stage-pill"
      data-variant="caption"
      className={cn(surface, 'gap-2.5 py-2 pr-2 pl-3', props.className)}
    >
      <span className="text-sm leading-[17px] font-medium">{props.title}</span>
      {props.detail ? (
        <span className="font-mono text-[12.5px] opacity-85">
          {props.detail}
        </span>
      ) : null}
      {props.keyHint ? (
        <Kbd tone="inverse" className="font-sans text-[11.5px]">
          {props.keyHint}
        </Kbd>
      ) : null}
    </span>
  );
}

export { StagePill };
