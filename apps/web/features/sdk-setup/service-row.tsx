'use client';

import { useEffect, useId } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ExternalLink } from 'lucide-react';
import {
  SDK_SETUP_LIST_MAX,
  sdkSetupHostSchema,
  type SdkSetupAttemptView,
  type SdkSetupPlanView,
  type SdkSetupServiceChangeRequest,
  type SdkSetupServiceView,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { useChangeSdkSetupService } from '../../api/sdk-setup/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import {
  hostsFromCopy,
  sdkSetupCopy,
  serviceKindCopy,
  sourceKindCopy,
} from './copy';
import { hostsFromText } from './plan-text';
import { ServiceStatus } from './repository-attempt';

const copy = sdkSetupCopy.review;

type Planned = NonNullable<SdkSetupServiceView['planned']>;

const serviceFormSchema = z.object({
  serviceName: z
    .string()
    .trim()
    .min(1, copy.nameRequired)
    .max(255, copy.nameTooLong),
  hosts: z
    .string()
    .refine(
      (text) =>
        hostsFromText(text).every(
          (host) => sdkSetupHostSchema.safeParse(host).success,
        ),
      copy.hostsInvalid,
    )
    .refine(
      (text) => hostsFromText(text).length <= SDK_SETUP_LIST_MAX,
      copy.tooManyHosts(SDK_SETUP_LIST_MAX),
    ),
});
type ServiceForm = z.infer<typeof serviceFormSchema>;

const formValues = (service: SdkSetupServiceView): ServiceForm => ({
  serviceName: service.serviceName,
  hosts: service.hosts.join(', '),
});

// One service found in a repository: what it is, the tick that puts it in
// the pull request, and, while ticked, what it gets and the review's edits.
export function ServiceRow({
  plan,
  service,
  attempt,
}: {
  plan: SdkSetupPlanView;
  service: SdkSetupServiceView;
  attempt: SdkSetupAttemptView | null;
}) {
  const change = useChangeSdkSetupService();
  const send = (body: SdkSetupServiceChangeRequest, onSaved?: () => void) =>
    change.mutate(
      { planId: plan.id, serviceId: service.id, change: body },
      onSaved ? { onSuccess: onSaved } : undefined,
    );
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-start gap-3">
        <Checkbox
          className="mt-0.5"
          aria-label={copy.selectService(
            service.serviceName,
            serviceKindCopy[service.kind],
            service.appPath,
          )}
          checked={service.selected}
          disabled={change.isPending}
          onCheckedChange={(checked) => send({ selected: checked === true })}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{service.serviceName}</span>
            <Badge variant="label">{serviceKindCopy[service.kind]}</Badge>
            {service.framework ? (
              <Badge variant="neutral">{service.framework}</Badge>
            ) : null}
            <ServiceStatus service={service} attempt={attempt} />
            <code className="text-xs text-muted-foreground">
              {service.appPath}
            </code>
          </div>
          <p className="text-xs text-muted-foreground">
            {copy.manifest(service.manifestPath)}
            {service.existingSdk
              ? ` · ${copy.has(service.existingSdk.sdk, service.existingSdk.range)}`
              : ''}
          </p>
        </div>
      </div>
      {change.isError ? (
        <RequestError
          error={change.error}
          message={writeErrorMessage(change.error)}
        />
      ) : null}
      {service.planned ? (
        <div className="flex flex-col gap-3 pl-7">
          <PlannedSdk planned={service.planned} />
          <ServiceEdits
            service={service}
            planned={service.planned}
            pending={change.isPending}
            onSave={(body, onSaved) => send(body, onSaved)}
          />
          <SourceChoice
            plan={plan}
            planned={service.planned}
            pending={change.isPending}
            onChoose={(journeySourceId) => send({ journeySourceId })}
          />
        </div>
      ) : null}
    </div>
  );
}

function PlannedSdk({ planned }: { planned: Planned }) {
  if (planned.guideUrl)
    return (
      <p className="text-sm">
        {copy.guideOnly}{' '}
        <a
          href={planned.guideUrl}
          target="_blank"
          rel="noreferrer"
          className="font-semibold underline"
        >
          {copy.guide}
          <ExternalLink aria-hidden="true" className="ml-1 inline size-3" />
        </a>
      </p>
    );
  return planned.sdkVersion ? (
    <p className="text-sm">{copy.gets(planned.sdk, planned.sdkVersion)}</p>
  ) : null;
}

