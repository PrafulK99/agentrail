'use client';

import { useEffect, useState } from 'react';
import { useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Plus } from 'lucide-react';
import { z } from 'zod';
import { topicCreateRequestSchema, type Topic } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { Kbd, SubmitKbd } from '@agentrail/ui/components/kbd';
import { Textarea } from '@agentrail/ui/components/textarea';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useCreateTopicMutation,
  useUpdateTopicMutation,
} from '../../api/topics/mutations';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { topicCopy as copy } from './copy';

const topicFormSchema = z.object({
  name: topicCreateRequestSchema.shape.name,
  description: topicCreateRequestSchema.shape.description.unwrap(),
});
type TopicFormInput = z.input<typeof topicFormSchema>;
type TopicFormOutput = z.output<typeof topicFormSchema>;

function defaults(topic: Topic | undefined): TopicFormInput {
  return {
    name: topic?.name ?? '',
    description: topic?.description ?? '',
  };
}

function focusRestorer(restoreFocus: (() => void) | undefined) {
  if (!restoreFocus) return {};
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      restoreFocus();
    },
  };
}

function actionLabel(pending: boolean, editing: boolean) {
  if (pending) return editing ? copy.saving : copy.adding;
  return editing ? copy.save : copy.create;
}

function submitBlocked(
  pending: boolean,
  locked: boolean,
  editing: boolean,
  dirty: boolean,
  name: string,
) {
  if (pending || locked) return true;
  if (editing) return !dirty;
  return name.trim().length === 0;
}

function dialogTitle(editing: boolean) {
  return editing ? copy.editTitle : copy.createTitle;
}

function dialogSubtitle(editing: boolean) {
  return editing ? copy.editSubtitle : copy.createSubtitle;
}

export function TopicDialog({
  open = true,
  topic,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  topic: Topic | undefined;
  onClose: () => void;
  restoreFocus?: () => void;
}) {
  const create = useCreateTopicMutation();
  const update = useUpdateTopicMutation();
  const write = topic ? update : create;
  const form = useForm<TopicFormInput, unknown, TopicFormOutput>({
    resolver: zodResolver(topicFormSchema),
    defaultValues: defaults(topic),
  });
  const { reset, formState } = form;
  const pending = write.isPending;
  const createLocked = isUnconfirmedCreate(!topic, create.error);
  const [discarding, setDiscarding] = useState(false);
  const editing = topic !== undefined;
  const name = useWatch({ control: form.control, name: 'name' });
  useEffect(() => {
    if (formState.isDirty || pending) return;
    reset(defaults(topic));
  }, [topic, formState.isDirty, pending, reset]);

  function requestClose() {
    if (pending) return;
    if (formState.isDirty) {
      setDiscarding(true);
      return;
    }
    onClose();
  }

  function submit(values: TopicFormOutput) {
    if (topic) {
      update.mutate(
        {
          topicId: topic.id,
          input: {
            ...(formState.dirtyFields.name ? { name: values.name } : {}),
            ...(formState.dirtyFields.description
              ? { description: values.description }
              : {}),
          },
        },
        {
          onSuccess: () => {
            toast.success(copy.updated);
            onClose();
          },
        },
      );
      return;
    }
    create.mutate(
      {
        name: values.name,
        ...(values.description ? { description: values.description } : {}),
      },
      {
        onSuccess: () => {
          toast.success(copy.created);
          onClose();
        },
      },
    );
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          presentation="focused"
          showCloseButton={!pending}
          className="[&_[data-slot=dialog-header]]:gap-3.5 [&_[data-slot=dialog-header]]:py-5"
          {...focusRestorer(restoreFocus)}
        >
          <DialogHeader>
            <span className="flex size-10 items-center justify-center rounded-md bg-[var(--color-bg-soft)]">
              <DialogGlyph editing={editing} />
            </span>
            <DialogTitle>{dialogTitle(editing)}</DialogTitle>
            <DialogDescription>{dialogSubtitle(editing)}</DialogDescription>
          </DialogHeader>
          <form
            noValidate
            className="flex flex-col gap-5"
            onSubmit={(event) => void form.handleSubmit(submit)(event)}
          >
            <TopicFields form={form} editing={editing} pending={pending} />
            {write.error ? (
              <RequestError
                error={write.error}
                message={writeErrorMessage(write.error, !editing)}
                {...(createLocked
                  ? {}
                  : { retry: () => void form.handleSubmit(submit)() })}
              />
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={requestClose}
              >
                {copy.cancel}
                <Kbd>Esc</Kbd>
              </Button>
              <Button
                disabled={submitBlocked(
                  pending,
                  createLocked,
                  editing,
                  formState.isDirty,
                  name,
                )}
              >
                {actionLabel(pending, editing)}
                {pending ? null : <SubmitKbd />}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={editing ? copy.discardEditTitle : copy.discardTitle}
        description={copy.discardDescription}
        confirmLabel={copy.discard}
        pendingLabel={copy.discard}
        cancelLabel={copy.keepEditing}
        pending={false}
        error={null}
        onConfirm={onClose}
      />
    </>
  );
}

function DialogGlyph({ editing }: { editing: boolean }) {
  const Icon = editing ? Pencil : Plus;
  return (
    <Icon
      aria-hidden="true"
      className="size-4 text-[var(--color-text-tertiary)]"
    />
  );
}

function TopicFields({
  form,
  editing,
  pending,
}: {
  form: UseFormReturn<TopicFormInput, unknown, TopicFormOutput>;
  editing: boolean;
  pending: boolean;
}) {
  const { errors } = form.formState;
  return (
    <>
      <FieldGroup className="gap-4">
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="topic-name">{copy.name}</FieldLabel>
          <Input
            id="topic-name"
            autoComplete="off"
            placeholder={copy.namePlaceholder}
            disabled={pending}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'topic-name-error' : undefined}
            {...form.register('name')}
          />
          {errors.name ? (
            <FieldError id="topic-name-error">
              {errors.name.type === 'server' && errors.name.message
                ? errors.name.message
                : copy.invalidName}
            </FieldError>
          ) : null}
        </Field>
        <Field data-invalid={Boolean(errors.description)}>
          <FieldLabel
            htmlFor="topic-description"
            className="inline-flex items-center gap-1.5"
          >
            {copy.descriptionField}
            <MetaSeparator />
            <span className="font-normal text-muted-foreground">
              {copy.optional}
            </span>
          </FieldLabel>
          <Textarea
            id="topic-description"
            rows={3}
            className="field-sizing-fixed min-h-[85px] py-2"
            {...(editing ? {} : { placeholder: copy.descriptionPlaceholder })}
            disabled={pending}
            aria-invalid={Boolean(errors.description)}
            aria-describedby={
              errors.description ? 'topic-description-error' : undefined
            }
            {...form.register('description')}
          />
          {errors.description ? (
            <FieldError id="topic-description-error">
              {copy.invalidDescription}
            </FieldError>
          ) : null}
        </Field>
      </FieldGroup>
    </>
  );
}
