'use client';
import Link from 'next/link';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { Button } from '@agentrail/ui/components/button';
import { useTransition } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { blockSession, retireSession } from '../../lib/auth/session-events';
import { invitationChangeAccount } from './actions';
import { useIdentity } from '../../api/context/queries';
import { commandCopy } from '../../copy/command';
import { hasBlockingQueryError } from '../../api/query-state';
import { ApiError } from '../../api/errors';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { CommandFeedback } from '../../components/feedback/command-feedback';
import { routes } from '../../lib/routes';
import { invitationCopy as copy } from './copy';
import { useAcceptInvitation } from './use-accept-invitation';
// A refusal says why in the API's words; a failure falls back to the
// default request error.
function invitationFailure(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500
    ? error.message
    : undefined;
}

export function AcceptInvitationScreen({ token }: { token: string }) {
  const identity = useIdentity();
  const { command, pending, accept } = useAcceptInvitation(token);
  const [changingAccount, startAccountChange] = useTransition();
  const recovering = Boolean(command.operation) || command.uncertain;
  const busy = pending || changingAccount;
  const locked = busy || recovering;
  async function changeAccount() {
    blockSession();
    try {
      await invitationChangeAccount();
    } catch (error) {
      unstable_rethrow(error);
      retireSession();
    }
  }
  const failure = invitationFailure(command.error);
  if (identity.isPending && !locked)
    return <PageLoading presentation="summary" label={copy.loadingIdentity} />;
  if (hasBlockingQueryError(identity) && !locked)
    return (
      <PagePanel title={copy.acceptTitle}>
        <RequestError
          error={identity.error}
          retry={() => void identity.refetch()}
        />
      </PagePanel>
    );
  return (
    <PagePanel
      title={copy.acceptTitle}

      aria-busy={busy}
      footer={
        <AcceptanceControls
          busy={busy}
          recovering={recovering}
          unavailable={Boolean(failure)}
          accept={accept}
        />
      }
    >
      {identity.data && !hasBlockingQueryError(identity) ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-xs text-muted-foreground">{copy.signedIn}</p>
            <p className="break-all text-[13px] font-medium">
              {identity.data.email}
            </p>
          </div>
          <Button
            size="sm"
            variant="link"
            className="h-auto px-0 py-0 text-xs"
            disabled={locked}
            onClick={() => startAccountChange(changeAccount)}
          >
            {copy.changeAccount}
          </Button>
        </div>
      ) : null}
      {identity.isError ? (
        <RequestError
          error={identity.error}
          retry={() => void identity.refetch()}
        />
      ) : null}
      {failure && !recovering ? (
        <RequestError error={command.error} message={failure} />
      ) : (
        <CommandFeedback
          error={command.error}
          pending={busy || Boolean(command.operation)}
          pendingMessage={copy.acceptPending}
          uncertainMessage={copy.acceptUncertain}
          uncertain={command.uncertain}
        />
      )}
    </PagePanel>
  );
}

function AcceptanceControls({
  busy,
  recovering,
  unavailable,
  accept,
}: {
  busy: boolean;
  recovering: boolean;
  unavailable: boolean;
  accept: () => Promise<void>;
}) {
  if (unavailable && !recovering && !busy) {
    return (
      <Button size="sm" asChild>
        <Link href={routes.invitations}>{copy.manage}</Link>
      </Button>
    );
  }
  return (
    <Button size="sm" disabled={busy} onClick={() => void accept()}>
      {busy
        ? commandCopy.processing
        : recovering
          ? commandCopy.check
          : copy.accept}
    </Button>
  );
}
