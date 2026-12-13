'use client';

import { useState } from 'react';
import { KeyRound, TriangleAlert } from 'lucide-react';
import {
  API_KEY_PERMISSIONS,
  type ApiKeyCreatedResponse,
  type ApiKeyPermission,
} from '@agentrail/contracts';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { CheckboxOption } from '@agentrail/ui/components/checkbox-option';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { Kbd, SubmitKbd } from '@agentrail/ui/components/kbd';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { useCreateApiKeyMutation } from '../../api/api-keys/mutations';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { dateTime } from '../executions/format';
import { apiKeysCopy as copy } from './copy';
import {
  API_KEY_EXPIRY_PRESETS,
  API_KEY_NAME_MAX_LENGTH,
  API_KEY_PERMISSION_PRESETS,
  computeExpiresAt,
  isExpiryPreset,
  isPermissionPreset,
  matchingPermissionPreset,
  permissionsForPreset,
  togglePermission,
  validateApiKeyDraft,
  type ApiKeyDraftValidation,
  type ApiKeyExpiryPreset,
} from './model';

export function CreateApiKeyDialog({
  open = true,
  workspaceName,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  workspaceName: string;
  onClose: () => void;
  restoreFocus?: () => void;
}) {
  const create = useCreateApiKeyMutation();
  const [name, setName] = useState('');
  const [permissions, setPermissions] = useState<ApiKeyPermission[]>(() =>
    permissionsForPreset('read_only'),
  );
  const [expiry, setExpiry] = useState<ApiKeyExpiryPreset>('never');
  const [errors, setErrors] = useState<ApiKeyDraftValidation>({});
  const [created, setCreated] = useState<ApiKeyCreatedResponse>();

  const pending = create.isPending;
  const createLocked = isUnconfirmedCreate(true, create.error);
  const showingSecret = created !== undefined;

  function handleDone() {
    create.reset();
    setCreated(undefined);
    onClose();
  }

  function handleSubmit() {
    const validation = validateApiKeyDraft(name, permissions);
    if (validation.name !== undefined || validation.permissions !== undefined) {
      setErrors(validation);
      return;
    }
    setErrors({});
    const expiresAt = computeExpiresAt(expiry);
    void create
      .mutateAsync({
        name: name.trim(),
        permissions,
        ...(expiresAt !== null ? { expiresAt } : {}),
      })
      .then(
        (response) => {
          setCreated(response);
        },
        () => undefined,
      );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending && !showingSecret) {
          create.reset();
          onClose();
        }
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!pending && !showingSecret}
        className="sm:max-w-[540px]"
        {...(showingSecret
          ? {
              onEscapeKeyDown: (event: Event) => event.preventDefault(),
              onInteractOutside: (event: Event) => event.preventDefault(),
            }
          : {})}
        {...(restoreFocus
          ? {
              onCloseAutoFocus: (event: Event) => {
                event.preventDefault();
                restoreFocus();
              },
            }
          : {})}
      >
        {created ? (
          <SecretRevealView created={created} onDone={handleDone} />
        ) : (
          <CreateKeyFormView
            workspaceName={workspaceName}
            name={name}
            permissions={permissions}
            expiry={expiry}
            errors={errors}
            pending={pending}
            createLocked={createLocked}
            error={create.error}
            onNameChange={(next) => {
              setName(next);
              if (errors.name !== undefined) {
                setErrors((prev) =>
                  prev.permissions !== undefined
                    ? { permissions: prev.permissions }
                    : {},
                );
              }
            }}
            onPresetChange={(preset) => {
              setPermissions(permissionsForPreset(preset));
              if (errors.permissions !== undefined) {
                setErrors((prev) =>
                  prev.name !== undefined ? { name: prev.name } : {},
                );
              }
            }}
            onTogglePermission={(permission, checked) => {
              setPermissions((prev) =>
                togglePermission(prev, permission, checked),
              );
              if (errors.permissions !== undefined) {
                setErrors((prev) =>
                  prev.name !== undefined ? { name: prev.name } : {},
                );
              }
            }}
            onExpiryChange={setExpiry}
            onCancel={() => {
              create.reset();
              onClose();
            }}
            onSubmit={handleSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateKeyFormView({
  workspaceName,
  name,
  permissions,
  expiry,
  errors,
  pending,
  createLocked,
  error,
  onNameChange,
  onPresetChange,
  onTogglePermission,
  onExpiryChange,
  onCancel,
  onSubmit,
}: {
  workspaceName: string;
  name: string;
  permissions: readonly ApiKeyPermission[];
  expiry: ApiKeyExpiryPreset;
  errors: ApiKeyDraftValidation;
  pending: boolean;
  createLocked: boolean;
  error: unknown;
  onNameChange: (value: string) => void;
  onPresetChange: (preset: (typeof API_KEY_PERMISSION_PRESETS)[number]) => void;
  onTogglePermission: (permission: ApiKeyPermission, checked: boolean) => void;
  onExpiryChange: (expiry: ApiKeyExpiryPreset) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const activePreset = matchingPermissionPreset(permissions);
  const selected = new Set(permissions);
  const nameErrorText =
    errors.name === 'required'
      ? copy.createDialog.nameRequired
      : errors.name === 'too_long'
        ? copy.createDialog.nameTooLong
        : undefined;

  return (
    <>
      <DialogHeader>
        <span className="flex size-10 items-center justify-center rounded-md bg-[var(--color-bg-soft)]">
          <KeyRound
            aria-hidden="true"
            className="size-4 text-[var(--color-text-tertiary)]"
          />
        </span>
        <DialogTitle>{copy.createDialog.title}</DialogTitle>
        <DialogDescription>
          {copy.createDialog.description(workspaceName)}
        </DialogDescription>
      </DialogHeader>
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <FieldGroup className="gap-4">
          <Field data-invalid={nameErrorText !== undefined}>
            <FieldLabel htmlFor="api-key-name">
              {copy.createDialog.nameLabel}
            </FieldLabel>
            <Input
              id="api-key-name"
              autoComplete="off"
              maxLength={API_KEY_NAME_MAX_LENGTH}
              placeholder={copy.createDialog.namePlaceholder}
              value={name}
              disabled={pending}
              aria-invalid={nameErrorText !== undefined}
              aria-describedby={
                nameErrorText !== undefined
                  ? 'api-key-name-error'
                  : 'api-key-name-hint'
              }
              onChange={(event) => onNameChange(event.target.value)}
            />
            {nameErrorText !== undefined ? (
              <FieldError id="api-key-name-error">{nameErrorText}</FieldError>
            ) : (
              <FieldDescription id="api-key-name-hint">
                {copy.createDialog.nameHint}
              </FieldDescription>
            )}
          </Field>

          <Field>
            <FieldLabel>{copy.createDialog.presetsLabel}</FieldLabel>
            <SegmentedControl
              aria-label={copy.createDialog.presetsLabel}
              value={activePreset === 'custom' ? '' : activePreset}
              disabled={pending}
              onValueChange={(value) => {
                if (isPermissionPreset(value)) onPresetChange(value);
              }}
            >
              {API_KEY_PERMISSION_PRESETS.map((preset) => (
                <SegmentedControlItem key={preset} value={preset}>
                  {copy.createDialog.presets[preset]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </Field>

          <Field data-invalid={errors.permissions !== undefined}>
            <FieldLabel>{copy.createDialog.permissionsLabel}</FieldLabel>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {API_KEY_PERMISSIONS.map((permission) => {
                const detail = copy.createDialog.permissions[permission];
                return (
                  <CheckboxOption
                    key={permission}
                    checked={selected.has(permission)}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                      onTogglePermission(permission, checked === true)
                    }
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-mono text-xs leading-4 font-medium">
                        {detail.label}
                      </span>
                      <span className="text-xs leading-4 font-normal text-muted-foreground">
                        {detail.hint}
                      </span>
                    </span>
                  </CheckboxOption>
                );
              })}
            </div>
            {errors.permissions !== undefined ? (
              <FieldError>{copy.createDialog.permissionsRequired}</FieldError>
            ) : null}
          </Field>

          <Field>
            <FieldLabel>{copy.createDialog.expiryLabel}</FieldLabel>
            <SegmentedControl
              aria-label={copy.createDialog.expiryLabel}
              value={expiry}
              disabled={pending}
              onValueChange={(value) => {
                if (isExpiryPreset(value)) onExpiryChange(value);
              }}
            >
              {API_KEY_EXPIRY_PRESETS.map((option) => (
                <SegmentedControlItem key={option} value={option}>
                  {copy.createDialog.expiryPresets[option]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </Field>
        </FieldGroup>

        {error ? (
          <RequestError
            error={error}
            message={writeErrorMessage(error, true)}
          />
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={onCancel}
          >
            {copy.cancel}
            <Kbd>Esc</Kbd>
          </Button>
          <Button type="submit" disabled={pending || createLocked}>
            {pending ? copy.createDialog.submitting : copy.createDialog.submit}
            {pending ? null : <SubmitKbd />}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function SecretRevealView({
  created,
  onDone,
}: {
  created: ApiKeyCreatedResponse;
  onDone: () => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{copy.secretDialog.title}</DialogTitle>
        <DialogDescription>{copy.secretDialog.description}</DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-4">
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{copy.secretDialog.warningTitle}</AlertTitle>
          <AlertDescription>
            {copy.secretDialog.warningDescription}
          </AlertDescription>
        </Alert>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--color-text-label)]">
            {copy.secretDialog.secretLabel}
          </span>
          <div className="flex items-center gap-2 rounded-md border border-[var(--color-border-subtle)] bg-muted/40 p-2 pl-3">
            <code
              aria-label={copy.secretDialog.secretLabel}
              className="min-w-0 flex-1 font-mono text-xs leading-5 break-all select-all"
            >
              {created.secret}
            </code>
            <CopyButton
              value={created.secret}
              labels={copy.secretDialog.copyLabels}
              labeled={{
                text: copy.secretDialog.copyButton,
                variant: 'secondary',
                size: 'compact',
              }}
            />
          </div>
        </div>

        <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-md border border-[var(--color-border-subtle)] p-3 text-xs">
          <dt className="text-muted-foreground">
            {copy.secretDialog.summaryName}
          </dt>
          <dd className="min-w-0 truncate font-medium text-foreground">
            {created.name}
          </dd>
          <dt className="text-muted-foreground">
            {copy.secretDialog.summaryPermissions}
          </dt>
          <dd className="flex flex-wrap gap-1">
            {created.permissions.map((permission) => (
              <Badge
                key={permission}
                variant="neutral"
                className="font-mono text-[11px]"
              >
                {permission}
              </Badge>
            ))}
          </dd>
          <dt className="text-muted-foreground">
            {copy.secretDialog.summaryExpires}
          </dt>
          <dd className="text-foreground">
            {created.expiresAt !== null
              ? dateTime.format(new Date(created.expiresAt))
              : copy.neverExpires}
          </dd>
        </dl>
      </div>

      <DialogFooter>
        <Button type="button" size="sm" onClick={onDone}>
          {copy.secretDialog.done}
        </Button>
      </DialogFooter>
    </>
  );
}
