'use client';

import { useEffect, useRef, useState } from 'react';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import type {
  FeedbackProject,
  FeedbackSigningSecret,
  FeedbackSigningSecretCreated,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import { toast } from '@agentrail/ui/components/sonner';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Switch } from '@agentrail/ui/components/switch';
import {
  useCreateFeedbackSigningSecretMutation,
  useRevokeFeedbackSigningSecretMutation,
  useUpdateFeedbackProjectMutation,
} from '../../api/feedback/mutations';
import { useFeedbackSigningSecrets } from '../../api/feedback/queries';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { aboutLabel } from '../../copy/tooltips';
import { RequestError } from '../../components/feedback/request-error';
import {
  isUnconfirmedCreate,
  readFailure,
  writeErrorMessage,
} from '../../lib/api-error-message';
import { feedbackCopy as copy } from './copy';
import { dateTime } from './format';

// Signed reports, for Admins only: whether the project takes only those, and
// the secrets that sign them.
export function SigningSection({ project }: { project: FeedbackProject }) {
  return (
    <section
      aria-labelledby="feedback-signed"
      className="overflow-hidden rounded-md border"
    >
      <div className="px-5 pt-5 pb-4">
        <h2
          id="feedback-signed"
          className="flex items-center gap-1 text-sm font-semibold"
        >
          {copy.signed}
          <InfoTip label={aboutLabel(copy.signed)}>
            {copy.signedDescription}
          </InfoTip>
        </h2>
      </div>
      <div className="flex items-center justify-between gap-6 border-t px-5 py-4">
        <div className="min-w-0">
          <p className="flex items-center gap-1 text-sm font-medium">
            <label htmlFor="feedback-signed-only">{copy.signedOnlyLabel}</label>
            <InfoTip label={aboutLabel(copy.signedOnlyLabel)}>
              {copy.signedOnlyHint}
            </InfoTip>
          </p>
        </div>
        <SignedOnlySwitch project={project} />
      </div>
      <div className="border-t px-5 py-4">
        <Secrets projectId={project.id} />
      </div>
    </section>
  );
}

function SignedOnlySwitch({ project }: { project: FeedbackProject }) {
  const update = useUpdateFeedbackProjectMutation();
  return (
    <div className="flex shrink-0 flex-col items-end gap-2">
      <Switch
        id="feedback-signed-only"
        aria-label={copy.signedOnlyLabel}
        checked={project.signedOnly}
        disabled={update.isPending}
        onCheckedChange={(signedOnly) =>
          update.mutate(
            { projectId: project.id, input: { signedOnly } },
            {
              onSuccess: (changed) =>
                toast.success(
                  changed.signedOnly
                    ? copy.signedOnlyOnToast
                    : copy.signedOnlyOffToast,
                ),
            },
          )
        }
      />
      {update.error ? (
        <RequestError
          error={update.error}
          message={writeErrorMessage(update.error)}
        />
      ) : null}
    </div>
  );
}

