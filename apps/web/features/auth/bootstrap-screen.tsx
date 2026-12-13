'use client';
import { useEffect, useRef } from 'react';
import { Button } from '@agentrail/ui/components/button';
import { hasBlockingQueryError } from '../../api/query-state';
import { useIdentity } from '../../api/context/queries';
import { useOrganizationTransition } from '../../lib/auth/use-organization-transition';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { authCopy } from './copy';
import { entryStep } from './entry-step';
import { signOutFromBrowser } from '../../lib/auth/sign-out';
/** `connectPending`: an app's approval is waiting for this person (entryStep). */
export function BootstrapScreen({
  connectPending,
}: {
  connectPending: boolean;
}) {
  const identity = useIdentity();
  const transition = useOrganizationTransition();
  const started = useRef(false);
  useEffect(() => {
    if (!identity.data || hasBlockingQueryError(identity) || started.current)
      return;
    started.current = true;
    const step = entryStep(identity.data, { connect: connectPending });
    if (step.kind === 'switch') void transition.switchTo(step.orgId);
    else window.location.replace(step.to);
  }, [identity, transition, connectPending]);
  if (hasBlockingQueryError(identity))
    return (
      <RequestError
        error={identity.error}
        retry={() => void identity.refetch()}
      />
    );
  return (
    <section className="flex flex-col gap-5">
      <PageLoading presentation="summary" label={authCopy.loading} />
      {transition.error ? <p role="alert">{transition.error}</p> : null}
      <form action={signOutFromBrowser}>
        <Button size="sm" variant="secondary">
          {authCopy.signOut}
        </Button>
      </form>
    </section>
  );
}
