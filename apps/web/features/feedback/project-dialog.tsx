'use client';

import { useEffect } from 'react';
import { Controller, useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  feedbackProjectCreateRequestSchema,
  feedbackProjectSurfaceSchema,
  RESERVED_FEEDBACK_SLUGS,
  type FeedbackProject,
  type FeedbackProjectSurface,
} from '@agentrail/contracts';
import { withoutWww } from '@agentrail/contracts/site';
import { Button } from '@agentrail/ui/components/button';
import { CheckboxOption } from '@agentrail/ui/components/checkbox-option';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { Field, FieldError, FieldLabel } from '@agentrail/ui/components/field';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import { toast } from '@agentrail/ui/components/sonner';
import {
  useCreateFeedbackProjectMutation,
  useUpdateFeedbackProjectMutation,
} from '../../api/feedback/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { feedbackCopy as copy } from './copy';
import { addressPrefix } from './project-list';

const fields = feedbackProjectCreateRequestSchema.shape;

export const PROJECT_SURFACES = feedbackProjectSurfaceSchema.options;

const projectFormSchema = z.object({
  name: fields.name,
  slug: fields.slug,
  surfaces: z.array(feedbackProjectSurfaceSchema),
});
type ProjectFormInput = z.input<typeof projectFormSchema>;
type ProjectFormOutput = z.output<typeof projectFormSchema>;

const reserved: ReadonlySet<string> = new Set(RESERVED_FEEDBACK_SLUGS);

/**
 * A slug from the workspace's website: `example.com` gives
 * `acme`. A domain that makes no valid slug, such as `x.ai`, gives none.
 */
function slugOf(domain: string): string {
  const label = withoutWww(domain).split('.')[0] ?? '';
  const slug = label.toLowerCase();
  return fields.slug.safeParse(slug).success && !reserved.has(slug) ? slug : '';
}

function defaults(
  project: FeedbackProject | undefined,
  workspaceName: string,
  domain: string,
): ProjectFormInput {
  if (project)
    return {
      name: project.name,
      slug: project.slug,
      surfaces: [...project.surfaces],
    };
  return { name: workspaceName, slug: slugOf(domain), surfaces: [] };
}

// Only what the person changed is sent. A changed address is sent even if it
// has just become fixed, so the API refuses it in its own words instead of it
// being dropped. The invitation text is edited on the project's Setup tab.
function changes(
  values: ProjectFormOutput,
  dirty: Partial<Record<keyof ProjectFormInput, unknown>>,
) {
  return {
    ...(dirty.name ? { name: values.name } : {}),
    ...(dirty.slug ? { slug: values.slug } : {}),
    ...(dirty.surfaces ? { surfaces: values.surfaces } : {}),
  };
}

