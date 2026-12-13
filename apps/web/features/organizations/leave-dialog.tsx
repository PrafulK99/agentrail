'use client';
import { useState, useRef, type ReactNode } from 'react';
import { LogOut } from 'lucide-react';
import { useLeaveOrganization } from './use-leave-organization';
import { Button } from '@agentrail/ui/components/button';
import { Kbd, SubmitKbd } from '@agentrail/ui/components/kbd';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { ButtonTooltip } from '@agentrail/ui/components/button-tooltip';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@agentrail/ui/components/dialog';
import { commandCopy } from '../../copy/command';
import { CommandFeedback } from '../../components/feedback/command-feedback';
import { useOrganization } from '../../lib/organization-context';
import { organizationCopy as copy } from './copy';
export function LeaveDialog({
  disabled = false,
  note,
  open: controlledOpen,
  onOpenChange,
  trigger,
  restoreFocus,
}: {
  disabled?: boolean;
  note?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  restoreFocus?: () => void;
}) {
  // This owner remains mounted when DialogContent closes, preserving the command.
  const flow = useLeaveOrganization();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { command, pending } = flow;
  const [localOpen, setLocalOpen] = useState(false);
  const { organization } = useOrganization();
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const blocked = disabled || flow.blocked;
  const reason = note ?? leaveTooltip(flow, disabled);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger === null ? null : trigger ? (
        <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : blocked ? (
        <ButtonTooltip
          ref={triggerRef}
          variant="danger"
          disabled
          tooltip={reason}
          onClick={() => setOpen(true)}
        >
          {copy.leave}
        </ButtonTooltip>
      ) : (
        <Button ref={triggerRef} variant="danger" onClick={() => setOpen(true)}>
          {copy.leave}
        </Button>
      )}
      <LeaveRecovery
        flow={flow}
        open={open}
        externalTrigger={trigger === null}
        resume={() => setOpen(true)}
      />
      <DialogContent
        presentation="focused"
        onCloseAutoFocus={(event) => {
          if (restoreFocus) {
            event.preventDefault();
            restoreFocus();
          } else if (triggerRef.current) {
            event.preventDefault();
            triggerRef.current.focus();
          }
        }}
      >
        <DialogHeader>
          <span className="flex size-10 items-center justify-center rounded-md border border-[var(--color-border-button)]">
            <LogOut aria-hidden="true" className="size-4" />
          </span>
          <DialogTitle>{copy.leaveTitle(organization.name)}</DialogTitle>
          <DialogDescription>{copy.leaveDescription}</DialogDescription>
        </DialogHeader>
        <LeaveStatus flow={flow} />
        <CommandFeedback
          error={flow.lastAdminError ? undefined : command.error}
          pending={Boolean(command.operation)}
          uncertain={command.uncertain}
        />
        <DialogFooter>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {copy.cancel}
            <Kbd>Esc</Kbd>
          </Button>
          <Button
            variant="destructive"
            disabled={pending || flow.blocked}
            onClick={flow.leave}
          >
            {pending
              ? commandCopy.processing
              : command.operation || command.uncertain
                ? commandCopy.check
                : copy.leave}
            {pending ? null : <SubmitKbd />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LeaveStatus({
  flow,
}: {
  flow: ReturnType<typeof useLeaveOrganization>;
}) {
  if (flow.pending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {copy.leavePending}
      </p>
    );
  }
  if (flow.restricted) {
    return (
      <Alert variant="error">
        <AlertDescription>{copy.lastAdminTitle}</AlertDescription>
      </Alert>
    );
  }
  if (flow.checking) {
    return (
      <div role="status">
        <span className="sr-only">{copy.checkingLeave}</span>
        <Skeleton aria-hidden="true" className="h-4 w-56 max-w-full" />
      </div>
    );
  }
  if (flow.unavailable) {
    return (
      <Alert variant="error">
        <AlertDescription>
          <p>{copy.leaveUnavailable}</p>
          <RefreshLeave flow={flow} />
        </AlertDescription>
      </Alert>
    );
  }
  return null;
}

function RefreshLeave({
  flow,
}: {
  flow: ReturnType<typeof useLeaveOrganization>;
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={flow.refreshing}
      onClick={flow.refresh}
    >
      {flow.refreshing ? copy.refreshingOrganization : copy.refreshOrganization}
    </Button>
  );
}

function LeaveRecovery({
  flow,
  open,
  externalTrigger,
  resume,
}: {
  flow: ReturnType<typeof useLeaveOrganization>;
  open: boolean;
  externalTrigger: boolean;
  resume: () => void;
}) {
  const { command, pending } = flow;
  if (
    !externalTrigger ||
    open ||
    !(pending || command.operation || command.uncertain)
  )
    return null;
  return (
    <div className="flex flex-col items-start gap-3">
      <CommandFeedback
        error={command.error}
        pending={pending || Boolean(command.operation)}
        pendingMessage={copy.leavePending}
        uncertain={command.uncertain}
      />
      <Button type="button" variant="secondary" size="sm" onClick={resume}>
        {copy.resumeLeave}
      </Button>
    </div>
  );
}

function leaveTooltip(
  flow: ReturnType<typeof useLeaveOrganization>,
  disabled: boolean,
) {
  if (flow.restricted) return copy.lastAdminTooltip;
  if (flow.checking) return copy.checkingLeave;
  if (flow.unavailable) return copy.leaveUnavailable;
  if (disabled) return copy.leaveLocked;
  return copy.memberCanLeave;
}
