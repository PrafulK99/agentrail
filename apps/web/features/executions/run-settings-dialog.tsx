'use client';
import { useEffect, useRef } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  SIMULATION_CADENCES,
  simulationSettingsResponseSchema,
  type SimulationSettingsResponse,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { FieldError } from '@agentrail/ui/components/field';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { NumberStepper } from '@agentrail/ui/components/number-stepper';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { toast } from '@agentrail/ui/components/sonner';
import { useSaveSimulationSettingsMutation } from '../../api/simulations/mutations';
import { useSimulationSettings } from '../../api/simulations/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { settingsCopy as copy, settingsRunCount } from './copy';
import { changedSettings } from './settings';

/**
 * The run settings, in the dialog from Workflows and Executions (and from
 * `/executions/settings`, which opens Executions with it). The estimate is
 * scenarios × agents × samples, shown only when Workflows passes its counts.
 * There is no stored price. A Member reads the same values.
 */
export function RunSettingsDialog({
  open,
  onOpenChange,
  prompts = 0,
  agents = 0,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prompts?: number;
  agents?: number;
}) {
  if (!open) return null;
  return (
    <OpenRunSettings
      prompts={prompts}
      agents={agents}
      onClose={() => onOpenChange(false)}
    />
  );
}

function OpenRunSettings({
  prompts,
  agents,
  onClose,
}: {
  prompts: number;
  agents: number;
  onClose: () => void;
}) {
  const { role } = useOrganization();
  const query = useSimulationSettings();
  const settings = query.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        className="sm:max-w-[462px]"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
        </DialogHeader>
        {query.isError ? (
          <RequestError
            error={query.error}
            message={readFailure(query.error, copy.unavailable)}
            retry={() => void query.refetch()}
          />
        ) : null}
        {!settings && query.isPending ? (
          <LoadingSkeleton label={copy.loading} presentation="form" />
        ) : null}
        {settings ? (
          role === 'admin' ? (
            <SettingsDialogForm
              settings={settings}
              prompts={prompts}
              agents={agents}
              onClose={onClose}
            />
          ) : (
            <SettingsDialogRead
              settings={settings}
              prompts={prompts}
              agents={agents}
              onClose={onClose}
            />
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SettingsDialogForm({
  settings,
  prompts,
  agents,
  onClose,
}: {
  settings: SimulationSettingsResponse;
  prompts: number;
  agents: number;
  onClose: () => void;
}) {
  const { form, save, pending, isDirty, errors, submit } =
    useRunSettingsForm(settings);
  const samples = useWatch({ control: form.control, name: 'samples' });
  const cadence = useWatch({ control: form.control, name: 'cadence' });
  const shownSamples = Number.isFinite(samples) ? samples : settings.samples;

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => void form.handleSubmit(submit)(event)}
    >
      <div className="flex flex-col gap-[18px]">
        <CadenceField
          value={cadence}
          disabled={pending}
          onChange={(next) =>
            form.setValue('cadence', next, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
        />
        <SamplesField
          samples={shownSamples}
          disabled={pending}
          invalid={Boolean(errors.samples)}
          onChange={(next) =>
            form.setValue('samples', next, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
        />
        <RunCount
          prompts={prompts}
          agents={agents}
          samples={shownSamples}
          cadence={cadence}
        />
      </div>
      {save.error ? (
        <RequestError
          error={save.error}
          message={writeErrorMessage(save.error)}
        />
      ) : null}
      <DialogFooter className="sm:items-center sm:justify-between">
        <p className="text-[13px] text-muted-foreground">
          {copy.appliesFromNextRun}
        </p>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={onClose}
          >
            {copy.cancel}
            <DialogKeyHint action="close" />
          </Button>
          <Button disabled={!isDirty || pending || Boolean(errors.samples)}>
            {pending ? copy.saving : copy.save}
            <DialogKeyHint action="submit" />
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

function SettingsDialogRead({
  settings,
  prompts,
  agents,
  onClose,
}: {
  settings: SimulationSettingsResponse;
  prompts: number;
  agents: number;
  onClose: () => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-[18px]">
        <p className="text-[13px] text-muted-foreground">{copy.readOnly}</p>
        <CadenceField value={settings.cadence} disabled />
        <SamplesField samples={settings.samples} disabled invalid={false} />
        <RunCount
          prompts={prompts}
          agents={agents}
          samples={settings.samples}
          cadence={settings.cadence}
        />
      </div>
      <DialogFooter className="sm:justify-end">
        <Button type="button" variant="secondary" onClick={onClose}>
          {copy.cancel}
          <DialogKeyHint action="close" />
        </Button>
      </DialogFooter>
    </>
  );
}

function CadenceField({
  value,
  disabled,
  onChange,
}: {
  value: SimulationSettingsResponse['cadence'];
  disabled: boolean;
  onChange?: (value: SimulationSettingsResponse['cadence']) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-1 text-sm font-medium">
        {copy.cadence}
        <InfoTip label={copy.aboutCadence}>
          {copy.cadenceDialogHints[value]}
        </InfoTip>
      </span>
      <SegmentedControl
        value={value}
        disabled={disabled}
        aria-label={copy.cadence}
        onValueChange={(next) => {
          if (!onChange || (next !== 'daily' && next !== 'weekly')) return;
          onChange(next);
        }}
        className="grid h-10 w-full grid-cols-2 gap-0 rounded-md bg-[var(--color-bg-surface-2)] p-[3px]"
      >
        {SIMULATION_CADENCES.map((cadence) => (
          <SegmentedControlItem
            key={cadence}
            value={cadence}
            className="h-full w-full justify-center rounded-md border-transparent bg-transparent px-0 text-sm font-medium text-[var(--color-text-secondary)] data-[state=on]:border-transparent data-[state=on]:bg-[var(--color-bg-canvas)] data-[state=on]:text-[var(--color-text-primary)] data-[state=on]:shadow-[var(--shadow-segment)]"
          >
            {copy.cadences[cadence]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

function SamplesField({
  samples,
  disabled,
  invalid,
  onChange,
}: {
  samples: number;
  disabled: boolean;
  invalid: boolean;
  onChange?: (samples: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <label
        htmlFor="run-settings-samples"
        className="flex items-center gap-1 text-sm font-medium"
      >
        {copy.samplesPerAgent}
        <InfoTip label={copy.aboutSamples}>{copy.samplesDialogHint}</InfoTip>
      </label>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <NumberStepper
          id="run-settings-samples"
          value={samples}
          min={1}
          size="md"
          disabled={disabled}
          readOnly={onChange === undefined}
          decreaseLabel={copy.decreaseSamples}
          increaseLabel={copy.increaseSamples}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'samples-error' : undefined}
          onValueChange={(next) => onChange?.(next)}
        />
        {invalid ? (
          <FieldError id="samples-error">{copy.invalidSamples}</FieldError>
        ) : null}
      </div>
    </div>
  );
}

function RunCount({
  prompts,
  agents,
  samples,
  cadence,
}: {
  prompts: number;
  agents: number;
  samples: number;
  cadence: SimulationSettingsResponse['cadence'];
}) {
  if (prompts <= 0 || agents <= 0 || !Number.isFinite(samples)) return null;
  return (
    <p className="rounded-md bg-[var(--color-bg-surface-2)] px-3.5 py-3 text-sm font-semibold">
      {settingsRunCount(prompts, agents, samples, cadence)}
    </p>
  );
}

// Only the fields changed are sent; the API refuses what the contract allows
// but it does not, in its own words. A repeat after a lost answer sends the
// same change again.
export function useRunSettingsForm(settings: SimulationSettingsResponse) {
  const save = useSaveSimulationSettingsMutation();
  const form = useForm<SimulationSettingsResponse>({
    resolver: zodResolver(simulationSettingsResponseSchema),
    defaultValues: settings,
  });
  const {
    reset,
    formState: { isDirty, errors },
  } = form;
  const pending = save.isPending;
  const baseline = useRef(settings);

  // Refreshed settings update an untouched form without discarding input.
  useEffect(() => {
    if (isDirty || pending) return;
    baseline.current = settings;
    reset(settings);
  }, [settings, isDirty, pending, reset]);

  function submit(values: SimulationSettingsResponse) {
    save.mutate(changedSettings(values, baseline.current), {
      onSuccess: (saved) => {
        baseline.current = saved;
        reset(saved);
        toast.success(copy.saved);
      },
    });
  }

  return { form, save, pending, isDirty, errors, submit };
}
