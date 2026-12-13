'use client';

import { Trash2 } from 'lucide-react';
import type { TagListItem } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { Kbd, SubmitKbd } from '@agentrail/ui/components/kbd';
import { toast } from '@agentrail/ui/components/sonner';
import { useDeleteTagMutation } from '../../api/tags/mutations';
import { apiCopy } from '../../copy/api';
import { tagCopy as copy } from './copy';
import { tagDisplayName } from './model';

export function TagRemoveDialog({
  open = true,
  tag,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  tag: TagListItem;
  onClose: () => void;
  restoreFocus?: () => void;
}) {
  const remove = useDeleteTagMutation();
  const name = tagDisplayName(tag.name);
  // Removing a tag takes it off the asks that carry it, so those are listed.
  const bullets = tag.asks > 0 ? [copy.usagePrompts(tag.asks)] : [];

  function confirm() {
    void remove.mutateAsync(tag.id).then(
      () => {
        toast.success(copy.removed);
        onClose();
      },
      () => undefined,
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!remove.isPending}
        className="[&_[data-slot=dialog-header]]:gap-2.5"
        {...(restoreFocus
          ? {
              onCloseAutoFocus: (event: Event) => {
                event.preventDefault();
                restoreFocus();
              },
            }
          : {})}
      >
        <DialogHeader>
          <span className="flex size-10 items-center justify-center rounded-md bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]">
            <Trash2 aria-hidden="true" className="size-4" />
          </span>
          <DialogTitle>{copy.removeTitle(name)}</DialogTitle>
          <DialogDescription>
            {bullets.length > 0 ? copy.removeInUse : copy.removeDescription}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            confirm();
          }}
        >
          {bullets.length > 0 ? (
            <ul className="flex flex-col gap-1 rounded-md bg-[var(--color-bg-surface-2)] px-3 py-2.5 text-[13px] leading-5">
              {bullets.map((item) => (
                <li key={item} className="ms-4 list-disc">
                  {item}
                </li>
              ))}
            </ul>
          ) : null}
          {remove.error ? (
            <Alert variant="error">
              <AlertDescription>{copy.removeFailed(name)}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={remove.isPending}
              onClick={onClose}
            >
              {copy.cancel}
              <Kbd>Esc</Kbd>
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={remove.isPending}
            >
              {remove.isPending
                ? copy.removing
                : remove.error
                  ? apiCopy.retry
                  : copy.confirmRemove}
              {remove.isPending ? null : <SubmitKbd />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
