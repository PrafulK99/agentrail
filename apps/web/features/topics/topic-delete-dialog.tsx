'use client';

import { useState } from 'react';
import type { Topic, TopicChildrenOutcome } from '@agentrail/contracts';
import { Label } from '@agentrail/ui/components/label';
import {
  RadioGroup,
  RadioGroupItem,
} from '@agentrail/ui/components/radio-group';
import { toast } from '@agentrail/ui/components/sonner';
import { ApiError } from '../../api/errors';
import { useDeleteTopicMutation } from '../../api/topics/mutations';
import { useAllTopics } from '../../api/topics/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { topicCopy as copy } from './copy';
import { TopicSelect, TopicSelectSkeleton } from './topic-select';

type Outcome = TopicChildrenOutcome['action'];

const PROBLEM_ID = 'topic-delete-problem';
const TARGET_ID = 'topic-reassign-target';
const TARGET_HINT_ID = 'topic-reassign-hint';

// What the request carries for the topic's scenarios, or why it cannot be
// sent yet.
function childrenOutcome(
  mustChoose: boolean,
  outcome: Outcome | undefined,
  targetId: string | undefined,
):
  | { kind: 'ready'; children: TopicChildrenOutcome | undefined }
  | { kind: 'incomplete'; problem: string } {
  if (!mustChoose) return { kind: 'ready', children: undefined };
  if (outcome === 'delete')
    return { kind: 'ready', children: { action: 'delete' } };
  if (outcome === undefined)
    return { kind: 'incomplete', problem: copy.chooseOutcome };
  if (!targetId) return { kind: 'incomplete', problem: copy.chooseTarget };
  return {
    kind: 'ready',
    children: { action: 'reassign', toTopicId: targetId },
  };
}

function closeRestorer(restoreFocus: (() => void) | undefined) {
  return restoreFocus ? { restoreFocus } : {};
}

// The topic still has scenarios: the API names how many, and the delete
// waits for what happens to them.
function needsOutcome(error: unknown) {
  return (
    error instanceof ApiError &&
    error.code === 'TOPIC_CHILDREN_OUTCOME_REQUIRED'
  );
}

function refusal(error: unknown) {
  return error instanceof ApiError &&
    (error.code === 'TOPIC_CHILDREN_OUTCOME_REQUIRED' ||
      error.code === 'TOPIC_REASSIGNMENT_TARGET_INVALID' ||
      error.status === 404)
    ? error.message
    : undefined;
}

