'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { journeySourceCreateRequestSchema } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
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
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { toast } from '@agentrail/ui/components/sonner';
import type { useCreateJourneySourceMutation } from '../../api/journeys/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { aboutLabel } from '../../copy/tooltips';
import { useOrganization } from '../../lib/organization-context';
import { journeysCopy as copy } from './copy';
import { SetupSteps } from './setup-steps';

/** The components a customer installs today; `node` is any backend SDK. */
export type InstalledKind = 'browser' | 'edge' | 'node';

const sourceFormSchema = z.object({
  label: journeySourceCreateRequestSchema.shape.label,
});
type SourceFormInput = z.input<typeof sourceFormSchema>;
type SourceFormOutput = z.output<typeof sourceFormSchema>;

const TEXT = {
  browser: {
    title: copy.createBrowserTitle,
    description: copy.createBrowserDescription,
    placeholder: copy.browserNamePlaceholder,
  },
  edge: {
    title: copy.createEdgeTitle,
    description: copy.createEdgeDescription,
    placeholder: copy.edgeNamePlaceholder,
  },
  node: {
    title: copy.createServerTitle,
    description: copy.createServerDescription,
    placeholder: copy.serverNamePlaceholder,
  },
} as const;

// What a new source is called until the Admin names it.
function defaultLabel(kind: InstalledKind, site: string): string {
  if (kind === 'edge') return `${site} edge`;
  if (kind === 'node') return `${site} servers`;
  return site;
}

// Names a new source of the kind the Admin chose. The mutation is the
// screen's: once it answers, the screen shows its key or secret, once.
export function SourceDialog({
  open = true,
  kind,
  create,
  onClose,
  onBack,
  restoreFocus,
}: {
  open?: boolean;
  kind: InstalledKind;
  create: ReturnType<typeof useCreateJourneySourceMutation>;
  onClose: () => void;
  // Returns to the chooser. Without it, the button dismisses the dialog.
  onBack?: () => void;
  restoreFocus: () => void;
}) {
  const { workspace } = useOrganization();
  const site = workspace.normalizedDomain;
  const form = useForm<SourceFormInput, unknown, SourceFormOutput>({
    resolver: zodResolver(sourceFormSchema),
    defaultValues: { label: defaultLabel(kind, site) },
  });
  const { errors } = form.formState;
  const pending = create.isPending;
  const locked = isUnconfirmedCreate(true, create.error);
  const text = TEXT[kind];

  function submit(values: SourceFormOutput) {
    create.mutate(
      { kind, label: values.label },
      { onSuccess: () => toast.success(copy.createdToast) },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        aria-describedby={undefined}
        showCloseButton={!pending}
        // The title's info tip comes first in the dialog; opening on it would
        // show its tooltip and spend the first Escape on it. The name takes
        // focus as it mounts (autoFocus).
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1">
            {text.title}
            <InfoTip label={aboutLabel(text.title)}>{text.description}</InfoTip>
          </DialogTitle>
        </DialogHeader>
        <SetupSteps current={1} />
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => void form.handleSubmit(submit)(event)}
        >
          <FieldGroup>
            <Field data-invalid={Boolean(errors.label)}>
              <FieldLabel htmlFor="journey-source-name">{copy.name}</FieldLabel>
              <Input
                id="journey-source-name"
                autoFocus
                controlSize="compact"
                autoComplete="off"
                placeholder={text.placeholder}
                disabled={pending}
                aria-invalid={Boolean(errors.label)}
                aria-describedby={
                  errors.label ? 'journey-source-name-error' : undefined
                }
                {...form.register('label')}
              />
              {errors.label ? (
                <FieldError id="journey-source-name-error">
                  {copy.invalidName}
                </FieldError>
              ) : null}
            </Field>
          </FieldGroup>
          {create.error ? (
            <RequestError
              error={create.error}
              message={writeErrorMessage(create.error, true)}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={onBack ?? onClose}
            >
              {onBack ? copy.back : copy.cancel}
            </Button>
            <Button size="sm" disabled={pending || locked}>
              {pending ? copy.creating : copy.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
