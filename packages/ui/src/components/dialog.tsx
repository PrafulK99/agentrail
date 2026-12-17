'use client';

import { createContext, use } from 'react';
import * as React from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';
import { Button } from './button';
import { ClearHold, useHoldExit } from './held-open';
import { Kbd, SubmitKbd } from './kbd';
import { XIcon } from 'lucide-react';

const DialogExit = createContext<(() => void) | undefined>(undefined);

const dialogCopy = { close: 'Close' } as const;

function Dialog({
  onExited,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root> & {
  onExited?: () => void;
}) {
  const exit = useHoldExit(onExited);
  return (
    <ClearHold>
      <DialogExit value={exit}>
        <DialogPrimitive.Root data-slot="dialog" {...props} />
      </DialogExit>
    </ClearHold>
  );
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 isolate z-50 bg-[var(--color-bg-overlay)] data-open:animate-in data-open:fade-in-0 data-open:duration-[var(--motion-dialog-in)] data-open:ease-out data-closed:animate-out data-closed:fade-out-0 data-closed:duration-[var(--motion-dialog-out)] data-closed:ease-in data-closed:[--tw-animation-fill-mode:forwards] motion-reduce:animate-none!',
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  presentation = 'default',
  closeLabel = dialogCopy.close,
  onKeyDown,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  presentation?: 'default' | 'focused';
  closeLabel?: string;
}) {
  const onExited = use(DialogExit);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-presentation={presentation}
        className={cn(
          'fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto rounded-md border border-[var(--color-border-menu)] bg-[var(--color-bg-dialog)] p-4 text-sm text-foreground shadow-[var(--shadow-dialog-panel)] outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-open:duration-[var(--motion-dialog-in)] data-open:ease-out data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-closed:duration-[var(--motion-dialog-out)] data-closed:ease-in data-closed:[--tw-animation-fill-mode:forwards] motion-reduce:animate-none!',
          presentation === 'focused' &&
            // The action dialog: a ruled header and footer around a 20px body.
            'max-h-[calc(100dvh-3rem)] gap-5 overflow-y-auto p-5 sm:max-w-[480px] [&_[data-slot=dialog-title]]:pr-8 [&_[data-slot=dialog-title]]:text-lg [&_[data-slot=dialog-title]]:leading-[25px] [&_[data-slot=dialog-title]]:font-semibold [&_[data-slot=dialog-description]]:text-[13px] [&_[data-slot=dialog-description]]:leading-5 [&_[data-slot=dialog-header]]:-mx-5 [&_[data-slot=dialog-header]]:-mt-5 [&_[data-slot=dialog-header]]:border-b [&_[data-slot=dialog-header]]:border-[var(--color-border-subtle)] [&_[data-slot=dialog-header]]:px-5 [&_[data-slot=dialog-header]]:py-[19px] [&_[data-slot=dialog-footer]]:-mx-5 [&_[data-slot=dialog-footer]]:-mb-5 [&_[data-slot=dialog-footer]]:rounded-none [&_[data-slot=dialog-footer]]:border-t [&_[data-slot=dialog-footer]]:border-[var(--color-border-subtle)] [&_[data-slot=dialog-footer]]:bg-transparent [&_[data-slot=dialog-footer]]:px-5 [&_[data-slot=dialog-footer]]:py-3.5 [&_[data-slot=dialog-close]]:top-4 [&_[data-slot=dialog-close]]:right-4',
          className,
        )}
        {...props}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          onExited?.();
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!event.defaultPrevented) runDialogPrimaryShortcut(event);
        }}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-2 right-2"
              size="icon-xs"
            >
              <XIcon className="size-3" />
              <span className="sr-only">{closeLabel}</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2', className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  closeLabel = dialogCopy.close,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean;
  closeLabel?: string;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        '-mx-4 -mb-4 flex flex-col-reverse gap-2 border-t border-[var(--color-border-subtle)] bg-transparent p-4 sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="secondary">{closeLabel}</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

/**
 * A footer button's key hint: Esc on the button that closes the dialog, and
 * Command (or Control) Enter on the primary action, which the dialog runs from
 * that chord. Dialog headers carry no icon tile.
 */
function DialogKeyHint({
  action,
  className,
}: {
  action: 'close' | 'submit';
  className?: string | undefined;
}) {
  if (action === 'submit') return <SubmitKbd className={className} />;
  return <Kbd className={className}>Esc</Kbd>;
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-base leading-none font-medium', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        'text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground',
        className,
      )}
      {...props}
    />
  );
}

// Command or Control plus Enter runs the footer's primary action. Enter alone
// does not: a focused primary button and an implicit form submit both stay put.
function runDialogPrimaryShortcut(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.altKey) {
    return;
  }
  const primary = primaryDialogAction(event.currentTarget);
  if (event.metaKey || event.ctrlKey) {
    if (event.shiftKey) return;
    if (!primary && !plainEnterConfirms(event.target, null)) return;
    event.preventDefault();
    primary?.click();
    return;
  }
  if (event.shiftKey || !plainEnterConfirms(event.target, primary)) return;
  event.preventDefault();
}

function primaryDialogAction(dialog: HTMLElement) {
  const footer = dialog.querySelector('[data-slot="dialog-footer"]');
  if (!footer) return null;
  const actions = [...footer.querySelectorAll('button')].filter(
    (button): button is HTMLButtonElement =>
      button instanceof HTMLButtonElement &&
      !button.disabled &&
      (button.dataset.variant === 'primary' ||
        button.dataset.variant === 'destructive'),
  );
  return actions.at(-1) ?? null;
}

const fieldTypesThatSubmit = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'week',
  'time',
]);

function plainEnterConfirms(
  target: EventTarget | null,
  primary: HTMLButtonElement | null,
) {
  if (!(target instanceof Node)) return false;
  if (primary?.contains(target)) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return fieldTypesThatSubmit.has(target.type);
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
export { HoldOpen, useHeldOpen, useKept } from './held-open';
