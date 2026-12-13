'use client';
import { useId } from 'react';
import Link from 'next/link';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  attemptNamespaceCreateSchema,
  ATTEMPT_PRODUCER_ROLES,
  MAX_ATTEMPT_PRODUCERS,
  type AttemptNamespaceCreate,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { usePerformanceSources } from '../../api/plugin-performance/queries';
import {
  useCreateNamespace,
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
export function NamespaceForm() {
  const id = useId();
  const { sources, choices } = usePerformanceSources();
  const mutation = useCreateNamespace();
  const retained = usePerformanceCreateState('namespace');
  const error = retained.error ?? mutation.error;
  const locked =
    retained.pending || mutation.isPending || isUnconfirmedCreate(true, error);
  const form = useForm<AttemptNamespaceCreate>({
    resolver: zodResolver(attemptNamespaceCreateSchema),
    defaultValues: { name: '', producers: [{ sourceId: '', roles: [] }] },
  });
  const producers = useFieldArray({ control: form.control, name: 'producers' });
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-4"
      onSubmit={(event) => {
        void form.handleSubmit((input) => {
          mutation.mutate(input, { onSuccess: () => form.reset() });
        })(event);
      }}
    >
      <h4 className="font-medium">{copy.createNamespace}</h4>
      <p className="text-sm text-muted-foreground">
        {copy.namespaceHint} {copy.sourceHint}
      </p>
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
      <Field data-invalid={Boolean(form.formState.errors.name)}>
        <FieldLabel htmlFor={`${id}-name`}>{copy.fields.name}</FieldLabel>
        <Input
          id={`${id}-name`}
          {...form.register('name')}
          disabled={locked}
          aria-invalid={Boolean(form.formState.errors.name)}
          aria-describedby={`${id}-name-error`}
        />
        <FieldError id={`${id}-name-error`}>
          {form.formState.errors.name?.message}
        </FieldError>
      </Field>
      {producers.fields.map((producer, index) => (
        <fieldset
          key={producer.id}
          className="flex flex-col gap-3 rounded-md border p-3"
          disabled={locked}
        >
          <legend className="px-1 text-sm">{copy.sourcePermissions}</legend>
          <Controller
            control={form.control}
            name={`producers.${index}.sourceId`}
            render={({ field, fieldState }) => (
              <PerformanceChoice
                label={copy.fields.source}
                value={field.value}
                onChange={field.onChange}
                error={fieldState.error?.message}
                choices={choices}
                disabled={locked}
              />
            )}
          />
          <Controller
            control={form.control}
            name={`producers.${index}.roles`}
            render={({ field, fieldState }) => (
              <Field data-invalid={Boolean(fieldState.error)}>
                <div className="flex flex-wrap gap-4">
                  {ATTEMPT_PRODUCER_ROLES.map((role) => (
                    <label
                      key={role}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={field.value.includes(role)}
                        disabled={locked}
                        aria-invalid={Boolean(fieldState.error)}
                        aria-describedby={`${id}-roles-${String(index)}`}
                        onCheckedChange={(checked) =>
                          field.onChange(
                            checked === true
                              ? [...field.value, role]
                              : field.value.filter((value) => value !== role),
                          )
                        }
                      />
                      {copy.roles[role]}
                    </label>
                  ))}
                </div>
                <FieldError id={`${id}-roles-${String(index)}`}>
                  {fieldState.error?.message}
                </FieldError>
              </Field>
            )}
          />
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={locked || producers.fields.length === 1}
            onClick={() => producers.remove(index)}
          >
            {copy.remove}
          </Button>
        </fieldset>
      ))}
      <FieldError>{form.formState.errors.producers?.root?.message}</FieldError>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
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
      <div className="flex gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={locked || producers.fields.length >= MAX_ATTEMPT_PRODUCERS}
          onClick={() => producers.append({ sourceId: '', roles: [] })}
        >
          {copy.addProducer}
        </Button>
        <Button disabled={locked || choices.length === 0}>
          {mutation.isPending ? copy.saving : copy.createNamespace}
        </Button>
      </div>
    </form>
  );
}