function ServiceEdits({
  service,
  planned,
  pending,
  onSave,
}: {
  service: SdkSetupServiceView;
  planned: Planned;
  pending: boolean;
  onSave: (body: SdkSetupServiceChangeRequest, onSaved: () => void) => void;
}) {
  const id = useId();
  const form = useForm<ServiceForm>({
    resolver: zodResolver(serviceFormSchema),
    defaultValues: formValues(service),
  });
  const {
    reset,
    register,
    formState: { isDirty, dirtyFields, errors },
  } = form;
  // A fresh read updates what the Admin has not started changing.
  useEffect(() => {
    if (!isDirty && !pending) reset(formValues(service));
  }, [service, isDirty, pending, reset]);
  const cli = service.kind === 'cli';
  // A command-line tool with no origins of its own is proposed the APIs'.
  const proposed =
    cli && service.hosts.length === 0 && planned.hosts.length > 0
      ? planned.hosts
      : null;
  return (
    <form
      className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] lg:items-start"
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          // Only what changed: hosts sent unchanged would become the
          // Admin's, and stop being proposed again on the next scan.
          const body: SdkSetupServiceChangeRequest = {
            ...(dirtyFields.serviceName
              ? { serviceName: values.serviceName }
              : {}),
            ...(dirtyFields.hosts
              ? { hosts: hostsFromText(values.hosts) }
              : {}),
          };
          onSave(body, () => reset(values));
        })(event);
      }}
    >
      <Field data-invalid={Boolean(errors.serviceName)}>
        <FieldLabel htmlFor={`${id}-name`}>{copy.serviceName}</FieldLabel>
        <Input
          id={`${id}-name`}
          readOnly={pending}
          aria-invalid={Boolean(errors.serviceName)}
          aria-describedby={errors.serviceName ? `${id}-name-error` : undefined}
          {...register('serviceName')}
        />
        {errors.serviceName ? (
          <FieldError id={`${id}-name-error`}>
            {errors.serviceName.message}
          </FieldError>
        ) : null}
      </Field>
      <Field data-invalid={Boolean(errors.hosts)}>
        <FieldLabel htmlFor={`${id}-hosts`}>
          {cli ? copy.origins : copy.hosts}
        </FieldLabel>
        <Input
          id={`${id}-hosts`}
          placeholder={copy.noHosts}
          aria-invalid={Boolean(errors.hosts)}
          readOnly={pending}
          aria-describedby={
            errors.hosts
              ? `${id}-hosts-about ${id}-hosts-error`
              : `${id}-hosts-about`
          }
          {...register('hosts')}
        />
        <FieldDescription id={`${id}-hosts-about`}>
          {[
            copy.hostsHint,
            service.hostsFrom ? hostsFromCopy[service.hostsFrom] : null,
            proposed ? copy.proposedOrigins(proposed) : null,
          ]
            .filter((part) => part !== null)
            .join(' ')}
        </FieldDescription>
        {errors.hosts ? (
          <FieldError id={`${id}-hosts-error`}>
            {errors.hosts.message}
          </FieldError>
        ) : null}
      </Field>
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        className="lg:mt-6"
        disabled={!isDirty || pending}
      >
        {pending ? copy.saving : copy.save}
      </Button>
    </form>
  );
}

function SourceChoice({
  plan,
  planned,
  pending,
  onChoose,
}: {
  plan: SdkSetupPlanView;
  planned: Planned;
  pending: boolean;
  onChoose: (journeySourceId: string) => void;
}) {
  const id = useId();
  const { source } = planned;
  if (source.kind === 'none')
    return (
      <p className="text-sm text-muted-foreground">{copy.noSourceNeeded}</p>
    );
  const choices = plan.sources.filter(
    (candidate) => candidate.kind === source.sourceKind,
  );
  if (choices.length === 0)
    return (
      <p className="text-sm">
        {copy.noSource(sourceKindCopy[source.sourceKind])}{' '}
        <Link href={routes.sources} className="font-semibold underline">
          {copy.createSource}
        </Link>
      </p>
    );
  const chosen =
    source.kind === 'linked' || source.kind === 'proposed'
      ? source.sourceId
      : undefined;
  return (
    <Field className="max-w-sm">
      <FieldLabel htmlFor={id}>{copy.source}</FieldLabel>
      <Select value={chosen ?? ''} onValueChange={onChoose} disabled={pending}>
        <SelectTrigger id={id} aria-label={copy.source}>
          <SelectValue placeholder={copy.chooseSource} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}
