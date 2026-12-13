'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { invitationCreateRequestSchema } from '@agentrail/contracts';
import { toast } from '@agentrail/ui/components/sonner';
import { useCreateInvitationMutation } from '../../api/invitations/mutations';
import { useOrganization } from '../../lib/organization-context';
import { invitationCopy as copy } from './copy';

type InvitationCommand = ReturnType<typeof useCreateInvitationMutation>;
function invitationStatus(command: InvitationCommand) {
  if (command.uncertain || (command.operation && command.error))
    return copy.unknownCreation;
  return copy.sending;
}
function invitationActionLabel(command: InvitationCommand, pending: boolean) {
  if (pending) return copy.sendingLabel;
  if (command.operation || command.uncertain) return copy.retryConnection;
  return copy.send;
}
export function useInviteDialog() {
  const [open, setOpen] = useState(false);
  const { organization } = useOrganization();
  const command = useCreateInvitationMutation(organization.id);
  const form = useForm<
    z.input<typeof invitationCreateRequestSchema>,
    unknown,
    z.output<typeof invitationCreateRequestSchema>
  >({
    resolver: zodResolver(invitationCreateRequestSchema),
    defaultValues: { email: '', role: 'member' },
  });
  const submitted = useRef<
    z.output<typeof invitationCreateRequestSchema> | undefined
  >(undefined);
  async function submit(
    values: z.output<typeof invitationCreateRequestSchema>,
  ) {
    const input =
      command.operation || command.uncertain
        ? (submitted.current ?? values)
        : values;
    submitted.current = input;
    complete(await command.submit(input));
  }
  function complete(result: unknown) {
    if (result) {
      toast.success(copy.created);
      form.reset();
      submitted.current = undefined;
      setOpen(false);
      command.refresh();
    }
  }
  const pending = command.busy || form.formState.isSubmitting;
  const locked = pending || Boolean(command.operation) || command.uncertain;
  function changeOpen(next: boolean) {
    if (!next && !locked) {
      form.reset();
      submitted.current = undefined;
    }
    setOpen(next);
  }
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if ((command.operation || command.uncertain) && submitted.current) {
      event.preventDefault();
      void submit(submitted.current);
    } else void form.handleSubmit(submit)(event);
  }
  return {
    open,
    command,
    form,
    pending,
    locked,
    changeOpen,
    handleSubmit,
    status: invitationStatus(command),
    actionLabel: invitationActionLabel(command, pending),
  };
}

export type InviteDialogFlow = ReturnType<typeof useInviteDialog>;
