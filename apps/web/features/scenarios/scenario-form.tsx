'use client';
import { useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  scenarioWriteRequestSchema,
  type Scenario,
  type ScenarioOptions,
  type ScenarioWriteRequest,
  type Tag,
  type Topic,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogKeyHint,
} from '@agentrail/ui/components/dialog';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { useAllTopics } from '../../api/topics/queries';
import { useAllTags } from '../../api/tags/queries';
import { useScenario, useScenarioOptions } from '../../api/scenarios/queries';
import {
  useCreateScenario,
  useScenarioCreateState,
  useUpdateScenario,
} from '../../api/scenarios/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { ScenarioFields } from './scenario-fields';
import { scenarioCopy as copy } from './copy';

/** Where a new ask belongs when it is added from a workflow. */
export interface AskTarget {
  readonly productKey: string;
  readonly workflowId: string;
  readonly initialAsk?: string | undefined;
}

function defaults(
  scenario: Scenario | undefined,
  target?: AskTarget,
  fallback?: {
    readonly productKey?: string;
    readonly topicId?: string;
  },
): ScenarioWriteRequest {
  if (!scenario)
    return {
      productKey: target?.productKey ?? fallback?.productKey ?? '',
      workflowId: target?.workflowId ?? null,
      topicId: fallback?.topicId ?? '',
      kind: 'named',
      competitorKey: null,
      ask: target?.initialAsk ?? '',
      persona: null,
      judgeInstructions: null,
      heldOut: false,
      surface: null,
      starterMode: 'auto',
      starterRepositoryId: null,
      browser: true,
      tagIds: [],
      agentModelIds: [],
    };
  return {
    productKey: scenario.productKey,
    workflowId: scenario.workflowId,
    topicId: scenario.topicId,
    kind: scenario.kind,
    competitorKey: scenario.competitorKey,
    ask: scenario.currentVersion.ask,
    persona: scenario.currentVersion.persona,
    judgeInstructions: scenario.currentVersion.judgeInstructions,
    heldOut: scenario.heldOut,
    surface:
      scenario.workflowId === null &&
      scenario.surface !== null &&
      scenario.surface !== 'any'
        ? scenario.surface
        : null,
    starterMode: scenario.starterMode,
    starterRepositoryId: scenario.starterRepositoryId,
    browser: scenario.browser,
    tagIds: scenario.tagIds,
    agentModelIds: scenario.agentModelIds,
  };
}
export function ScenarioForm({
  open = true,
  scenarioId,
  target,
  onClose,
  onCreated,
}: {
  open?: boolean;
  scenarioId: string | undefined;
  /** For a new ask added from a workflow: its product and workflow, preset. */
  target?: AskTarget;
  onClose: () => void;
  onCreated?: (() => void) | undefined;
}) {
  const query = useScenario(scenarioId ?? '');
  if (scenarioId !== undefined && !query.data)
    return (
      <Dialog
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{copy.edit}</DialogTitle>
          </DialogHeader>
          {query.error ? (
            <RequestError
              error={query.error}
              retry={() => void query.refetch()}
            />
          ) : (
            <LoadingSkeleton presentation="form" label={copy.loading} />
          )}
        </DialogContent>
      </Dialog>
    );
  return (
    <LoadedScenarioForm
      open={open}
      scenario={query.data}
      {...(target ? { target } : {})}
      onClose={onClose}
      onCreated={onCreated}
      readError={query.error}
      retryRead={() => void query.refetch()}
    />
  );
}
function LoadedScenarioForm({
  open,
  scenario,
  target,
  onClose,
  onCreated,
  readError,
  retryRead,
}: {
  open: boolean;
  scenario: Scenario | undefined;
  target?: AskTarget;
  onClose: () => void;
  onCreated?: (() => void) | undefined;
  readError: unknown;
  retryRead: () => void;
}) {
  const options = useScenarioOptions();
  const topics = useAllTopics();
  const tags = useAllTags();
  const create = useCreateScenario();
  const retainedCreate = useScenarioCreateState();
  const update = useUpdateScenario();
  const pending =
    (scenario ? update : create).isPending ||
    (!scenario && retainedCreate.pending);
  const failure = [options.error, topics.error, tags.error].find(
    (error) => error !== null,
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-3xl"
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>{scenario ? copy.edit : copy.add}</DialogTitle>
        </DialogHeader>
        {readError ? (
          <RequestError error={readError} retry={retryRead} />
        ) : null}
        {failure ? (
          <RequestError
            error={failure}
            retry={() => {
              void options.refetch();
              void topics.refetch();
              void tags.refetch();
            }}
          />
        ) : null}
        {!options.data || !topics.data || !tags.data ? (
          failure ? null : (
            <LoadingSkeleton presentation="form" label={copy.loading} />
          )
        ) : (
          <ScenarioFormBody
            scenario={scenario}
            {...(target ? { target } : {})}
            options={options.data}
            topics={topics.data}
            tags={tags.data}
            create={create}
            retainedCreate={retainedCreate}
            update={update}
            onClose={onClose}
            onCreated={onCreated}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ScenarioFormBody({
  scenario,
  target,
  options,
  topics,
  tags,
  create,
  retainedCreate,
  update,
  onClose,
  onCreated,
}: {
  scenario: Scenario | undefined;
  target?: AskTarget;
  options: ScenarioOptions;
  topics: readonly Topic[];
  tags: readonly Tag[];
  create: ReturnType<typeof useCreateScenario>;
  retainedCreate: ReturnType<typeof useScenarioCreateState>;
  update: ReturnType<typeof useUpdateScenario>;
  onClose: () => void;
  onCreated?: (() => void) | undefined;
}) {
  const write = scenario ? update : create;
  const base = useRef(
    scenario
      ? {
          id: scenario.id,
          versionId: scenario.currentVersion.id,
          state: defaults(scenario),
        }
      : undefined,
  );
  const targetProduct = target?.productKey;
  const targetWorkflow = target?.workflowId;
  const initialAsk = target?.initialAsk;
  const defaultProductKey = options.products[0]?.key;
  const defaultTopicId = generalTopic(topics);
  const initialFallback = fallbackOf(defaultProductKey, defaultTopicId);
  const form = useForm<ScenarioWriteRequest>({
    resolver: zodResolver(scenarioWriteRequestSchema),
    defaultValues: defaults(scenario, target, initialFallback),
  });
  const {
    reset,
    formState: { isDirty },
  } = form;
  const pending = write.isPending || (!scenario && retainedCreate.pending);
  const writeError =
    write.error ?? (!scenario ? retainedCreate.error : undefined);
  const locked = isUnconfirmedCreate(!scenario, writeError);
  const fieldsDisabled = pending || locked;
  useEffect(() => {
    if (!isDirty && !pending && !locked) {
      reset(
        defaults(
          scenario,
          targetProduct !== undefined && targetWorkflow !== undefined
            ? {
                productKey: targetProduct,
                workflowId: targetWorkflow,
                initialAsk,
              }
            : undefined,
          fallbackOf(defaultProductKey, defaultTopicId),
        ),
      );
      base.current = scenario
        ? {
            id: scenario.id,
            versionId: scenario.currentVersion.id,
            state: defaults(scenario),
          }
        : undefined;
    }
  }, [
    scenario,
    isDirty,
    pending,
    locked,
    reset,
    targetProduct,
    targetWorkflow,
    initialAsk,
    defaultProductKey,
    defaultTopicId,
  ]);
  const submit = (input: ScenarioWriteRequest) => {
    if (fieldsDisabled) return;
    const savedBase = base.current;
    if (savedBase)
      update.mutate(
        {
          id: savedBase.id,
          input: {
            ...input,
            baseVersionId: savedBase.versionId,
            baseState: savedBase.state,
          },
        },
        { onSuccess: onClose },
      );
    else
      create.mutate(input, {
        onSuccess: () => {
          onCreated?.();
          onClose();
        },
      });
  };
  return (
    <form
      className="flex min-h-0 flex-col gap-4"
      noValidate
      onSubmit={(event) => void form.handleSubmit(submit)(event)}
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
        <ScenarioFields
          form={form}
          options={options}
          topics={topics}
          tags={tags}
          fieldsDisabled={fieldsDisabled}
        />
        {writeError ? (
          <RequestError
            error={writeError}
            message={writeErrorMessage(writeError, !scenario)}
          />
        ) : null}
      </div>
      <DialogFooter className="shrink-0 border-t pt-4">
        <Button
          type="button"
          variant="secondary"
          disabled={pending}
          onClick={onClose}
        >
          {copy.cancel}
          <DialogKeyHint action="close" />
        </Button>
        <Button disabled={fieldsDisabled}>
          {pending ? copy.saving : copy.save}
          <DialogKeyHint action="submit" />
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A new scenario's topic: the workspace's "General" topic, else its first. */
function generalTopic(topics: readonly Topic[]) {
  return (
    topics.find((t) => t.name.trim().toLowerCase() === 'general')?.id ??
    topics[0]?.id
  );
}

/** What a new scenario starts on when nothing else names its product or topic. */
function fallbackOf(
  productKey: string | undefined,
  topicId: string | undefined,
) {
  return {
    ...(productKey === undefined ? {} : { productKey }),
    ...(topicId === undefined ? {} : { topicId }),
  };
}
