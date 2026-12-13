'use client';

import { useState } from 'react';
import { Tag as TagIcon } from 'lucide-react';
import { tagCreateRequestSchema, type Tag } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { Input } from '@agentrail/ui/components/input';
import { Kbd, SubmitKbd } from '@agentrail/ui/components/kbd';
import { toast } from '@agentrail/ui/components/sonner';
import { ApiError } from '../../api/errors';
import {
  useCreateTagMutation,
  useUpdateTagMutation,
} from '../../api/tags/mutations';
import { apiCopy } from '../../copy/api';
import { isUnconfirmedCreate } from '../../lib/api-error-message';
import { tagCopy as copy } from './copy';
import {
  composeTagName,
  dialogGroups,
  matchingGroup,
  sameTag,
  splitTagName,
} from './model';
import { TagChip } from './tag-chip';
import { swatchFor, tagSwatches, tagTone, type TagSwatch } from './tag-tone';

function nameError(name: string) {
  if (name.trim().length === 0) return copy.nameRequired;
  const parsed = tagCreateRequestSchema.safeParse({ name });
  if (parsed.success) return undefined;
  const code = parsed.error.issues[0]?.code;
  if (code === 'too_big') return copy.nameTooLong;
  if (code === 'too_small') return copy.nameRequired;
  return copy.nameStart;
}

function initialGroup(tag: Tag | undefined, groups: readonly string[]) {
  if (tag) return splitTagName(tag.name).group ?? '';
  return (
    groups.find((group) => group.toLowerCase() === 'stage') ?? groups[0] ?? ''
  );
}

function focusRestorer(restoreFocus: (() => void) | undefined) {
  if (!restoreFocus) return {};
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      restoreFocus();
    },
  };
}

