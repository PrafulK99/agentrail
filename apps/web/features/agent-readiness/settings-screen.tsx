'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import {
  Controller,
  useFieldArray,
  useForm,
  type UseFormReturn,
} from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronLeft, Plus, X } from 'lucide-react';
import {
  AGENT_READINESS_URL_KINDS,
  AGENT_READINESS_URL_LIMIT,
  agentReadinessSettingsRequestSchema,
  type AgentReadinessSettings,
  type AgentReadinessSettingsRequest,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { HostName } from '../../components/named-logo';
import { DetailItem, DetailList } from '@agentrail/ui/components/detail-list';
import { FieldError } from '@agentrail/ui/components/field';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import { NumberStepper } from '@agentrail/ui/components/number-stepper';
import { ReadOnlyNote } from '@agentrail/ui/components/read-only-note';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { toast } from '@agentrail/ui/components/sonner';
import { Switch } from '@agentrail/ui/components/switch';
import { ApiError } from '../../api/errors';
import { useSaveReadinessSettingsMutation } from '../../api/agent-readiness/mutations';
import { useReadinessSettings } from '../../api/agent-readiness/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { aboutLabel } from '../../copy/tooltips';
import { writeErrorMessage, readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { settingsCopy as copy } from './copy';
import { ReadinessError } from './readiness-error';

type SettingsForm = UseFormReturn<AgentReadinessSettingsRequest>;

export function ReadinessSettingsScreen() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4"
    >
      <StoredSettings />
    </div>
  );
}

function StoredSettings() {
  const { role } = useOrganization();
  const settings = useReadinessSettings();
  const header = (
    <>
      <Link
        href={routes.agentReadiness}
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        {copy.back}
      </Link>
      <h1 className="text-xl font-semibold">{copy.title}</h1>
    </>
  );
  if (settings.isPending)
    return (
      <>
        {header}
        <PageLoading label={copy.loading} presentation="form" />
      </>
    );
  if (hasBlockingQueryError(settings) || !settings.data)
    return (
      <ReadinessError
        title={copy.unavailable}
        description={copy.unavailableDescription}
        error={settings.error}
        retry={() => void settings.refetch()}
      />
    );
  return (
    <>
      {header}
      {settings.isError ? (
        <RequestError
          error={settings.error}
          message={readFailure(settings.error, copy.refreshFailed)}
          presentation="refresh"
          retry={() => void settings.refetch()}
        />
      ) : null}
      {role === 'admin' ? (
        <SettingsEditor settings={settings.data} />
      ) : (
        <SettingsView settings={settings.data} />
      )}
    </>
  );
}

function formValues(
  settings: AgentReadinessSettings,
): AgentReadinessSettingsRequest {
  return {
    enabled: settings.enabled,
    intervalDays: settings.intervalDays,
    urls: settings.urls.map(({ kind, url }) => ({ kind, url })),
  };
}

// Members see the same rows an admin edits, with nothing they can change.
function SettingsView({ settings }: { settings: AgentReadinessSettings }) {
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <ReadOnlyNote>{copy.readOnly}</ReadOnlyNote>
      <DetailList>
        <DetailItem
          label={copy.enabled}
          labelTip={<Tip text={copy.enabledHint} label={copy.enabled} />}
        >
          <span className="flex items-center gap-2">
            <Switch
              id="readiness-enabled"
              aria-label={copy.enabled}
              checked={settings.enabled}
              disabled
            />
            <label htmlFor="readiness-enabled">
              {settings.enabled ? copy.on : copy.off}
            </label>
          </span>
        </DetailItem>
        <DetailItem
          label={copy.interval}
          labelTip={<Tip text={copy.intervalHint} label={copy.interval} />}
        >
          <span className="flex items-center gap-2">
            <NumberStepper
              size="sm"
              aria-label={copy.interval}
              value={settings.intervalDays}
              onValueChange={() => undefined}
              readOnly
              disabled
            />
            <span>{copy.days}</span>
          </span>
        </DetailItem>
        <DetailItem
          label={copy.website}
          labelTip={<Tip text={copy.websiteHint} label={copy.website} />}
        >
          <HostName name={settings.websiteUrl} domain={settings.websiteUrl} />
        </DetailItem>
        <DetailItem
          label={copy.urls}
          labelTip={
            <Tip
              text={copy.urlsHint(AGENT_READINESS_URL_LIMIT)}
              label={copy.urls}
            />
          }
        >
          {settings.urls.length === 0 ? (
            <span className="text-muted-foreground">{copy.noUrls}</span>
          ) : (
            <ul className="flex flex-col gap-1">
              {settings.urls.map((entry) => (
                <li key={entry.id} className="break-all">
                  {copy.kinds[entry.kind]} ·{' '}
                  <HostName name={entry.url} domain={entry.url} />
                </li>
              ))}
            </ul>
          )}
        </DetailItem>
      </DetailList>
    </div>
  );
}

// A field's explanation, in a tooltip beside its label.
function Tip({ text, label }: { text: string; label: string }) {
  return <InfoTip label={aboutLabel(label)}>{text}</InfoTip>;
}

