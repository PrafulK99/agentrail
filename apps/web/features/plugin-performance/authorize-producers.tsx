'use client';
import { useId } from 'react';
import Link from 'next/link';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  attemptNamespaceProducersSchema,
  ATTEMPT_PRODUCER_ROLES,
  type AttemptNamespaceProducers,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { Field, FieldError } from '@agentrail/ui/components/field';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { usePerformanceSources } from '../../api/plugin-performance/queries';
import { useAuthorizeProducers } from '../../api/plugin-performance/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { PerformanceChoice } from './choice';
import { performanceCopy as copy } from './copy';
export function AuthorizeProducers({ namespaceId }: { namespaceId: string }) {
  const id = useId();
  const { sources, choices } = usePerformanceSources();
  const mutation = useAuthorizeProducers(namespaceId);
  const form = useForm<AttemptNamespaceProducers>({
    resolver: zodResolver(attemptNamespaceProducersSchema),
    defaultValues: { producers: [{ sourceId: '', roles: [] }] },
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
      <h4 className="font-medium">{copy.authorizeProducers}</h4>
      <p className="text-sm text-muted-foreground">{copy.authorizeHint}</p>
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
      {sources.isSuccess && choices.length === 0 ? (
        <p>
          {copy.noSources}{' '}
          <Link className="underline" href={routes.sources}>
            {copy.sourcesLink}
          </Link>
        </p>
      ) : null}
      <Controller
        control={form.control}
        name="producers.0.sourceId"
        render={({ field, fieldState }) => (
          <PerformanceChoice
            label={copy.fields.source}
            value={field.value}
            onChange={field.onChange}
            error={fieldState.error?.message}
            disabled={mutation.isPending}
            choices={choices}
          />
        )}
      />
      <Controller
        control={form.control}
        name="producers.0.roles"
        render={({ field, fieldState }) => (
          <Field data-invalid={Boolean(fieldState.error)}>
            <fieldset
              className="flex flex-wrap gap-4"
              disabled={mutation.isPending}
            >
              <legend className="mb-2 text-sm">{copy.sourcePermissions}</legend>
              {ATTEMPT_PRODUCER_ROLES.map((role) => (
                <label key={role} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={field.value.includes(role)}
                    disabled={mutation.isPending}
                    aria-invalid={Boolean(fieldState.error)}
                    aria-describedby={`${id}-roles`}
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
            </fieldset>
            <FieldError id={`${id}-roles`}>
              {fieldState.error?.message}
            </FieldError>
          </Field>
        )}
      />
      {mutation.error ? (
        <p className="text-sm text-destructive" role="alert">
          {writeErrorMessage(mutation.error)}
        </p>
      ) : null}
      {mutation.isSuccess ? (
        <p className="text-sm" role="status">
          {copy.producersSaved}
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
      <Button
        className="self-start"
        disabled={mutation.isPending || choices.length === 0}
      >
        {mutation.isPending ? copy.saving : copy.authorizeProducers}
      </Button>
    </form>
  );
}
