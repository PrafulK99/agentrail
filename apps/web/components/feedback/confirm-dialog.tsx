'use client';

import type { ReactNode } from 'react';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { writeErrorMessage } from '../../lib/api-error-message';
import { RequestError } from './request-error';

// A destructive confirmation. It stays open while the write is in flight so
// the outcome, including an unconfirmed one, is shown where it was asked for.
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  pendingLabel,
  cancelLabel,
  pending,
  confirmDisabled = false,
  error,
  onConfirm,
  restoreFocus,
  leading,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  pendingLabel: string;
  cancelLabel: string;
  pending: boolean;
  confirmDisabled?: boolean;
  error: unknown;
  onConfirm: () => void;
  // Returns focus to what opened the dialog when it closes. Without it Radix
  // has no trigger to return to and focus is left on the page.
  restoreFocus?: () => void;
  leading?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!pending}
        {...(restoreFocus
          ? {
              onCloseAutoFocus: (event: Event) => {
                event.preventDefault();
                restoreFocus();
              },
            }
          : {})}
      >
        <DialogHeader className="border-b-0!">
          {leading}
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {error ? (
          <RequestError error={error} message={writeErrorMessage(error)} />
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={pending || confirmDisabled}
            onClick={onConfirm}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
