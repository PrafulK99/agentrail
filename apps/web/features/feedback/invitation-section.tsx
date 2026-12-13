'use client';

import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  defaultFeedbackInvitation,
  feedbackProjectCreateRequestSchema,
  type FeedbackProject,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Field, FieldError, FieldLabel } from '@agentrail/ui/components/field';
import { toast } from '@agentrail/ui/components/sonner';
import { Textarea } from '@agentrail/ui/components/textarea';
import { useUpdateFeedbackProjectMutation } from '../../api/feedback/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { feedbackCopy as copy } from './copy';

// An empty invitation means the default one.
const invitationFormSchema = z.object({
  invitation: feedbackProjectCreateRequestSchema.shape.invitation
    .unwrap()
    .or(z.literal('')),
});
type InvitationForm = z.infer<typeof invitationFormSchema>;

/**
 * What the hosted page says to an agent before it writes. An Admin edits it
 * here; emptying it brings back the default. A Member reads it.
 */
export function InvitationSection({
  project,
  admin,
}: {
  project: FeedbackProject;
  admin: boolean;
}) {
  const update = useUpdateFeedbackProjectMutation();
  const stored = project.invitation ?? '';
  const form = useForm<InvitationForm>({
    resolver: zodResolver(invitationFormSchema),
    defaultValues: { invitation: stored },
  });
  const {
    reset,
    formState: { isDirty, errors },
  } = form;
  const pending = update.isPending;
  const fallback = defaultFeedbackInvitation(project.name);

  // A refreshed project updates an untouched field without discarding input.
  useEffect(() => {
    if (!isDirty && !pending) reset({ invitation: stored });
  }, [stored, isDirty, pending, reset]);

  if (!admin)
    return (
      <p className="text-sm whitespace-pre-wrap text-muted-foreground">
        {stored || fallback}
      </p>
    );

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) =>
        void form.handleSubmit((values) =>
          update.mutate(
            {
              projectId: project.id,
              input: { invitation: values.invitation || null },
            },
            {
              onSuccess: () => {
                reset({ invitation: values.invitation });
                toast.success(copy.invitationSaved);
              },
            },
          ),
        )(event)
      }
    >
      <Field data-invalid={Boolean(errors.invitation)}>
        <FieldLabel htmlFor="feedback-invitation" className="sr-only">
          {copy.invitation}
        </FieldLabel>
        <Textarea
          id="feedback-invitation"
          rows={3}
          disabled={pending}
          placeholder={fallback}
          aria-invalid={Boolean(errors.invitation)}
          aria-describedby={
            errors.invitation ? 'feedback-invitation-error' : undefined
          }
          {...form.register('invitation')}
        />
        {errors.invitation ? (
          <FieldError id="feedback-invitation-error">
            {copy.invalidInvitation}
          </FieldError>
        ) : null}
      </Field>
      {update.error ? (
        <RequestError
          error={update.error}
          message={writeErrorMessage(update.error)}
        />
      ) : null}
      {isDirty ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => reset({ invitation: stored })}
          >
            {copy.cancel}
          </Button>
          <Button size="sm" disabled={pending}>
            {pending ? copy.saving : copy.saveInvitation}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
