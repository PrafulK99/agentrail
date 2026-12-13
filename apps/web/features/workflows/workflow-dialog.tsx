'use client';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  workflowDefinitionRequestSchema,
  workflowProductStartSchema,
  type WorkflowContentView,
  type WorkflowDefinitionRequest,
  type WorkflowDetail,
} from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import { useWorkflowOptions } from '../../api/workflows/queries';
import {
  useCreateWorkflow,
  useWorkflowCreateState,
  useUpdateWorkflow,
} from '../../api/workflows/mutations';
import { useStarterRepositories } from '../../api/simulations/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  readFailure,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { ContentEditor } from './content-editor';
import { definitionErrors, type DefinitionError } from './validation';
import { RuleChoice } from './rule-fields';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel } from '../../copy/tooltips';
import { workflowCopy as copy } from './copy';

function defaults(
  workflow: WorkflowDetail | undefined,
  vaultVersionId: string,
  productKey: string,
): WorkflowDefinitionRequest & { content: WorkflowContentView } {
  // The definition the screen shows: the active (ready) one. A newer version
  // being checked, or one whose check failed, is internal (2026-11-16); the
  // edit still names the newest version as its base.
  const latest =
    workflow?.versions.find(({ id }) => id === workflow.currentVersion?.id) ??
    workflow?.versions[0];
  if (workflow !== undefined && latest !== undefined) {
    return {
      title: workflow.title,
      productKey: workflow.productKey,
      brandVaultVersionId: latest.brandVaultVersionId,
      content: latest.content,
      starterRepositoryId: latest.starterRepositoryId,
      productStart: latest.productStart,
      browser: latest.browser,
    };
  }
  return {
    title: '',
    productKey,
    brandVaultVersionId: vaultVersionId,
    content: {
      job: null,
      steps: [],
      results: [],
      claimKeys: [],
      seed: [],
    },
    starterRepositoryId: null,
    productStart: 'none',
    browser: false,
  };
}
function metadataDefaults(...args: Parameters<typeof defaults>) {
  const values = defaults(...args);
  return {
    title: values.title,
    productKey: values.productKey,
    brandVaultVersionId: values.brandVaultVersionId,
    starterRepositoryId: values.starterRepositoryId,
    productStart: values.productStart,
    browser: values.browser,
  };
}
const formSchema = workflowDefinitionRequestSchema
  .omit({ content: true })
  .extend({ baseVersionId: z.string().optional() });