export function ProjectDialog({
  open = true,
  project,
  onClose,
  restoreFocus,
  onCreated,
}: {
  open?: boolean;
  project: FeedbackProject | undefined;
  onClose: () => void;
  restoreFocus: () => void;
  onCreated?: (project: FeedbackProject) => void;
}) {
  const {
    workspace: { name: workspaceName, normalizedDomain: domain },
  } = useOrganization();
  const create = useCreateFeedbackProjectMutation();
  const update = useUpdateFeedbackProjectMutation();
  const write = project ? update : create;
  const form = useForm<ProjectFormInput, unknown, ProjectFormOutput>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: defaults(project, workspaceName, domain),
  });
  const {
    reset,
    formState: { isDirty, dirtyFields },
  } = form;
  const pending = write.isPending;
  const createLocked = isUnconfirmedCreate(!project, create.error);
  // Once a project has a report its address is fixed.
  const slugEditable = !project?.slugFixed;

  // A refreshed project updates an untouched form without discarding input.
  useEffect(() => {
    if (!isDirty && !pending) reset(defaults(project, workspaceName, domain));
  }, [project, workspaceName, domain, isDirty, pending, reset]);

  // A failure stays on the mutation for the form to show.
  function submit(values: ProjectFormOutput) {
    if (project) {
      update.mutate(
        { projectId: project.id, input: changes(values, dirtyFields) },
        {
          onSuccess: () => {
            toast.success(copy.updatedToast);
            onClose();
          },
        },
      );
      return;
    }
    create.mutate(
      { name: values.name, slug: values.slug, surfaces: values.surfaces },
      {
        onSuccess: (created) => {
          toast.success(copy.createdToast);
          onClose();
          onCreated?.(created);
        },
      },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!pending}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {project ? copy.editTitle : copy.createTitle}
          </DialogTitle>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => void form.handleSubmit(submit)(event)}
        >
          <ProjectFields
            form={form}
            pending={pending}
            slugEditable={slugEditable}
            prefix={addressPrefix(project)}
          />
          {write.error ? (
            <RequestError
              error={write.error}
              message={writeErrorMessage(write.error, !project)}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              {copy.cancel}
              <DialogKeyHint action="close" />
            </Button>
            <Button
              size="sm"
              disabled={
                pending || createLocked || (project !== undefined && !isDirty)
              }
            >
              {pending ? copy.saving : project ? copy.save : copy.create}
              {pending ? null : <DialogKeyHint action="submit" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProjectFields({
  form,
  pending,
  slugEditable,
  prefix,
}: {
  form: UseFormReturn<ProjectFormInput, unknown, ProjectFormOutput>;
  pending: boolean;
  slugEditable: boolean;
  prefix: string;
}) {
  const { errors } = form.formState;
  return (
    <div className="flex flex-col gap-5">
      <Field data-invalid={Boolean(errors.name)}>
        <FieldLabel htmlFor="feedback-name">{copy.name}</FieldLabel>
        <Input
          id="feedback-name"
          controlSize="compact"
          autoComplete="off"
          disabled={pending}
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? 'feedback-name-error' : undefined}
          {...form.register('name')}
        />
        {errors.name ? (
          <FieldError id="feedback-name-error">{copy.invalidName}</FieldError>
        ) : null}
      </Field>
      <Field data-invalid={Boolean(errors.slug)}>
        <span className="flex items-center gap-1">
          <FieldLabel htmlFor="feedback-slug">{copy.slug}</FieldLabel>
          <InfoTip label={copy.slugHelpLabel}>
            {slugEditable ? copy.slugHint : copy.slugFixed}
          </InfoTip>
        </span>
        <div className="flex min-w-0 items-center rounded-md border border-[var(--color-border-control)] focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-[var(--color-focus-ring)] has-[:disabled]:opacity-60">
          <span className="shrink-0 truncate border-r border-[var(--color-border-subtle)] px-2.5 font-mono text-xs text-muted-foreground">
            {prefix}
          </span>
          <Input
            id="feedback-slug"
            controlSize="compact"
            autoComplete="off"
            spellCheck={false}
            className="border-0 font-mono shadow-none focus-visible:outline-none"
            disabled={pending || !slugEditable}
            aria-invalid={Boolean(errors.slug)}
            aria-describedby={errors.slug ? 'feedback-slug-error' : undefined}
            {...form.register('slug')}
          />
        </div>
        {errors.slug ? (
          <FieldError id="feedback-slug-error">{copy.invalidSlug}</FieldError>
        ) : null}
      </Field>
      <Controller
        name="surfaces"
        control={form.control}
        render={({ field }) => (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">
              {copy.surfacesLabel}
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {PROJECT_SURFACES.map((surface) => (
                <CheckboxOption
                  key={surface}
                  disabled={pending}
                  checked={field.value.includes(surface)}
                  onCheckedChange={(checked) =>
                    field.onChange(
                      toggled(field.value, surface, checked === true),
                    )
                  }
                >
                  {copy.projectSurface(surface)}
                </CheckboxOption>
              ))}
            </div>
          </fieldset>
        )}
      />
    </div>
  );
}

// The ticked surfaces in their fixed order, whatever order they were ticked in.
function toggled(
  current: readonly FeedbackProjectSurface[],
  surface: FeedbackProjectSurface,
  on: boolean,
): FeedbackProjectSurface[] {
  return PROJECT_SURFACES.filter((one) =>
    one === surface ? on : current.includes(one),
  );
}
