'use client';

import type { ComponentProps } from 'react';
import { Button } from './button';
import { Tooltip, TooltipTrigger, TooltipContent } from './tooltip';

// A disabled native button cannot receive hover/focus events. Its wrapper can.
export function ButtonTooltip({
  tooltip,
  children,
  ...props
}: ComponentProps<typeof Button> & { tooltip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {props.disabled ? (
          <span
            role="button"
            aria-disabled="true"
            aria-label={
              typeof children === 'string' ? children : props['aria-label']
            }
            tabIndex={0}
            className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <Button {...props} aria-hidden="true">
              {children}
            </Button>
          </span>
        ) : (
          <Button {...props}>{children}</Button>
        )}
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