function Secrets({ projectId }: { projectId: string }) {
  const secrets = useFeedbackSigningSecrets(projectId, true);
  const create = useCreateFeedbackSigningSecretMutation(projectId);
  const [revoking, setRevoking] = useState<FeedbackSigningSecret>();
  const keptSecret = useKept(create.data);
  const keptRevoking = useKept(revoking);
  const createButton = useRef<HTMLButtonElement>(null);
  // The Revoke button that opened the dialog, while it is still on the page.
  const revokeButton = useRef<HTMLButtonElement | null>(null);
  // A secret whose answer was lost may exist, unseen and unusable. Another is
  // not created until a revoke clears the way, or the person sees none was
  // listed (SERVICE_RULES.md).
  const unconfirmed = isUnconfirmedCreate(true, create.error);
  // The create's error arrives only once its invalidation read the list again,
  // so a list shown then postdates the failure. One that could not be read, or
  // is being read again, shows nothing to check.
  const listShown = secrets.isSuccess && !secrets.isFetching;
  // Set when the person says no new secret is listed: Create then takes the
  // focus the vanished alert held, once it is enabled again.
  const unlocking = useRef(false);
  useEffect(() => {
    if (unconfirmed || !unlocking.current) return;
    unlocking.current = false;
    createButton.current?.focus();
  }, [unconfirmed]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1 text-sm font-medium">
            {copy.secrets}
            <InfoTip label={aboutLabel(copy.secrets)}>
              {copy.secretsHint}
            </InfoTip>
          </h3>
        </div>
        <Button
          ref={createButton}
          size="sm"
          variant="secondary"
          className="shrink-0"
          disabled={create.isPending || unconfirmed}
          onClick={() => create.mutate()}
        >
          {create.isPending ? copy.creatingSecret : copy.newSecret}
        </Button>
      </div>
      {secrets.isPending ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="sr-only">{copy.secretsLoading}</span>
          <Skeleton aria-hidden="true" className="h-10 w-full" />
          <Skeleton aria-hidden="true" className="h-10 w-full" />
        </div>
      ) : secrets.isError ? (
        <RequestError
          error={secrets.error}
          message={readFailure(secrets.error, copy.secretsUnavailable)}
          retry={() => void secrets.refetch()}
        />
      ) : secrets.data.items.length === 0 ? (
        <p className="text-muted-foreground">{copy.noSecrets}</p>
      ) : (
        <ul className="flex flex-col divide-y border-y">
          {secrets.data.items.map((secret) => (
            <li
              key={secret.id}
              className="flex items-center justify-between gap-3 py-2"
            >
              <span className="flex flex-col">
                <code className="font-mono text-xs">
                  {copy.secretHint(secret.hint)}
                </code>
                <span className="text-xs text-muted-foreground">
                  {copy.secretCreatedAt}{' '}
                  {dateTime.format(new Date(secret.createdAt))}
                </span>
              </span>
              <Button
                size="sm"
                variant="danger"
                aria-label={copy.revokeLabel(secret.hint)}
                onClick={(event) => {
                  revokeButton.current = event.currentTarget;
                  setRevoking(secret);
                }}
              >
                {copy.revoke}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {create.error ? (
        <RequestError
          error={create.error}
          message={
            unconfirmed
              ? copy.secretUnconfirmed
              : writeErrorMessage(create.error)
          }
          {...(unconfirmed && listShown
            ? {
                retry: () => {
                  unlocking.current = true;
                  create.reset();
                },
                retryLabel: copy.secretNoneListed,
              }
            : {})}
        />
      ) : null}
      <HoldOpen open={create.data !== undefined}>
        {keptSecret ? (
          <NewSecretDialog
            open={create.data !== undefined}
            secret={keptSecret}
            onClose={() => create.reset()}
            restoreFocus={() => createButton.current?.focus()}
          />
        ) : null}
      </HoldOpen>
      <HoldOpen open={revoking !== undefined}>
        {keptRevoking ? (
          <RevokeSecretDialog
            open={revoking !== undefined}
            projectId={projectId}
            secret={keptRevoking}
            onClose={() => setRevoking(undefined)}
            onRevoked={() => create.reset()}
            restoreFocus={() =>
              (revokeButton.current?.isConnected
                ? revokeButton.current
                : createButton.current
              )?.focus()
            }
          />
        ) : null}
      </HoldOpen>
    </div>
  );
}

// The one time the secret is shown. Only "I have copied it" closes it, so
// the secret is not lost to a stray Escape; closing resets the mutation that
// holds it, so nothing on the page keeps it.
function NewSecretDialog({
  open = true,
  secret,
  onClose,
  restoreFocus,
}: {
  open?: boolean;
  secret: FeedbackSigningSecretCreated;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  return (
    <Dialog open={open}>
      <DialogContent
        presentation="focused"
        showCloseButton={false}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.secretTitle}</DialogTitle>
          <DialogDescription>{copy.secretBody}</DialogDescription>
        </DialogHeader>
        <span className="flex items-center gap-2 border p-2">
          <code
            aria-label={copy.secretLabel}
            className="min-w-0 flex-1 font-mono text-xs break-all"
          >
            {secret.secret}
          </code>
          <CopyButton
            value={secret.secret}
            labels={copy.copyLabels(copy.secretLabel.toLowerCase())}
          />
        </span>
        <DialogFooter>
          <Button size="sm" onClick={onClose}>
            {copy.secretDone}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RevokeSecretDialog({
  open = true,
  projectId,
  secret,
  onClose,
  onRevoked,
  restoreFocus,
}: {
  open?: boolean;
  projectId: string;
  secret: FeedbackSigningSecret;
  onClose: () => void;
  onRevoked: () => void;
  restoreFocus: () => void;
}) {
  const revoke = useRevokeFeedbackSigningSecretMutation(projectId);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={copy.revokeTitle}
      description={copy.revokeDescription}
      confirmLabel={copy.confirmRevoke}
      pendingLabel={copy.revoking}
      cancelLabel={copy.cancel}
      pending={revoke.isPending}
      error={revoke.error}
      restoreFocus={restoreFocus}
      onConfirm={() =>
        revoke.mutate(secret.id, {
          onSuccess: () => {
            toast.success(copy.revokedToast);
            onRevoked();
            onClose();
          },
        })
      }
    />
  );
}
