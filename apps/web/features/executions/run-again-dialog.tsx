'use client';
import { useState } from 'react';
import Link from 'next/link';
import type { ScenarioOptions } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { ApiError } from '../../api/errors';
import { useExecutionQuota } from '../../api/execution-quota/queries';
import { useScenario, useScenarioOptions } from '../../api/scenarios/queries';
import { useRunScenarioMutation } from '../../api/simulations/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  readFailure,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import {
  QuotaOfferAction,
  quotaOfferOf,
  type QuotaOffer,
} from '../execution-quota/quota-offer';
import { runAgainCopy as copy } from './copy';
import { agentLabel } from './format';

/**
 * Run again from a run's page: one new run of the scenario as it is now, on
 * an agent and model it runs on now, preset to this run's when it is still
 * one of them. The original run is untouched. The API checks the scenario
 * and the model again on submit; a refusal is its own sentence.
 */
export function RunAgainDialog({
  scenarioId,
  agentModelId,
  close,
}: {
  scenarioId: string;
  /** The run's own agent and model. */
  agentModelId: string;
  close: () => void;
}) {
  const scenario = useScenario(scenarioId);
  const options = useScenarioOptions();
  const run = useRunScenarioMutation(scenarioId);
  // The pairs this scenario runs on now, as the route requires.
  const linked = (scenario.data?.agentModelIds ?? []).flatMap((id) => {
    const pair = options.data?.agentModels.find((item) => item.id === id);
    return pair ? [pair] : [];
  });
  const [picked, setPicked] = useState<string>();
  const chosen =
    picked ?? linked.find(({ id }) => id === agentModelId)?.id ?? linked[0]?.id;
  const started = run.data?.runs[0];
  // A lost answer may still have started a run, and the route takes no
  // idempotency key: the dialog stops offering Run.
  const unconfirmed = isUnconfirmedCreate(true, run.error);
  const offer = useQuotaRefusalOffer(run.error);
  const nameOf = (pair: { agent: string; model: string }) =>
    `${agentLabel(pair.agent)} · ${pair.model}`;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !run.isPending) close();
      }}
    >
      <DialogContent presentation="focused" showCloseButton={!run.isPending}>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.counts}</DialogDescription>
        </DialogHeader>
        {started ? (
          <p className="text-sm">{copy.started(nameOf(started))}</p>
        ) : (
          <PairChoice
            scenario={scenario}
            options={options}
            pairs={linked}
            chosen={chosen}
            disabled={run.isPending || unconfirmed}
            onChoose={setPicked}
            nameOf={nameOf}
          />
        )}
        {run.isError ? (
          <RequestError
            error={run.error}
            message={
              unconfirmed ? copy.unconfirmed : writeErrorMessage(run.error)
            }
          />
        ) : null}
        <RunAgainFooter
          offer={offer}
          startedId={started?.id}
          pending={run.isPending}
          blocked={chosen === undefined || unconfirmed}
          run={() => {
            if (chosen)
              run.mutate({ agentModelId: chosen, mcpSetting: 'found' });
          }}
          close={close}
        />
      </DialogContent>
    </Dialog>
  );
}

type Pair = ScenarioOptions['agentModels'][number];

/** The pairs the scenario runs on now, once the scenario and its options are read. */
function PairChoice({
  scenario,
  options,
  pairs,
  chosen,
  disabled,
  onChoose,
  nameOf,
}: {
  scenario: ReturnType<typeof useScenario>;
  options: ReturnType<typeof useScenarioOptions>;
  pairs: readonly Pair[];
  chosen: string | undefined;
  disabled: boolean;
  onChoose: (id: string) => void;
  nameOf: (pair: Pair) => string;
}) {
  const readError = scenario.error ?? options.error;
  if (readError)
    return (
      <RequestError
        error={readError}
        message={readFailure(readError, copy.unavailable)}
        retry={() => {
          void scenario.refetch();
          void options.refetch();
        }}
      />
    );
  if (scenario.isPending || options.isPending)
    return <LoadingSkeleton presentation="form" label={copy.loading} />;
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-muted-foreground">
        {copy.agentModel}
      </span>
      {pairs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.noModels}</p>
      ) : (
        <Select
          value={chosen ?? ''}
          onValueChange={onChoose}
          disabled={disabled}
        >
          <SelectTrigger aria-label={copy.agentModel} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {pairs.map((pair) => (
                <SelectItem key={pair.id} value={pair.id}>
                  {nameOf(pair)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

function RunAgainFooter({
  offer,
  startedId,
  pending,
  blocked,
  run,
  close,
}: {
  offer: QuotaOffer | null;
  /** The new run, once it started. */
  startedId: string | undefined;
  pending: boolean;
  blocked: boolean;
  run: () => void;
  close: () => void;
}) {
  return (
    <DialogFooter>
      {offer === null ? null : (
        <QuotaOfferAction offer={offer} variant="secondary" />
      )}
      {startedId !== undefined ? (
        <>
          <Button asChild size="sm" variant="secondary">
            <Link href={routes.execution(startedId)}>{copy.openRun}</Link>
          </Button>
          <Button type="button" size="sm" onClick={close}>
            {copy.close}
            <DialogKeyHint action="submit" />
          </Button>
        </>
      ) : (
        <>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={close}
          >
            {copy.cancel}
            <DialogKeyHint action="close" />
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={pending || blocked}
            onClick={run}
          >
            {pending ? copy.starting : copy.run}
            <DialogKeyHint action="submit" />
          </Button>
        </>
      )}
    </DialogFooter>
  );
}

// The month's runs are used up: the refusal is the API's sentence, and the
// plan's way to more runs follows it (a card on Free, else a booking link).
function useQuotaRefusalOffer(error: unknown) {
  const { role } = useOrganization();
  const quota = useExecutionQuota();
  const refused =
    error instanceof ApiError && error.code === 'EXECUTION_QUOTA_EXCEEDED';
  return refused && quota.data
    ? quotaOfferOf(quota.data, role === 'admin')
    : null;
}
