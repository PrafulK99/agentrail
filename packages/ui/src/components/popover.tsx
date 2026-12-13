'use client';

import * as React from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';

function Popover(props: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger(
  props: React.ComponentProps<typeof PopoverPrimitive.Trigger>,
) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

const popoverWidths = {
  300: 'w-[300px]',
  320: 'w-80',
  440: 'w-[440px]',
} as const;

// A floating card: 320 wide by default, 300 for a page intro or tour step and
// 440 for a Filters popover. The inverse tone is the navy card with on-accent
// text; `arrow` points it at its trigger.
function PopoverContent({
  className,
  align = 'end',
  sideOffset = 8,
  collisionPadding = 8,
  tone = 'default',
  width = 320,
  arrow = false,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  tone?: 'default' | 'inverse';
  width?: keyof typeof popoverWidths;
  arrow?: boolean;
}) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        data-tone={tone}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'z-50 origin-(--radix-popover-content-transform-origin) rounded-md border border-[var(--color-border-menu)] bg-popover p-3.5 text-popover-foreground shadow-[var(--shadow-popover)] outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=bottom]:slide-out-to-top-2 data-[side=left]:slide-in-from-right-2 data-[side=left]:slide-out-to-right-2 data-[side=right]:slide-in-from-left-2 data-[side=right]:slide-out-to-left-2 data-[side=top]:slide-in-from-bottom-2 data-[side=top]:slide-out-to-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-open:duration-[var(--motion-menu-in)] data-open:ease-out data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-closed:duration-[var(--motion-menu-out)] data-closed:ease-in data-closed:[--tw-animation-fill-mode:forwards] motion-reduce:animate-none!',
          popoverWidths[width],
          'max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width)',
          arrow ? 'p-0' : 'overflow-y-auto',
          tone === 'inverse' &&
            'border-[var(--color-bg-accent)] bg-[var(--color-bg-accent)] text-[var(--color-text-on-accent)]',
          className,
        )}
        {...props}
      >
        {arrow ? (
          <div className="max-h-[calc(var(--radix-popover-content-available-height)-2px)] overflow-y-auto rounded-[inherit] p-3.5">
            {children}
          </div>
        ) : (
          children
        )}
        {arrow ? (
          <PopoverPrimitive.Arrow
            data-slot="popover-arrow"
            width={12}
            height={6}
            className={cn(
              tone === 'inverse'
                ? 'fill-[var(--color-bg-accent)]'
                : 'fill-popover drop-shadow-[0_1px_0_var(--color-border-menu)]',
            )}
          />
        ) : null}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

function PopoverAnchor(
  props: React.ComponentProps<typeof PopoverPrimitive.Anchor>,
) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

export { Popover, PopoverAnchor, PopoverContent, PopoverTrigger };
