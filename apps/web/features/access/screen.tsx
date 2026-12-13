'use client';
import { useEffect } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { inviteCodeRedemptionRequestSchema } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { Input } from '@agentrail/ui/components/input';
import { Separator } from '@agentrail/ui/components/separator';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { ApiError } from '../../api/errors';
import { useIdentity } from '../../api/context/queries';
import { useInviteRequest } from '../../api/invite-codes/queries';
import {
  useRedeemInviteCode,
  useRequestInvite,
} from '../../api/invite-codes/mutations';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { signOutFromBrowser } from '../../lib/auth/sign-out';
import { routes } from '../../lib/routes';
import { BootstrapScreen } from '../auth/bootstrap-screen';
import { authCopy } from '../auth/copy';
import { accessCopy as copy } from './copy';

// Refusals that are about the code typed, so they belong beside the field.
const CODE_REFUSALS = new Set([
  'INVITE_CODE_NOT_VALID',
  'INVITE_CODE_NO_LONGER_WORKS',
  'INVITE_CODE_USED_UP',
  'OWN_INVITE_CODE',
]);

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/**
 * Where someone signed in lands while creating an organization asks for an
 * invite code. Once they are let in, the bootstrap says so and the person
 * moves on the way any new account does.
 */
/** `connectPending`: an app's approval waits for this person (`/connect`). */
export function AccessScreen({ connectPending }: { connectPending: boolean }) {
  const identity = useIdentity();
  if (identity.isPending) return <PageLoading presentation="form" />;
  if (hasBlockingQueryError(identity) || !identity.data)
    return (
      <PagePanel title={copy.title}>
        <RequestError
          error={identity.error}
          retry={() => void identity.refetch()}
        />
      </PagePanel>
    );
  // Someone who belongs to an organization goes into it, code or no code,
  // as the entry step sends them.
  if (!identity.data.inviteCodeRequired || identity.data.defaultSwitchCandidate)
    return <BootstrapScreen connectPending={connectPending} />;
  return (
    <AccessPanel
      pendingInvitationCount={identity.data.pendingInvitationCount}
    />
  );
}

function AccessPanel({
  pendingInvitationCount,
}: {
  pendingInvitationCount: number;
}) {
  const redeem = useRedeemInviteCode();
  const form = useForm<{ code: string }>({
    resolver: zodResolver(inviteCodeRedemptionRequestSchema),
    defaultValues: { code: '' },
  });
  const refusal =
    redeem.error instanceof ApiError && CODE_REFUSALS.has(redeem.error.code)
      ? redeem.error
      : null;
  useEffect(() => {
    if (refusal)
      form.setError(
        'code',
        { type: 'server', message: refusal.message },
        { shouldFocus: true },
      );
  }, [refusal, form]);
  const codeError = form.formState.errors.code;
  return (
    <PagePanel
      title={copy.title}
      description={copy.description}
      aria-busy={redeem.isPending}
      footer={
        <>
          <form action={signOutFromBrowser} className="mr-auto">
            <Button size="sm" variant="ghost">
              {authCopy.signOut}
            </Button>
          </form>
          <Button
            size="sm"
            type="submit"
            form="redeem-invite-code"
            disabled={redeem.isPending}
          >
            {redeem.isPending ? copy.checking : copy.continue}
          </Button>
        </>
      }
    >
      <form
        id="redeem-invite-code"
        noValidate
        onSubmit={(event) =>
          void form.handleSubmit(({ code }) => redeem.mutate(code))(event)
        }
        className="flex flex-col gap-4"
      >
        <FieldGroup>
          <Field data-invalid={Boolean(codeError)}>
            <FieldLabel htmlFor="invite-code">{copy.code}</FieldLabel>
            <Input
              controlSize="compact"
              id="invite-code"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder={copy.codePlaceholder}
              disabled={redeem.isPending}
              aria-invalid={Boolean(codeError)}
              {...(codeError
                ? { 'aria-describedby': 'invite-code-error' }
                : {})}
              {...form.register('code')}
            />
            {codeError ? (
              <FieldError id="invite-code-error">
                {codeError.type === 'server'
                  ? codeError.message
                  : copy.enterCode}
              </FieldError>
            ) : null}
          </Field>
        </FieldGroup>
        {redeem.error && !refusal ? (
          <p role="alert" className="text-body-sm text-destructive">
            {writeErrorMessage(redeem.error)}
          </p>
        ) : null}
      </form>
      <Separator className="my-6" />
      <div className="flex flex-col items-start gap-3">
        <InviteRequest />
        {pendingInvitationCount > 0 ? (
          <Button size="sm" variant="link" asChild className="h-auto p-0">
            <Link href={routes.invitations}>
              {copy.invitations(pendingInvitationCount)}
            </Link>
          </Button>
        ) : null}
      </div>
    </PagePanel>
  );
}

function InviteRequest() {
  const request = useInviteRequest();
  const ask = useRequestInvite();
  if (request.isPending)
    return <Skeleton aria-hidden="true" className="h-4 w-64" />;
  if (hasBlockingQueryError(request) || !request.data)
    return (
      <RequestError
        error={request.error}
        retry={() => void request.refetch()}
      />
    );
  const { requestedAt } = request.data;
  if (requestedAt)
    return (
      <p className="text-body-sm text-muted-foreground">
        {copy.requested(date.format(new Date(requestedAt)))}
      </p>
    );
  return (
    <>
      <p className="text-body-sm text-muted-foreground">{copy.noCode}</p>
      <Button
        size="sm"
        variant="secondary"
        disabled={ask.isPending}
        onClick={() => ask.mutate()}
      >
        {ask.isPending ? copy.requesting : copy.request}
      </Button>
      {ask.error ? (
        <p role="alert" className="text-body-sm text-destructive">
          {writeErrorMessage(ask.error)}
        </p>
      ) : null}
    </>
  );
}
