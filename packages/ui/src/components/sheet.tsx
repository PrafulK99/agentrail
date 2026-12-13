'use client';

import { createContext, use } from 'react';
import * as React from 'react';
import { Dialog as SheetPrimitive } from 'radix-ui';
import { XIcon } from 'lucide-react';

import { cn } from '../lib/utils';
import { Button } from './button';
import { ClearHold, useHoldExit } from './held-open';

const SheetExit = createContext<(() => void) | undefined>(undefined);

function Sheet({
  onExited,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Root> & {
  onExited?: () => void;
}) {
  const exit = useHoldExit(onExited);
  return (
    <ClearHold>
      <SheetExit value={exit}>
        <SheetPrimitive.Root data-slot="sheet" {...props} />
      </SheetExit>
    </ClearHold>
  );
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        'fixed inset-0 isolate z-50 bg-[var(--color-bg-overlay)] data-open:animate-in data-open:fade-in-0 data-open:duration-[var(--motion-panel-out)] data-open:ease-out data-closed:animate-out data-closed:fade-out-0 data-closed:duration-[var(--motion-panel-out)] data-closed:ease-in data-closed:[--tw-animation-fill-mode:forwards] motion-reduce:animate-none!',
        className,
      )}
      {...props}
    />
  );
}

// The right side sheet is an edge drawer: flush to the edge and full height,
// square corners, 480 wide. Composed of SheetHeader (the 56px row with the
// title and close), SheetBody (the only part that scrolls) and SheetFooter
// (actions, pinned at the bottom).
function SheetContent({
  className,
  children,
  side = 'right',
  showCloseButton = true,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: 'top' | 'right' | 'bottom' | 'left';
  showCloseButton?: boolean;
}) {
  const onExited = use(SheetExit);
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          'fixed z-50 flex flex-col gap-4 bg-popover text-sm text-popover-foreground shadow-lg has-[>[data-slot=sheet-body]]:gap-0 data-open:animate-in data-open:fade-in-0 data-open:duration-[var(--motion-panel-in)] data-open:ease-out data-closed:animate-out data-closed:fade-out-0 data-closed:duration-[var(--motion-panel-out)] data-closed:ease-in data-closed:[--tw-animation-fill-mode:forwards] motion-reduce:animate-none!',
          side === 'right' &&
            'inset-y-0 right-0 h-full w-[480px] max-w-full rounded-none border-l border-[var(--color-border-default)] shadow-[var(--shadow-dialog)] data-open:slide-in-from-right data-closed:slide-out-to-right',
          side === 'left' &&
            'inset-y-0 left-0 h-full w-[480px] max-w-full rounded-none border-r border-[var(--color-border-default)] shadow-[var(--shadow-dialog)] data-open:slide-in-from-left data-closed:slide-out-to-left',
          side === 'top' &&
            'inset-x-3 top-3 h-auto rounded-[8px] border border-[var(--color-border-subtle)] data-open:slide-in-from-top data-closed:slide-out-to-top',
          side === 'bottom' &&
            'inset-x-3 bottom-3 h-auto rounded-[8px] border border-[var(--color-border-subtle)] data-open:slide-in-from-bottom data-closed:slide-out-to-bottom',
          className,
        )}
        {...props}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          onExited?.();
        }}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close data-slot="sheet-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-3 right-3"
              size="icon-sm"
            >
              <XIcon />
              <span className="sr-only">Close</span>
            </Button>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        'flex min-h-14 shrink-0 flex-col justify-center gap-1 border-b border-[var(--color-border-subtle)] py-3 pr-14 pl-5',
        className,
      )}
      {...props}
    />
  );
}

function SheetBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-body"
      className={cn('min-h-0 flex-1 overflow-y-auto px-5 py-5', className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        'mt-auto flex shrink-0 items-center justify-end gap-2 border-t border-[var(--color-border-subtle)] px-5 py-3',
        className,
      )}
      {...props}
    />
  );
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('text-base leading-none font-medium', className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetPortal,
  SheetOverlay,
  SheetContent,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