type FormValues = z.infer<typeof formSchema>;
export function WorkflowDialog({
  open = true,
  workflow,
  onClose,
  onSaved,
  restoreFocus,
}: {
  open?: boolean;
  restoreFocus?: () => void;
  workflow: WorkflowDetail | undefined;
  onClose: () => void;
  onSaved: (workflow: WorkflowDetail) => void;
}) {
  const starters = useStarterRepositories();
  const create = useCreateWorkflow();
  const retainedCreate = useWorkflowCreateState();
  const update = useUpdateWorkflow();
  const write = workflow ? update : create;
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      ...metadataDefaults(workflow, '', ''),
      baseVersionId: workflow?.versions[0]?.id,
    },
  });
  const { reset, formState } = form;
  const selectedVersionId = useWatch({
    control: form.control,
    name: 'brandVaultVersionId',
  });
  const selectedProductKey = useWatch({
    control: form.control,
    name: 'productKey',
  });
  const options = useWorkflowOptions(
    selectedVersionId === '' ? undefined : selectedVersionId,
  );
  const [discarding, setDiscarding] = useState(false);
  const [editedContent, setEditedContent] = useState<WorkflowContentView>();
  const content = editedContent ?? defaults(workflow, '', '').content;
  const contentDirty = editedContent !== undefined;
  const [preparationCleared, setPreparationCleared] = useState(false);
  const [contentErrors, setContentErrors] = useState<DefinitionError[]>([]);
  const pending = write.isPending || (!workflow && retainedCreate.pending);
  const writeError =
    write.error ?? (!workflow ? retainedCreate.error : undefined);
  const locked = isUnconfirmedCreate(!workflow, writeError);
  useEffect(() => {
    if (
      formState.isDirty ||
      contentDirty ||
      pending ||
      options.data === undefined ||
      options.isFetching
    )
      return;
    reset({
      ...metadataDefaults(
        workflow,
        options.data.brandVaultVersionId ?? '',
        options.data.products[0]?.key ?? '',
      ),
      baseVersionId: workflow?.versions[0]?.id,
    });
  }, [
    workflow,
    options.data,
    options.isFetching,
    formState.isDirty,
    contentDirty,
    pending,
    reset,
  ]);
  function close() {
    if (pending) return;
    if (formState.isDirty || contentDirty) setDiscarding(true);
    else onClose();
  }
  function submit(fields: FormValues) {
    if (pending || locked) return;
    const { baseVersionId, ...metadata } = fields;
    const parsed = workflowDefinitionRequestSchema.safeParse({
      ...metadata,
      content,
    });
    if (!parsed.success) {
      setContentErrors(definitionErrors(parsed.error.issues));
      return;
    }
    setContentErrors([]);
    const values = parsed.data;
    if (workflow && baseVersionId !== undefined) {
      update.mutate(
        {
          workflowId: workflow.id,
          input: { ...values, baseVersionId },
        },
        {
          onSuccess: (saved) => {
            toast.success(copy.updated);
            onSaved(saved);
          },
        },
      );
    } else {
      create.mutate(values, {
        onSuccess: (saved) => {
          toast.success(copy.created);
          onSaved(saved);
        },
      });
    }
  }
  const errors = formState.errors;
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[90vh] overflow-y-auto sm:max-w-4xl"
          showCloseButton={!pending}
          // The title's info tip comes first in the dialog; opening on it
          // would show its tooltip and spend the first Escape on it. The job
          // name takes focus as it mounts (autoFocus); until the form loads,
          // the dialog holds it.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const content = event.currentTarget;
            if (
              content instanceof HTMLElement &&
              !content.contains(document.activeElement)
            )
              content.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (restoreFocus) {
              event.preventDefault();
              restoreFocus();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1">
              {workflow ? copy.editTitle : copy.createTitle}
              <InfoTip
                label={aboutLabel(workflow ? copy.editTitle : copy.createTitle)}
              >
                {copy.formHint}
              </InfoTip>
            </DialogTitle>
          </DialogHeader>
          {options.isError ? (
            <RequestError
              error={options.error}
              message={readFailure(options.error, copy.optionsFailed)}
              retry={() => void options.refetch()}
            />
          ) : null}
          {starters.isError ? (
            <RequestError
              error={starters.error}
              message={readFailure(starters.error, copy.repositoriesFailed)}
              retry={() => void starters.refetch()}
            />
          ) : null}
          {options.data === undefined ||
          starters.data === undefined ||
          (selectedVersionId === '' && options.isFetching) ? (
            options.isError || starters.isError ? null : (
              <LoadingSkeleton
                label={copy.loadingDefinition}
                presentation="form"
              />
            )
          ) : options.data.brandVaultVersionId === null ? (
            <p>{copy.vaultRequired}</p>
          ) : (
            <form
              noValidate
              className="flex flex-col gap-6"
              onSubmit={(event) => {
                if (!event.currentTarget.checkValidity()) {
                  event.preventDefault();
                  event.currentTarget.reportValidity();
                  return;
                }
                void form.handleSubmit(submit)(event);
              }}
            >
              <fieldset
                disabled={pending || locked}
                className="flex flex-col gap-6"
              >
                <fieldset className="flex flex-col gap-4">
                  <legend className="text-sm font-medium">{copy.theJob}</legend>
                  <FieldGroup>
                    <Field data-invalid={Boolean(errors.title)}>
                      <FieldLabel htmlFor="workflow-title">
                        {copy.titleField}
                      </FieldLabel>
                      <Input
                        id="workflow-title"
                        autoFocus
                        aria-invalid={Boolean(errors.title)}
                        aria-describedby={
                          errors.title ? 'workflow-title-error' : undefined
                        }
                        {...form.register('title')}
                      />
                      {errors.title ? (
                        <FieldError id="workflow-title-error">
                          {errors.title.message}
                        </FieldError>
                      ) : null}
                    </Field>
                    <Controller
                      control={form.control}
                      name="productKey"
                      render={({ field }) => (
                        <RuleChoice
                          label={copy.product}
                          error={errors.productKey?.message}
                          value={field.value}
                          choices={options.data.products.map((product) => ({
                            value: product.key,
                            label: product.name,
                            domain: product.key,
                          }))}
                          onChange={(productKey) => {
                            const allowed = new Set(
                              options.data.preparationOperations
                                .filter(
                                  (operation) =>
                                    operation.productKey === productKey,
                                )
                                .map((operation) => operation.id),
                            );
                            const compatible = content.seed.filter((seed) =>
                              allowed.has(seed.operation),
                            );
                            if (compatible.length !== content.seed.length) {
                              setEditedContent({
                                ...content,
                                seed: compatible,
                              });
                              setPreparationCleared(true);
                            }
                            field.onChange(productKey);
                          }}
                        />
                      )}
                    />
                    <Controller
                      control={form.control}
                      name="starterRepositoryId"
                      render={({ field }) => (
                        <RuleChoice
                          label={copy.repository}
                          error={errors.starterRepositoryId?.message}
                          value={field.value ?? 'none'}
                          choices={[
                            { value: 'none', label: copy.emptyRepository },
                            ...starters.data.map((starter) => ({
                              value: starter.id,
                              label: starter.displayName,
                            })),
                          ]}
                          onChange={(value) =>
                            field.onChange(value === 'none' ? null : value)
                          }
                        />
                      )}
                    />
                    <Controller
                      control={form.control}
                      name="productStart"
                      render={({ field }) => (
                        <RuleChoice
                          label={copy.startingState}
                          error={errors.productStart?.message}
                          value={field.value}
                          choices={Object.entries(copy.starts).map(
                            ([value, label]) => ({ value, label }),
                          )}
                          onChange={(value) =>
                            field.onChange(
                              workflowProductStartSchema.parse(value),
                            )
                          }
                        />
                      )}
                    />
                    <Controller
                      control={form.control}
                      name="browser"
                      render={({ field }) => (
                        <RuleChoice
                          label={copy.browser}
                          error={errors.browser?.message}
                          value={field.value ? 'playwright_mcp' : 'none'}
                          choices={[
                            { value: 'none', label: copy.noBrowser },
                            { value: 'playwright_mcp', label: copy.playwright },
                          ]}
                          onChange={(value) =>
                            field.onChange(value === 'playwright_mcp')
                          }
                        />
                      )}
                    />
                  </FieldGroup>
                </fieldset>
                {preparationCleared ? (
                  <Alert>
                    <AlertDescription>
                      {copy.preparationProductChanged}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <div
                  role="group"
                  aria-label={copy.diagnostics}
                  aria-describedby={
                    contentErrors.length > 0
                      ? 'workflow-content-errors'
                      : undefined
                  }
                >
                  <ContentEditor
                    value={content}
                    errors={contentErrors}
                    onChange={(next) => {
                      setEditedContent(next);
                      setContentErrors([]);
                      if (next.seed.length > 0) setPreparationCleared(false);
                    }}
                    facts={options.data.facts}
                    preparationOperations={options.data.preparationOperations.filter(
                      (operation) =>
                        operation.productKey === selectedProductKey,
                    )}
                  />
                </div>
                {contentErrors.length > 0 ? (
                  <div id="workflow-content-errors" role="alert">
                    <FieldError>{copy.invalid}</FieldError>
                    <ul className="text-xs text-destructive">
                      {contentErrors.map((message) => (
                        <li key={message.path}>
                          {message.label}: {message.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </fieldset>
              {writeError ? (
                <RequestError
                  error={writeError}
                  message={writeErrorMessage(writeError, !workflow)}
                />
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending}
                  onClick={close}
                >
                  {copy.cancel}
                </Button>
                <Button
                  disabled={
                    pending ||
                    locked ||
                    (workflow !== undefined &&
                      !formState.isDirty &&
                      !contentDirty)
                  }
                >
                  {pending ? copy.saving : workflow ? copy.save : copy.create}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={copy.discardTitle}
        description={copy.discardHint}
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
