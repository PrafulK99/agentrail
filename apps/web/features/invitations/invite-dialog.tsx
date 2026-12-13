'use client';
import { Controller } from 'react-hook-form';
import { UserPlus } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
  DialogTrigger,
} from '@agentrail/ui/components/dialog';
import { Field, FieldError, FieldLabel } from '@agentrail/ui/components/field';
import { RequestError } from '../../components/feedback/request-error';
import { CommandFeedback } from '../../components/feedback/command-feedback';
import { useOrganization } from '../../lib/organization-context';
import { RoleControl } from '../members/role-control';
import { invitationCopy as copy } from './copy';
import { useInviteDialog } from './use-invite-dialog';

export function InviteDialog() {
  const { organization } = useOrganization();
  const {
    open,
    command,
    form,
    pending,
    locked,
    changeOpen,
    handleSubmit,
    status,
    actionLabel,
  } = useInviteDialog();
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <div className="flex flex-col items-end gap-2">
        <DialogTrigger asChild>
          <Button size="sm">
            <UserPlus aria-hidden="true" />
            {locked ? copy.resume : copy.invite}
          </Button>
        </DialogTrigger>
        {!open && locked ? (
          <p role="status" className="text-[13px] text-muted-foreground">
            {status}
          </p>
        ) : null}
        {!open && command.error ? <RequestError error={command.error} /> : null}
      </div>
      <DialogContent
        presentation="focused"
        className="sm:max-w-[560px]"
        showCloseButton={!locked}
      >
        <DialogHeader>
          <DialogTitle>{copy.inviteTitle}</DialogTitle>
          <DialogDescription>
            {copy.inviteDescription(organization.name)}
          </DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit} className="contents">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_118px]">
            <Field data-invalid={Boolean(form.formState.errors.email)}>
              <FieldLabel htmlFor="invite-email">{copy.email}</FieldLabel>
              <Input
                autoFocus
                id="invite-email"
                type="email"
                placeholder={copy.emailPlaceholder}
                autoComplete="email"
                disabled={locked}
                aria-invalid={Boolean(form.formState.errors.email)}
                aria-describedby={
                  form.formState.errors.email ? 'invite-email-error' : undefined
                }
                {...form.register('email')}
              />
              {form.formState.errors.email ? (
                <FieldError id="invite-email-error">
                  {copy.invalidEmail}
                </FieldError>
              ) : null}
            </Field>
            <Field data-invalid={Boolean(form.formState.errors.role)}>
              <FieldLabel htmlFor="invite-role">{copy.role}</FieldLabel>
              <Controller
                name="role"
                control={form.control}
                render={({ field }) => (
                  <RoleControl
                    id="invite-role"
                    className="h-10 w-full px-3 text-sm"
                    value={field.value ?? 'member'}
                    disabled={locked}
                    onBlur={field.onBlur}
                    onChange={field.onChange}
                    aria-invalid={Boolean(form.formState.errors.role)}
                    aria-describedby="invite-role-error"
                  />
                )}
              />
              {form.formState.errors.role ? (
                <FieldError id="invite-role-error">
                  {copy.invalidRole}
                </FieldError>
              ) : null}
            </Field>
          </div>
          <CommandFeedback
            error={command.error}
            pending={false}
            uncertainMessage={copy.unknownCreation}
            uncertain={command.uncertain}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={locked}
              onClick={() => changeOpen(false)}
            >
              {copy.cancel}
              <DialogKeyHint action="close" />
            </Button>
            <Button disabled={pending} aria-live="polite">
              {actionLabel}
              {pending ? null : <DialogKeyHint action="submit" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
