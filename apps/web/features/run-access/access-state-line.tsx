'use client';

import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { Spinner } from '@agentrail/ui/components/spinner';
import { useStartGettingIn } from '../../api/run-access/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { useAccessChecking } from './access-checking';
import { reasonLine, runAccessCopy as copy, signUpAskCopy } from './copy';

/**
 * Where getting in stands, above the Access page's table when there is a check to show,
 * whether or not the sign-up ask was closed: the permanent way in (access LLD
 * D11). Where an invitation can solve the refusal, our address and "I've sent
 * the invite" sit beside it. After an error of ours, "Try again" starts
 * getting in again through the same request.
 */
export function AccessStateLine() {
  const { workspace } = useOrganization();
  const { access, checking, startChecking } = useAccessChecking();
  const invite = useStartGettingIn(startChecking);
  const product = workspace.name;
  const read = access.data;
  if (access.error)
    return (
      <RequestError error={access.error} retry={() => void access.refetch()} />
    );
  if (!read) return null;
  if (checking || read.state === 'still_trying')
    return (
      <Alert variant="info" role="status">
        <Spinner />
        <AlertDescription>
          <strong className="font-medium">{copy.stateStillTrying}</strong>
        </AlertDescription>
      </Alert>
    );
  if (read.state === 'not_needed') return null;
  if (read.state === 'signed_in')
    return (
      <Alert variant="success">
        <AlertDescription>
          <strong className="font-medium">{copy.stateSignedIn}</strong>{' '}
          {copy.stateSignedInDetail(product)}
        </AlertDescription>
      </Alert>
    );
  if (read.state === 'could_not_check')
    return <CouldNotCheckLine retry={invite} />;
  const inviteAddress = read.waysIn.includes('invite_address')
    ? read.inviteAddress
    : null;
  return (
    <Alert variant="warning">
      <AlertDescription>
        <p>
          <strong className="font-medium">{copy.stateRefused}</strong>{' '}
          {read.reason === null ? null : reasonLine(read.reason, product)}
        </p>
        {(read.reason === 'other' || read.reason === 'network_blocked') &&
        read.stoppedBy !== null ? (
          <p>{read.stoppedBy}</p>
        ) : null}
        {/* Before research has written the refused surface there is no
            row below to share a login on (access LLD 8.2). */}
        {read.surface === null ? (
          <p>{copy.shareLater}</p>
        ) : inviteAddress === null ? (
          <p>{copy.shareBelow}</p>
        ) : null}
        {inviteAddress === null ? null : (
          <>
            <p>
              {read.surface === null
                ? copy.inviteOnly(product)
                : copy.shareOrInvite(product)}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs break-all">
                {inviteAddress}
              </span>
              <CopyButton
                value={inviteAddress}
                labels={signUpAskCopy.copyAddress}
                labeled={{ text: copy.copyAddress }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={invite.isPending}
                onClick={() => invite.mutate()}
              >
                {copy.inviteSent}
              </Button>
            </div>
          </>
        )}
        {invite.error ? <RequestError error={invite.error} /> : null}
      </AlertDescription>
    </Alert>
  );
}

/**
 * An error of ours ended getting in and nothing tries again by itself:
 * "Try again" sends the same request as "I've sent the invite".
 */
function CouldNotCheckLine({
  retry,
}: {
  retry: ReturnType<typeof useStartGettingIn>;
}) {
  return (
    <Alert variant="warning">
      <AlertDescription>
        <p>
          <strong className="font-medium">{copy.stateCouldNotCheck}</strong>
        </p>
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retry.isPending}
            onClick={() => retry.mutate()}
          >
            {copy.tryAgain}
          </Button>
        </div>
        {retry.error ? <RequestError error={retry.error} /> : null}
      </AlertDescription>
    </Alert>
  );
}
