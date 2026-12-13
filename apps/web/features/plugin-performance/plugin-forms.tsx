'use client';
import { useId } from 'react';
import Link from 'next/link';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  pluginCreateSchema,
  pluginBindingCreateSchema,
  type PluginCreate,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { usePerformanceSources } from '../../api/plugin-performance/queries';
import {
  useCreatePlugin,
  useBindPlugin,
  usePerformanceCreateState,
} from '../../api/plugin-performance/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  readFailure,
  writeErrorMessage,
  isUnconfirmedCreate,
} from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { PerformanceChoice } from './choice';
import { performanceCopy as copy } from './copy';
export function PluginForm() {
  const id = useId();
  const mutation = useCreatePlugin();
  const retained = usePerformanceCreateState('plugin');
  const error = retained.error ?? mutation.error;
  const locked =
    mutation.isPending || retained.pending || isUnconfirmedCreate(true, error);
  const form = useForm<PluginCreate>({
    resolver: zodResolver(pluginCreateSchema),
    defaultValues: { name: '', platform: 'chatgpt' },
  });
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={(event) => {
        void form.handleSubmit((input) => {
          mutation.mutate(input, { onSuccess: () => form.reset() });
        })(event);
      }}
    >
      <h2 className="font-medium">{copy.createPlugin}</h2>
      <p className="text-sm text-muted-foreground">{copy.pluginHint}</p>
      <Field data-invalid={Boolean(form.formState.errors.name)}>
        <FieldLabel htmlFor={id}>{copy.fields.name}</FieldLabel>
        <Input
          id={id}
          {...form.register('name')}
          disabled={locked}
          aria-invalid={Boolean(form.formState.errors.name)}
          aria-describedby={`${id}-error`}
        />
        <FieldError id={`${id}-error`}>
          {form.formState.errors.name?.message}
        </FieldError>
      </Field>
      <Controller
        control={form.control}
        name="platform"
        render={({ field, fieldState }) => (
          <PerformanceChoice
            label={copy.fields.platform}
            value={field.value}
            onChange={field.onChange}
            error={fieldState.error?.message}
            disabled={locked}
            choices={Object.entries(copy.platforms).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        )}
      />
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {writeErrorMessage(error, true)}
        </p>
      ) : null}
      <Button className="self-start" disabled={locked}>
        {mutation.isPending ? copy.saving : copy.createPlugin}
      </Button>
    </form>
  );
}
const bindingFormSchema = pluginBindingCreateSchema
  .omit({ release: true })
  .extend({
    releaseLabel: z.string().trim(),
    digest: z.string().trim(),
  })
  .superRefine((input, ctx) => {
    if (Boolean(input.releaseLabel) !== Boolean(input.digest))
      ctx.addIssue({
        code: 'custom',
        path: ['releaseLabel'],
        message: copy.releaseFields,
      });
    if (input.releaseLabel) {
      const result = pluginBindingCreateSchema.shape.release
        .unwrap()
        .safeParse({ label: input.releaseLabel, artifactSha256: input.digest });
      if (!result.success)
        for (const issue of result.error.issues)
          ctx.addIssue({
            code: 'custom',
            path: [issue.path[0] === 'label' ? 'releaseLabel' : 'digest'],
            message: issue.message,
          });
    }
  });
export function BindingForm({ pluginId }: { pluginId: string }) {
  const id = useId();
  const { sources, choices } = usePerformanceSources();
  const mutation = useBindPlugin(pluginId);
  const retained = usePerformanceCreateState(pluginId);
  const error = retained.error ?? mutation.error;
  const locked =
    mutation.isPending || retained.pending || isUnconfirmedCreate(true, error);
  const form = useForm<z.infer<typeof bindingFormSchema>>({
    resolver: zodResolver(bindingFormSchema),
    defaultValues: {
      sourceId: '',
      environment: 'production',
      deploymentRef: '',
      serverUrl: '',
      releaseLabel: '',
      digest: '',
    },
  });
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={(event) => {
        void form.handleSubmit(({ releaseLabel, digest, ...input }) => {
          mutation.mutate(
            {
              ...input,
              release: releaseLabel
                ? { label: releaseLabel, artifactSha256: digest }
                : null,
            },
            { onSuccess: () => form.reset() },
          );
        })(event);
      }}
    >
      <h2 className="font-medium">{copy.bind}</h2>
      <p className="text-sm text-muted-foreground">{copy.releaseHint}</p>
      {sources.isError ? (
        <RequestError
          error={sources.error}
          message={readFailure(sources.error, copy.failed)}
          retry={() => void sources.refetch()}
        />
      ) : null}
      {sources.isPending ? (
        <LoadingSkeleton label={copy.loading} presentation="form" />
      ) : null}
      {choices.length === 0 && sources.isSuccess ? (
        <p>
          {copy.noSources}{' '}
          <Link className="underline" href={routes.sources}>
            {copy.sourcesLink}
          </Link>
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-4">
        <Controller
          control={form.control}
          name="sourceId"
          render={({ field, fieldState }) => (
            <PerformanceChoice
              label={copy.fields.source}
              value={field.value}
              onChange={field.onChange}
              error={fieldState.error?.message}
              disabled={locked}
              choices={choices}
            />
          )}
        />
        <Controller
          control={form.control}
          name="environment"
          render={({ field, fieldState }) => (
            <PerformanceChoice
              label={copy.fields.environment}
              value={field.value}
              onChange={field.onChange}
              error={fieldState.error?.message}
              disabled={locked}
              choices={Object.entries(copy.environments).map(
                ([value, label]) => ({ value, label }),
              )}
            />
          )}
        />
        {(
          [
            { key: 'deploymentRef', label: copy.fields.deployment },
            { key: 'serverUrl', label: copy.fields.url },
            { key: 'releaseLabel', label: copy.fields.releaseLabel },
            { key: 'digest', label: copy.fields.digest },
          ] as const
        ).map(({ key, label }) => (
          <Field key={key} data-invalid={Boolean(form.formState.errors[key])}>
            <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
            <Input
              id={`${id}-${key}`}
              {...form.register(key)}
              disabled={locked}
              aria-invalid={Boolean(form.formState.errors[key])}
              aria-describedby={`${id}-${key}-error`}
            />
            <FieldError id={`${id}-${key}-error`}>
              {form.formState.errors[key]?.message}
            </FieldError>
          </Field>
        ))}
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {writeErrorMessage(error, true)}
        </p>
      ) : null}
      {sources.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          disabled={sources.isFetchingNextPage}
          onClick={() => void sources.fetchNextPage()}
        >
          {copy.more}
        </Button>
      ) : null}
      <Button className="self-start" disabled={locked || choices.length === 0}>
        {mutation.isPending ? copy.saving : copy.bind}
      </Button>
    </form>
  );
}
