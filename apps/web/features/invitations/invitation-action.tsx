'use client';
import { useState, useTransition, type ReactNode } from 'react';
import { type InvitationSummary } from '@agentrail/contracts';
import { useChangeInvitationMutation } from '../../api/invitations/mutations';
import type { InvitationAction as Action } from '../../api/invitations/mutations';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@agentrail/ui/components/dialog';
import { toast } from '@agentrail/ui/components/sonner';
import { commandCopy } from '../../copy/command';
import { RequestError } from '../../components/feedback/request-error';
import {
  CommandFeedback,
  CommandActionLabel,
} from '../../components/feedback/command-feedback';
import { invitationCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';
const actionCopy = {
  resend: { title: copy.resendTitle, description: copy.resendDescription },
  revoke: { title: copy.revokeTitle, description: copy.revokeDescription },
  decline: { title: copy.declineTitle, description: copy.declineDescription },
};
export function InvitationAction({
  invitation,
  action,
  open: controlledOpen,
  onOpenChange,
  trigger,
  restoreFocus,
}: {
  invitation: InvitationSummary;
  action: Action;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  restoreFocus?: () => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const command = useChangeInvitationMutation(
    invitation.orgId,
    invitation.id,
    action,
  );
  const [completing, startCompletion] = useTransition();
  const pending = command.busy || completing;
  const locked =
    pending ||
    Boolean(command.operation) ||
    command.uncertain ||
    command.awaitingRefresh;
  async function confirm() {
    const result = command.awaitingRefresh
      ? await command.retryRefresh()
      : await command.submit();
    if (result) {
      toast.success(copy.updated);
      setOpen(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!locked) setOpen(value);
      }}
    >
      {trigger === null ? null : (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button variant="ghost" size="sm">
              {copy[action]}
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent
        presentation="focused"
        showCloseButton={!locked}
        onCloseAutoFocus={(event) => {
          if (restoreFocus) {
            event.preventDefault();
            restoreFocus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{actionCopy[action].title}</DialogTitle>
          <DialogDescription>
            {actionCopy[action].description}
          </DialogDescription>
        </DialogHeader>
        <p className="break-all text-sm">{invitation.email}</p>
        <CommandFeedback
          error={command.error}
          pending={Boolean(command.operation)}
          uncertain={command.uncertain}
        />
        {command.awaitingRefresh ? (
          <p role="status" className="text-[13px] text-muted-foreground">
            {commandCopy.refreshingConfirmed}
          </p>
        ) : null}
        {command.refreshError ? (
          <RequestError
            error={command.refreshError}
            message={readFailure(
              command.refreshError,
              commandCopy.refreshFailed,
            )}
          />
        ) : null}
        <DialogFooter>
          <Button
            size="sm"
            variant="secondary"
            disabled={locked}
            onClick={() => setOpen(false)}
          >
            {copy.cancel}
          </Button>
          <Button
            size="sm"
            variant={action === 'resend' ? 'primary' : 'destructive'}
            disabled={pending}
            onClick={() => startCompletion(confirm)}
          >
            <CommandActionLabel pending={pending} command={command}>
              {copy.confirm}
            </CommandActionLabel>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