export function TagDialog({
  open = true,
  tag,
  tags,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  tag: Tag | undefined;
  tags: readonly Tag[];
  onClose: () => void;
  restoreFocus?: () => void;
}) {
  const groups = dialogGroups(tags.map((item) => item.name));
  const create = useCreateTagMutation();
  const update = useUpdateTagMutation();
  const write = tag ? update : create;
  const pending = write.isPending;
  const createLocked = isUnconfirmedCreate(!tag, create.error);
  const [pickedGroup, setPickedGroup] = useState(() =>
    initialGroup(tag, groups),
  );
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroup, setNewGroup] = useState('');
  const [label, setLabel] = useState(() =>
    tag ? splitTagName(tag.name).label : '',
  );
  const [swatch, setSwatch] = useState<TagSwatch>(() =>
    tag ? swatchFor(tagTone(tag.slug)) : 'added-0',
  );
  const [labelError, setLabelError] = useState<string>();

  const draft = tagDraft({
    tag,
    groups,
    creatingGroup,
    newGroup,
    pickedGroup,
    label,
  });
  const saveError = failedSave(write.error);

  function selectGroup(group: string) {
    setCreatingGroup(false);
    setNewGroup('');
    setPickedGroup(group);
  }

  function submit() {
    const problem = labelProblem(draft.composed, label, tags, tag?.id);
    if (draft.groupInvalid || problem !== undefined) {
      if (problem !== undefined) setLabelError(problem);
      return;
    }
    setLabelError(undefined);
    const input = { name: draft.composed };
    void (
      tag
        ? update.mutateAsync({ tagId: tag.id, input })
        : create.mutateAsync(input)
    ).then(
      () => {
        toast.success(copy.saved);
        onClose();
      },
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'TAG_NAME_TAKEN') {
          setLabelError(copy.alreadyExists(draft.composed));
        }
      },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!pending}
        className="[&_[data-slot=dialog-header]]:gap-2.5"
        {...focusRestorer(restoreFocus)}
      >
        <DialogHeader>
          <span className="flex size-10 items-center justify-center rounded-md bg-[var(--color-bg-soft)]">
            <TagIcon
              aria-hidden="true"
              className="size-4 text-[var(--color-text-tertiary)]"
            />
          </span>
          <DialogTitle>{tag ? copy.editTitle : copy.createTitle}</DialogTitle>
          <DialogDescription>{copy.formHint}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FieldGroup className="gap-4">
            <GroupField
              groups={groups}
              pickedGroup={pickedGroup}
              creatingGroup={creatingGroup}
              newGroup={newGroup}
              error={draft.groupError}
              disabled={pending}
              onPick={selectGroup}
              onStartNew={() => setCreatingGroup(true)}
              onNewGroup={setNewGroup}
            />
            <NameField
              label={label}
              error={labelError}
              disabled={pending}
              onChange={(value) => {
                setLabel(value);
                setLabelError(undefined);
              }}
            />
            <ColourField
              swatch={swatch}
              disabled={pending}
              onSelect={setSwatch}
            />
          </FieldGroup>
          <TagPreview swatch={swatch} group={draft.group} label={label} />
          {saveError ? (
            <Alert variant="error">
              <AlertDescription>
                {copy.saveFailed(
                  draft.composed.length > 0
                    ? draft.composed
                    : fallbackName(tag),
                )}
              </AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              {copy.cancel}
              <Kbd>Esc</Kbd>
            </Button>
            <Button
              disabled={cannotSave({
                pending,
                createLocked,
                groupInvalid: draft.groupInvalid,
                label,
                editing: tag !== undefined,
                dirty: draft.dirty,
              })}
            >
              {saveButtonLabel(pending, saveError, tag !== undefined)}
              {pending ? null : <SubmitKbd />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function tagDraft({
  tag,
  groups,
  creatingGroup,
  newGroup,
  pickedGroup,
  label,
}: {
  tag: Tag | undefined;
  groups: readonly string[];
  creatingGroup: boolean;
  newGroup: string;
  pickedGroup: string;
  label: string;
}) {
  const clash = creatingGroup ? matchingGroup(newGroup, groups) : undefined;
  const group = creatingGroup ? newGroup.trim() : pickedGroup;
  const composed =
    group.length > 0 && label.trim().length > 0
      ? composeTagName(group, label)
      : '';
  return {
    group,
    composed,
    groupError: clash === undefined ? undefined : copy.groupExists(clash),
    groupInvalid: group.length === 0 || clash !== undefined,
    dirty: tag === undefined || composed !== tag.name,
  };
}

function failedSave(error: unknown) {
  if (error === null) return false;
  return !(error instanceof ApiError && error.code === 'TAG_NAME_TAKEN');
}

function labelProblem(
  composed: string,
  label: string,
  tags: readonly Tag[],
  exceptId: string | undefined,
) {
  if (label.trim().length === 0) return copy.nameRequired;
  if (composed.length === 0) return undefined;
  const problem = nameError(composed);
  if (problem !== undefined) return problem;
  if (sameTag(composed, tags, exceptId)) return copy.alreadyExists(composed);
  return undefined;
}

function cannotSave({
  pending,
  createLocked,
  groupInvalid,
  label,
  editing,
  dirty,
}: {
  pending: boolean;
  createLocked: boolean;
  groupInvalid: boolean;
  label: string;
  editing: boolean;
  dirty: boolean;
}) {
  if (pending || createLocked || groupInvalid) return true;
  if (label.trim().length === 0) return true;
  return editing && !dirty;
}

function saveButtonLabel(pending: boolean, failed: boolean, editing: boolean) {
  if (pending) return copy.saving;
  if (failed) return apiCopy.retry;
  return editing ? copy.save : copy.create;
}

function fallbackName(tag: Tag | undefined) {
  return tag?.name ?? copy.createTitle;
}

function GroupField({
  groups,
  pickedGroup,
  creatingGroup,
  newGroup,
  error,
  disabled,
  onPick,
  onStartNew,
  onNewGroup,
}: {
  groups: readonly string[];
  pickedGroup: string;
  creatingGroup: boolean;
  newGroup: string;
  error: string | undefined;
  disabled: boolean;
  onPick: (group: string) => void;
  onStartNew: () => void;
  onNewGroup: (value: string) => void;
}) {
  return (
    <Field data-invalid={error !== undefined}>
      <FieldLabel>{copy.group}</FieldLabel>
      <div className="flex flex-wrap items-center gap-1.5">
        {groups.map((group) => (
          <GroupChoice
            key={group}
            group={group}
            selected={!creatingGroup && pickedGroup === group}
            disabled={disabled}
            onPick={onPick}
          />
        ))}
        {creatingGroup ? (
          <Input
            aria-label={copy.newGroupLabel}
            value={newGroup}
            disabled={disabled}
            autoFocus
            controlSize="compact"
            className="h-7 w-32 text-xs"
            aria-invalid={error !== undefined}
            onChange={(event) => onNewGroup(event.target.value)}
          />
        ) : (
          <Button
            type="button"
            variant="outline"
            size="compact"
            disabled={disabled}
            onClick={onStartNew}
          >
            {copy.newGroup}
          </Button>
        )}
      </div>
      {error !== undefined ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}

function GroupChoice({
  group,
  selected,
  disabled,
  onPick,
}: {
  group: string;
  selected: boolean;
  disabled: boolean;
  onPick: (group: string) => void;
}) {
  return (
    <FilterChip
      pressed={selected}
      disabled={disabled}
      onPressedChange={() => onPick(group)}
    >
      {group}
    </FilterChip>
  );
}

function NameField({
  label,
  error,
  disabled,
  onChange,
}: {
  label: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field data-invalid={error !== undefined}>
      <FieldLabel htmlFor="tag-name">{copy.name}</FieldLabel>
      <Input
        id="tag-name"
        value={label}
        autoComplete="off"
        placeholder={copy.namePlaceholder}
        disabled={disabled}
        aria-invalid={error !== undefined}
        aria-describedby={error !== undefined ? 'tag-name-error' : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error !== undefined ? (
        <FieldError id="tag-name-error">{error}</FieldError>
      ) : null}
    </Field>
  );
}

function ColourField({
  swatch,
  disabled,
  onSelect,
}: {
  swatch: TagSwatch;
  disabled: boolean;
  onSelect: (swatch: TagSwatch) => void;
}) {
  return (
    <Field>
      <FieldLabel id="tag-colour">{copy.colour}</FieldLabel>
      <div
        role="group"
        aria-labelledby="tag-colour"
        className="flex flex-wrap gap-2"
      >
        {tagSwatches.map((tone) => (
          <ColourSwatch
            key={tone}
            tone={tone}
            selected={swatch === tone}
            disabled={disabled}
            onSelect={() => onSelect(tone)}
          />
        ))}
      </div>
    </Field>
  );
}

function TagPreview({
  swatch,
  group,
  label,
}: {
  swatch: TagSwatch;
  group: string;
  label: string;
}) {
  return (
    <div className="flex h-[52px] items-center gap-3 rounded-md bg-[var(--color-bg-surface-2)] px-3">
      <span className="text-xs text-[var(--color-text-tertiary)]">
        {copy.preview}
      </span>
      <TagChip
        preview
        tone={swatch}
        group={group.length > 0 ? group : copy.previewGroup}
        label={label.trim().length > 0 ? label.trim() : copy.previewName}
      />
    </div>
  );
}

function ColourSwatch({
  tone,
  selected,
  disabled,
  onSelect,
}: {
  tone: TagSwatch;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={copy.colours[tone]}
      disabled={disabled}
      onClick={onSelect}
      className="relative size-7"
    >
      {selected ? (
        <span
          aria-hidden="true"
          className="absolute -inset-1 rounded-lg border-2 border-[var(--color-text-tertiary)]"
        />
      ) : null}
      <span
        aria-hidden="true"
        data-tag-tone={tone}
        className="absolute inset-0 rounded-md border border-[var(--tag-line)] bg-[var(--tag-bg)]"
      />
    </button>
  );
}
