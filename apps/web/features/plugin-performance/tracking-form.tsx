'use client';
import { useEffect, useId } from 'react';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  workflowTrackingWriteSchema,
  type WorkflowTracking,
  type WorkflowTrackingWrite,
  type WorkflowVersion,
  type AttemptNamespace,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { PerformanceChoice } from './choice';
import { tooltips } from '../../copy/tooltips';
import { performanceCopy as copy } from './copy';
type Definition = Pick<WorkflowVersion, 'id' | 'version'> & {
  steps: WorkflowVersion['content']['steps'];
};
function defaults(
  tracking: WorkflowTracking,
  definitions: readonly Definition[],
  namespaces: readonly AttemptNamespace[],
): WorkflowTrackingWrite {
  const current = tracking.current;
  return {
    baseVersionId: current?.id ?? null,
    workflowVersionId: current?.workflowVersionId ?? definitions[0]?.id ?? '',
    namespaceId: current?.namespaceId ?? namespaces[0]?.id ?? '',
    observationSeconds: current?.observationSeconds ?? 3600,
    correctionSeconds: current?.correctionSeconds ?? 86_400,
    rules: current?.rules ?? {
      start: { eventName: '' },
      success: { eventName: '' },
      failure: null,
      progress: [],
    },
  };
}
export function TrackingForm({
  tracking,
  definitions,
  namespaces,
  pending,
  onSave,
}: {
  tracking: WorkflowTracking;
  definitions: readonly Definition[];
  namespaces: readonly AttemptNamespace[];
  pending: boolean;
  onSave: (
    input: WorkflowTrackingWrite,
    onSaved: (saved: WorkflowTracking) => void,
  ) => void;
}) {
  const id = useId();
  const form = useForm<WorkflowTrackingWrite>({
    resolver: zodResolver(workflowTrackingWriteSchema),
    defaultValues: defaults(tracking, definitions, namespaces),
  });
  const {
    reset,
    formState: { isDirty, errors },
  } = form;
  useEffect(() => {
    if (!isDirty && !pending)
      reset(defaults(tracking, definitions, namespaces));
  }, [tracking, definitions, namespaces, isDirty, pending, reset]);
  const definitionId = useWatch({
    control: form.control,
    name: 'workflowVersionId',
  });
  const progress = useFieldArray({
    control: form.control,
    name: 'rules.progress',
  });
  const definition = definitions.find((v) => v.id === definitionId);
  const namespaceChoices = namespaces.map((n) => ({
    value: n.id,
    label: n.name,
  }));
  if (
    tracking.current &&
    !namespaceChoices.some((n) => n.value === tracking.current?.namespaceId)
  )
    namespaceChoices.push({
      value: tracking.current.namespaceId,
      label: copy.current,
    });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          onSave(values, (saved) =>
            reset(defaults(saved, definitions, namespaces)),
          );
        })(event);
      }}
    >
      <p className="text-sm text-muted-foreground">{copy.configHint}</p>
      <div className="grid grid-cols-2 gap-4">
        <Controller
          control={form.control}
          name="workflowVersionId"
          render={({ field, fieldState }) => (
            <PerformanceChoice
              label={copy.fields.definition}
              value={field.value}
              choices={definitions.map((v) => ({
                value: v.id,
                label: copy.definitionVersion(v.version),
              }))}
              error={fieldState.error?.message}
              onChange={(value) => {
                field.onChange(value);
                form.setValue('rules.progress', [], { shouldDirty: true });
              }}
              disabled={pending}
            />
          )}
        />
        <Controller
          control={form.control}
          name="namespaceId"
          render={({ field, fieldState }) => (
            <PerformanceChoice
              label={copy.fields.namespace}
              tip={tooltips.plugins.operationNamespace}
              value={field.value}
              choices={namespaceChoices}
              onChange={field.onChange}
              error={fieldState.error?.message}
              disabled={pending || tracking.current !== null}
            />
          )}
        />
        {(
          [
            { key: 'start', label: copy.fields.start },
            { key: 'success', label: copy.fields.success },
          ] as const
        ).map(({ key, label }) => (
          <Field
            key={key}
            data-invalid={Boolean(errors.rules?.[key]?.eventName)}
          >
            <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
            <Input
              id={`${id}-${key}`}
              aria-label={label}
              disabled={pending}
              {...form.register(`rules.${key}.eventName`)}
              aria-invalid={Boolean(errors.rules?.[key]?.eventName)}
              aria-describedby={`${id}-${key}-error`}
            />
            <FieldError id={`${id}-${key}-error`}>
              {errors.rules?.[key]?.eventName?.message}
            </FieldError>
          </Field>
        ))}
        <Controller
          control={form.control}
          name="rules.failure"
          render={({ field }) => (
            <Field data-invalid={Boolean(errors.rules?.failure)}>
              <FieldLabel htmlFor={`${id}-failure`}>
                {copy.fields.failure}
              </FieldLabel>
              <Input
                id={`${id}-failure`}
                aria-label={copy.fields.failure}
                value={field.value?.eventName ?? ''}
                disabled={pending}
                onChange={(event) =>
                  field.onChange(
                    event.target.value === ''
                      ? null
                      : { eventName: event.target.value },
                  )
                }
                aria-invalid={Boolean(errors.rules?.failure)}
                aria-describedby={`${id}-failure-error`}
              />
              <FieldError id={`${id}-failure-error`}>
                {errors.rules?.failure?.eventName?.message}
              </FieldError>
            </Field>
          )}
        />
        <div />
        {(
          [
            { key: 'observationSeconds', label: copy.fields.observation },
            { key: 'correctionSeconds', label: copy.fields.correction },
          ] as const
        ).map(({ key, label }) => (
          <Field key={key} data-invalid={Boolean(errors[key])}>
            <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
            <Input
              id={`${id}-${key}`}
              aria-label={label}
              type="number"
              min={key === 'observationSeconds' ? 1 : 0}
              disabled={pending}
              {...form.register(key, { valueAsNumber: true })}
              aria-invalid={Boolean(errors[key])}
              aria-describedby={`${id}-${key}-error`}
            />
            <FieldError id={`${id}-${key}-error`}>
              {errors[key]?.message}
            </FieldError>
          </Field>
        ))}
      </div>
      <h4 className="font-medium">{copy.progress}</h4>
      {progress.fields.map((row, index) => (
        <div
          key={row.id}
          className="grid grid-cols-[1fr_1fr_auto] items-start gap-3"
        >
          <Controller
            control={form.control}
            name={`rules.progress.${index}.stepKey`}
            render={({ field, fieldState }) => (
              <PerformanceChoice
                label={copy.fields.step}
                value={field.value}
                choices={(definition?.steps ?? []).map((step) => ({
                  value: step.key,
                  label: step.title,
                }))}
                onChange={field.onChange}
                error={fieldState.error?.message}
                disabled={pending}
              />
            )}
          />
          <Field
            data-invalid={Boolean(errors.rules?.progress?.[index]?.eventName)}
          >
            <FieldLabel htmlFor={`${id}-progress-${String(index)}`}>
              {copy.fields.progress}
            </FieldLabel>
            <Input
              id={`${id}-progress-${String(index)}`}
              {...form.register(`rules.progress.${index}.eventName`)}
              disabled={pending}
              aria-invalid={Boolean(errors.rules?.progress?.[index]?.eventName)}
              aria-describedby={`${id}-progress-error-${String(index)}`}
            />
            <FieldError id={`${id}-progress-error-${String(index)}`}>
              {errors.rules?.progress?.[index]?.eventName?.message}
            </FieldError>
          </Field>
          <Button
            className="mt-6"
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => progress.remove(index)}
          >
            {copy.remove}
          </Button>
        </div>
      ))}
      <FieldError>
        {errors.rules?.message ?? errors.rules?.progress?.root?.message}
      </FieldError>
      <div className="flex gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={pending || !definition?.steps.length}
          onClick={() => progress.append({ stepKey: '', eventName: '' })}
        >
          {copy.addProgress}
        </Button>
        <Button
          disabled={
            pending || definitions.length === 0 || namespaceChoices.length === 0
          }
        >
          {pending ? copy.saving : copy.save}
        </Button>
      </div>
    </form>
  );
}
