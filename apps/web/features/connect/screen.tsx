'use client';
import { useState, useTransition } from 'react';
import { unstable_rethrow } from 'next/navigation';
import type { ConnectRequest } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Label } from '@agentrail/ui/components/label';
import { MetaItem, MetaList } from '@agentrail/ui/components/meta-list';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import {
  RadioGroup,
  RadioGroupItem,
} from '@agentrail/ui/components/radio-group';
import { useConnectRequest } from '../../api/connect/queries';
import { useIdentity } from '../../api/context/queries';
import { ApiError } from '../../api/errors';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { commandCopy } from '../../copy/command';
import { errorMessage, readFailure } from '../../lib/api-error-message';
import { blockSession, retireSession } from '../../lib/auth/session-events';
import { connectChangeAccount, connectSetUp } from './actions';
import { connectCopy as copy } from './copy';
import { useConnectAnswer } from './use-connect-answer';

const ORGANIZATION_LABEL_ID = 'connect-organization-label';
const ORGANIZATION_HINT_ID = 'connect-organization-hint';

/**
 * Approving an MCP host or the CLI: what the app asked for, and the
 * organization it works in. The API
 * decides; this page only shows and asks.
 */
export function ConnectScreen({ uid }: { uid: string }) {
  // The bootstrap comes first: someone who signed up on the way here has no
  // user record until it runs, and the request read would be refused.
  const identity = useIdentity();
  const request = useConnectRequest(uid, identity.isSuccess);
  if (identity.isPending)
    return <PageLoading presentation="summary" label={copy.loading} />;
  if (hasBlockingQueryError(identity))
    return (
      <PagePanel title={copy.pageTitle}>
        <RequestError
          error={identity.error}
          message={readFailure(identity.error, copy.failed)}
          retry={() => void identity.refetch()}
        />
      </PagePanel>
    );
  if (request.isPending)
    return <PageLoading presentation="summary" label={copy.loading} />;
  if (request.error instanceof ApiError && request.error.status === 404)
    return (
      <PagePanel
        title={copy.pageTitle}
        description={errorMessage(request.error)}
      />
    );
  if (hasBlockingQueryError(request) || !request.data)
    return (
      <PagePanel title={copy.pageTitle}>
        <RequestError
          error={request.error}
          message={readFailure(request.error, copy.failed)}
          retry={() => void request.refetch()}
        />
      </PagePanel>
    );
  if (request.data.organizations.length === 0)
    return <NoOrganization uid={uid} />;
  return <Approval uid={uid} request={request.data} />;
}

function NoOrganization({ uid }: { uid: string }) {
  return (
    <PagePanel
      title={copy.noOrganizationTitle}
      description={copy.noOrganizationDescription}
      footer={
        <form action={connectSetUp.bind(null, uid)}>
          <Button size="sm">{copy.setUp}</Button>
        </form>
      }
    >
      <SignedInAs uid={uid} locked={false} />
    </PagePanel>
  );
}

function Approval({ uid, request }: { uid: string; request: ConnectRequest }) {
  const answer = useConnectAnswer(uid);
  const selectable = request.organizations.filter((item) => item.agentAccess);
  const [choice, setChoice] = useState<string>();
  // One organization to choose from is chosen already; with several, the
  // person picks, so an app never lands in one by default.
  const selected =
    choice ?? (selectable.length === 1 ? selectable[0]?.id : undefined);
  const device = request.userCode !== null;
  return (
    <PagePanel
      title={copy.title(request.app.name)}
      description={copy.description}
      aria-busy={answer.busy}
      footer={
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={answer.busy}
            onClick={answer.deny}
          >
            {answer.denying ? copy.denying : copy.deny}
          </Button>
          <Button
            size="sm"
            disabled={answer.busy || selected === undefined}
            onClick={() => {
              if (selected !== undefined) answer.approve(selected);
            }}
          >
            {answer.approving ? copy.connecting : copy.connect}
          </Button>
        </>
      }
    >
      <SignedInAs uid={uid} locked={answer.busy} />
      <MetaList>
        <MetaItem label={copy.access}>
          {copy.accessLevels[request.server]}
          <span className="block text-xs font-normal text-muted-foreground">
            {copy.accessHints[request.server]}
          </span>
        </MetaItem>
        {request.app.returnHost ? (
          <MetaItem label={copy.returnsTo}>
            <span className="break-all">{request.app.returnHost}</span>
          </MetaItem>
        ) : null}
      </MetaList>
      {device ? (
        <div className="flex flex-col gap-1">
          <p className="font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
            {copy.code}
          </p>
          <p className="font-mono text-xl font-semibold tracking-widest">
            {request.userCode}
          </p>
          <p className="text-xs text-muted-foreground">{copy.codeHint}</p>
        </div>
      ) : null}
      <div className="flex flex-col gap-3">
        <p id={ORGANIZATION_LABEL_ID} className="text-sm font-semibold">
          {copy.organization}
        </p>
        <RadioGroup
          aria-labelledby={ORGANIZATION_LABEL_ID}
          aria-describedby={
            selectable.length === 0 ? ORGANIZATION_HINT_ID : undefined
          }
          value={selected ?? ''}
          disabled={answer.busy}
          onValueChange={setChoice}
        >
          {request.organizations.map((organization) => (
            <Label
              key={organization.id}
              className="flex items-start gap-2 font-medium"
            >
              <RadioGroupItem
                value={organization.id}
                disabled={!organization.agentAccess}
                className="mt-0.5"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="break-words">{organization.name}</span>
                {organization.agentAccess ? null : (
                  <span className="text-xs font-normal text-muted-foreground">
                    {copy.agentAccessOff}
                  </span>
                )}
              </span>
            </Label>
          ))}
        </RadioGroup>
        {selectable.length === 0 ? (
          <p
            id={ORGANIZATION_HINT_ID}
            className="text-xs text-muted-foreground"
          >
            {copy.everyAccessOff}
          </p>
        ) : null}
      </div>
      {device ? (
        <p className="text-xs text-muted-foreground">{copy.cliSwitch}</p>
      ) : null}
      {answer.error && !answer.busy ? (
        <RequestError error={answer.error} />
      ) : null}
    </PagePanel>
  );
}

/** Who approves, and the way to approve as someone else. */
function SignedInAs({ uid, locked }: { uid: string; locked: boolean }) {
  const identity = useIdentity();
  const [changing, startChange] = useTransition();
  async function changeAccount() {
    blockSession();
    try {
      await connectChangeAccount(uid);
    } catch (error) {
      unstable_rethrow(error);
      retireSession();
    }
  }
  if (!identity.data) return null;
  return (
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
        disabled={locked || changing}
        onClick={() => startChange(changeAccount)}
      >
        {changing ? commandCopy.processing : copy.changeAccount}
      </Button>
    </div>
  );
}
