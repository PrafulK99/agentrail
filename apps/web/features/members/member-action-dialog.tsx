'use client';
import { useEffect, useRef } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  membershipRoleUpdateRequestSchema,
  type MembershipRoleUpdateRequest,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@agentrail/ui/components/dialog';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useChangeMemberMutation,
  type MemberAction,
} from '../../api/members/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  CommandFeedback,
  CommandActionLabel,
} from '../../components/feedback/command-feedback';
import { commandCopy } from '../../copy/command';
import { RoleControl } from './role-control';
import type { MemberSelection } from './member-actions';
import { memberCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';
export function MemberActionDialog({
  open = true,
  selection: { member, action, role: chosenRole },
  close,
  restoreFocus,
  currentRole,
}: {
  open?: boolean;
  selection: MemberSelection;
  close: () => void;
  restoreFocus: () => void;
  currentRole: MembershipRoleUpdateRequest['role'] | undefined;
}) {
  const command = useChangeMemberMutation(member.orgId, member.id, false);
  const form = useForm<MembershipRoleUpdateRequest>({
    resolver: zodResolver(membershipRoleUpdateRequestSchema),
    defaultValues: { role: chosenRole ?? member.role },
  });
  const submittedAction = useRef<MemberAction | undefined>(undefined);
  const {
    reset,
    formState: { isDirty, isSubmitting },
  } = form;
  const pending = command.busy || isSubmitting;
  const locked =
    pending ||
    Boolean(command.operation) ||
    command.uncertain ||
    command.awaitingRefresh;
  useEffect(() => {
    if (locked || isDirty) return;
    if (chosenRole) {
      reset({ role: chosenRole });
      return;
    }
    if (currentRole) reset({ role: currentRole });
  }, [chosenRole, currentRole, isDirty, locked, reset]);
  async function submit(values: MembershipRoleUpdateRequest) {
    const selectedAction = action === 'remove' ? 'remove' : values.role;
    const recovering =
      Boolean(command.operation) ||
      command.uncertain ||
      command.awaitingRefresh;
    const nextAction = recovering
      ? (submittedAction.current ?? selectedAction)
      : selectedAction;
    submittedAction.current = nextAction;
    complete(await command.submit(nextAction));
  }
  async function retryRefresh() {
    complete(await command.retryRefresh());
  }
  function complete(result: unknown) {
    if (result) {
      toast.success(copy.changed);
      close();
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !locked) close();
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!locked}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {action === 'remove' ? copy.removeTitle : copy.roleTitle}
          </DialogTitle>
          <DialogDescription>
            {action === 'remove'
              ? copy.removeDescription
              : copy.roleDescription}
          </DialogDescription>
        </DialogHeader>
        <p className="break-all text-sm">{member.email}</p>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            if (command.awaitingRefresh) {
              event.preventDefault();
              void retryRefresh();
            } else void form.handleSubmit(submit)(event);
          }}
        >
          {action === 'role' ? (
            <Field data-invalid={Boolean(form.formState.errors.role)}>
              <FieldLabel htmlFor="member-role">{copy.role}</FieldLabel>
              <Controller
                name="role"
                control={form.control}
                render={({ field }) => (
                  <RoleControl
                    id="member-role"
                    className="w-full"
                    {...field}
                    disabled={locked}
                    aria-invalid={Boolean(form.formState.errors.role)}
                    aria-describedby="member-role-error"
                  />
                )}
              />
              {form.formState.errors.role ? (
                <FieldError id="member-role-error">
                  {copy.roleInvalid}
                </FieldError>
              ) : null}
            </Field>
          ) : null}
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
              type="button"
              variant="secondary"
              disabled={locked}
              onClick={close}
            >
              {copy.cancel}
            </Button>
            <Button
              size="sm"
              variant={action === 'remove' ? 'destructive' : 'primary'}
              disabled={pending}
            >
              <CommandActionLabel pending={pending} command={command}>
                {copy.confirm}
              </CommandActionLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