// The contract decides what may be sent; the API also refuses a URL listed
// twice, or the website again, comparing them as a scan fetches them.
function SettingsEditor({ settings }: { settings: AgentReadinessSettings }) {
  const save = useSaveReadinessSettingsMutation();
  const form = useForm<AgentReadinessSettingsRequest>({
    resolver: zodResolver(agentReadinessSettingsRequestSchema),
    defaultValues: formValues(settings),
  });
  const {
    reset,
    formState: { isDirty, errors },
  } = form;
  const pending = save.isPending;

  // Refreshed settings update an untouched form without discarding input.
  useEffect(() => {
    if (!isDirty && !pending) reset(formValues(settings));
  }, [settings, isDirty, pending, reset]);

  // A failure stays on the mutation for the form to show.
  function submit(values: AgentReadinessSettingsRequest) {
    save.mutate(values, {
      onSuccess: (saved) => {
        reset(formValues(saved));
        toast.success(copy.saved);
      },
    });
  }

  const listedTwice =
    save.error instanceof ApiError &&
    save.error.status === 400 &&
    save.error.code === 'VALIDATION_ERROR';
  return (
    <form
      noValidate
      className="flex max-w-4xl flex-col gap-4"
      onSubmit={(event) => void form.handleSubmit(submit)(event)}
    >
      <DetailList>
        <DetailItem
          label={copy.enabled}
          labelTip={<Tip text={copy.enabledHint} label={copy.enabled} />}
        >
          <Controller
            control={form.control}
            name="enabled"
            render={({ field }) => (
              <span className="flex items-center gap-2">
                <Switch
                  id="readiness-enabled"
                  aria-label={copy.enabled}
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  disabled={pending}
                />
                <label htmlFor="readiness-enabled">
                  {field.value ? copy.on : copy.off}
                </label>
              </span>
            )}
          />
        </DetailItem>
        <DetailItem
          label={copy.interval}
          labelTip={<Tip text={copy.intervalHint} label={copy.interval} />}
        >
          <span className="flex items-center gap-2">
            <Controller
              control={form.control}
              name="intervalDays"
              render={({ field }) => (
                <NumberStepper
                  size="sm"
                  min={1}
                  aria-label={copy.interval}
                  aria-invalid={Boolean(errors.intervalDays)}
                  aria-describedby={
                    errors.intervalDays ? 'interval-error' : undefined
                  }
                  value={field.value}
                  onValueChange={field.onChange}
                  onBlur={field.onBlur}
                  disabled={pending}
                />
              )}
            />
            <span>{copy.days}</span>
          </span>
          {errors.intervalDays ? (
            <FieldError id="interval-error">{copy.invalidInterval}</FieldError>
          ) : null}
        </DetailItem>
        <DetailItem
          label={copy.website}
          labelTip={<Tip text={copy.websiteHint} label={copy.website} />}
        >
          <HostName name={settings.websiteUrl} domain={settings.websiteUrl} />
        </DetailItem>
        <DetailItem
          label={copy.urls}
          labelTip={
            <Tip
              text={copy.urlsHint(AGENT_READINESS_URL_LIMIT)}
              label={copy.urls}
            />
          }
        >
          <UrlRows form={form} pending={pending} />
        </DetailItem>
      </DetailList>
      {listedTwice ? <FieldError>{save.error?.message}</FieldError> : null}
      {save.error && !listedTwice ? (
        <RequestError
          error={save.error}
          message={writeErrorMessage(save.error)}
        />
      ) : null}
      <div className="flex items-center gap-1.5">
        <Button size="sm" disabled={!isDirty || pending}>
          {pending ? copy.saving : copy.save}
        </Button>
        <Tip text={copy.saveStartsScan} label={copy.save} />
      </div>
    </form>
  );
}

function UrlRows({ form, pending }: { form: SettingsForm; pending: boolean }) {
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: 'urls',
  });
  const errors = form.formState.errors.urls;
  return (
    <div className="flex flex-col gap-2">
      {fields.length === 0 ? (
        <p className="text-muted-foreground">{copy.noUrls}</p>
      ) : null}
      {fields.map((row, index) => {
        const invalid = Boolean(errors?.[index]?.url);
        const errorId = `readiness-url-${String(index)}-error`;
        return (
          <div key={row.id} className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Controller
                control={form.control}
                name={`urls.${index}.kind`}
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={pending}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-24"
                      aria-label={copy.kindLabel(index + 1)}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AGENT_READINESS_URL_KINDS.map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {copy.kinds[kind]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <Input
                type="url"
                controlSize="compact"
                className="min-w-0 flex-1"
                aria-label={copy.urlLabel(index + 1)}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
                disabled={pending}
                {...form.register(`urls.${index}.url`)}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={copy.remove(index + 1)}
                disabled={pending}
                onClick={() => remove(index)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            {invalid ? (
              <FieldError id={errorId}>{copy.invalidUrl}</FieldError>
            ) : null}
          </div>
        );
      })}
      {errors?.root || errors?.message ? (
        <FieldError>{copy.tooMany(AGENT_READINESS_URL_LIMIT)}</FieldError>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="self-start"
        disabled={pending}
        onClick={() => append({ kind: 'docs', url: '' })}
      >
        <Plus aria-hidden="true" />
        {copy.add}
      </Button>
    </div>
  );
}