export function TopicDeleteDialog({
  open = true,
  topic,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  topic: Topic;
  onClose: () => void;
  restoreFocus?: () => void;
}) {
  // Every topic, not the pages loaded on screen: a target on a later page is
  // still a valid place to move them.
  const allTopics = useAllTopics();
  const remove = useDeleteTopicMutation();
  // Set once the API says the topic has scenarios; an empty topic deletes
  // with no choice to make.
  const [mustChoose, setMustChoose] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const [targetId, setTargetId] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const targets = allTopics.data?.filter(
    (candidate) => candidate.id !== topic.id,
  );

  function confirm() {
    const choice = childrenOutcome(mustChoose, outcome, targetId);
    if (choice.kind === 'incomplete') return setProblem(choice.problem);
    setProblem(undefined);
    // A failure stays on the mutation; a refusal is explained below.
    remove.mutate(
      { topicId: topic.id, children: choice.children },
      {
        onSuccess: () => {
          toast.success(copy.deleted);
          onClose();
        },
        onError: (error) => {
          if (needsOutcome(error)) setMustChoose(true);
        },
      },
    );
  }

  const refused = refusal(remove.error);
  const message = problem ?? refused;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={copy.removeTitle(topic.name)}
      description={copy.removeDescription}
      confirmLabel={copy.confirmRemove}
      pendingLabel={copy.removing}
      cancelLabel={copy.cancel}
      pending={remove.isPending}
      error={refused ? undefined : remove.error}
      onConfirm={confirm}
      {...closeRestorer(restoreFocus)}
    >
      <div className="flex flex-col gap-4 text-[13px]">
        {mustChoose ? (
          <OutcomeChoice
            outcome={outcome}
            onOutcome={(next) => {
              setOutcome(next);
              setProblem(undefined);
            }}
            targets={targets}
            targetsError={
              allTopics.isError && !allTopics.data ? allTopics.error : undefined
            }
            retryTargets={() => void allTopics.refetch()}
            targetId={targetId}
            onTarget={(next) => {
              setTargetId(next);
              setProblem(undefined);
            }}
            disabled={remove.isPending}
            outcomeMissing={problem === copy.chooseOutcome}
            targetMissing={problem === copy.chooseTarget}
          />
        ) : null}
        {message ? (
          <p id={PROBLEM_ID} role="alert" className="text-destructive">
            {message}
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

function OutcomeChoice({
  outcome,
  onOutcome,
  targets,
  targetsError,
  retryTargets,
  targetId,
  onTarget,
  disabled,
  outcomeMissing,
  targetMissing,
}: {
  outcome: Outcome | undefined;
  onOutcome: (outcome: Outcome) => void;
  // Undefined until every topic has been read.
  targets: readonly Topic[] | undefined;
  targetsError: unknown;
  retryTargets: () => void;
  targetId: string | undefined;
  onTarget: (targetId: string) => void;
  disabled: boolean;
  outcomeMissing: boolean;
  targetMissing: boolean;
}) {
  return (
    <RadioGroup
      aria-label={copy.outcome}
      aria-invalid={outcomeMissing}
      aria-describedby={outcomeMissing ? PROBLEM_ID : undefined}
      value={outcome ?? ''}
      disabled={disabled}
      onValueChange={(value) => {
        if (value === 'reassign' || value === 'delete') onOutcome(value);
      }}
    >
      <div className="flex flex-col gap-2">
        <Label className="font-medium">
          <RadioGroupItem
            value="reassign"
            disabled={!targets || targets.length === 0}
          />
          {copy.reassign}
        </Label>
        <ReassignTarget
          outcome={outcome}
          targets={targets}
          targetsError={targetsError}
          retryTargets={retryTargets}
          targetId={targetId}
          onTarget={onTarget}
          disabled={disabled}
          targetMissing={targetMissing}
        />
      </div>
      <Label className="font-medium">
        <RadioGroupItem value="delete" />
        {copy.deleteChildren}
      </Label>
    </RadioGroup>
  );
}

function ReassignTarget({
  outcome,
  targets,
  targetsError,
  retryTargets,
  targetId,
  onTarget,
  disabled,
  targetMissing,
}: {
  outcome: Outcome | undefined;
  targets: readonly Topic[] | undefined;
  targetsError: unknown;
  retryTargets: () => void;
  targetId: string | undefined;
  onTarget: (targetId: string) => void;
  disabled: boolean;
  targetMissing: boolean;
}) {
  if (!targets)
    return targetsError ? (
      <div className="pl-6">
        <RequestError
          error={targetsError}
          message={readFailure(targetsError, copy.topicsUnavailable)}
          retry={retryTargets}
        />
      </div>
    ) : (
      <div className="pl-6">
        <TopicSelectSkeleton />
      </div>
    );
  if (targets.length === 0)
    return (
      <p className="pl-6 text-xs text-muted-foreground">{copy.noOtherTopic}</p>
    );
  if (outcome !== 'reassign') return null;
  return (
    <div className="flex flex-col gap-2 pl-6">
      <p id={TARGET_HINT_ID} className="text-xs text-muted-foreground">
        {copy.reassignHint}
      </p>
      <Label htmlFor={TARGET_ID} className="text-xs">
        {copy.target}
      </Label>
      <TopicSelect
        id={TARGET_ID}
        topics={targets}
        value={targetId}
        onChange={(value) => {
          if (value) onTarget(value);
        }}
        allowNone={false}
        disabled={disabled}
        invalid={targetMissing}
        describedBy={targetMissing ? PROBLEM_ID : TARGET_HINT_ID}
      />
    </div>
  );
}
