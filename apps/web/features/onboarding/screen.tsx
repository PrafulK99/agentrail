'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Globe } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  websiteInputSchema,
  type OrganizationCreateRequest,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Field, FieldError, FieldLabel } from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { OnboardingPreview } from '../../components/layout/onboarding-preview';
import { OnboardingStage } from '../../components/layout/onboarding-stage';
import { BootstrapScreen } from '../auth/bootstrap-screen';
import { ApiError } from '../../api/errors';
import { hasBlockingQueryError } from '../../api/query-state';
import { useIdentity } from '../../api/context/queries';
import { useCreateOrganization } from './use-create-organization';
import { organizationSetup } from './organization-setup';
import { previewCompany, previewWorkspace } from './preview-label';
import { commandCopy } from '../../copy/command';
import { CommandFeedback } from '../../components/feedback/command-feedback';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { domainOf, logoDevUrl } from '../../lib/logo-dev';
import { routes } from '../../lib/routes';
import { onboardingCopy as copy } from './copy';
import { signOutFromBrowser } from '../../lib/auth/sign-out';
import { authCopy } from '../auth/copy';

const organizationFormSchema = z.object({
  website: websiteInputSchema,
});

export function OnboardingScreen({
  connectPending,
}: {
  connectPending: boolean;
}) {
  const identity = useIdentity();
  const { command, transition, createdOrganizationId, pending, submit } =
    useCreateOrganization({ connect: connectPending });
  const [submitted, setSubmitted] = useState<OrganizationCreateRequest>();
  const create = (values: OrganizationCreateRequest) => {
    setSubmitted(values);
    void submit(values);
  };
  const recovering =
    Boolean(createdOrganizationId || command.operation) || command.uncertain;
  const locked = pending || recovering;
  const access = onboardingAccess(identity, connectPending);
  if (!locked && access)
    return (
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-10">
        {access}
      </div>
    );
  const invalidWebsite =
    command.error instanceof ApiError &&
    command.error.code === 'INVALID_WEBSITE_URL'
      ? command.error.message
      : null;

  return (
    <OrganizationForm
      locked={locked}
      serverWebsiteError={invalidWebsite}
      onSubmit={(website) => {
        const values = organizationSetup(website);
        if (values) create(values);
      }}
    >
      <div className="flex flex-col gap-3">
        {invalidWebsite === null ? (
          <CommandFeedback
            error={command.error}
            pending={Boolean(command.operation)}
            uncertain={command.uncertain}
          />
        ) : null}
        {recovering && !pending && submitted ? (
          <Button
            size="sm"
            variant="secondary"
            className="self-start"
            onClick={() => create(submitted)}
          >
            {commandCopy.check}
          </Button>
        ) : null}
        {identity.isError ? (
          <RequestError
            error={identity.error}
            retry={() => void identity.refetch()}
          />
        ) : null}
        {transition.error ? <p role="alert">{transition.error}</p> : null}
        {!locked ? (
          <Button size="sm" asChild variant="link" className="self-start px-0">
            <Link href={routes.invitations}>{copy.invitation}</Link>
          </Button>
        ) : null}
      </div>
    </OrganizationForm>
  );
}

function OrganizationForm({
  locked,
  serverWebsiteError,
  onSubmit,
  children,
}: {
  locked: boolean;
  serverWebsiteError: string | null;
  onSubmit: (website: string) => void;
  children: ReactNode;
}) {
  const form = useForm<z.infer<typeof organizationFormSchema>>({
    resolver: zodResolver(organizationFormSchema),
    defaultValues: { website: '' },
    mode: 'onTouched',
  });
  const website = useWatch({ control: form.control, name: 'website' });
  const ready = organizationSetup(website) !== null;
  const websiteState = form.getFieldState('website', form.formState);
  const websiteError =
    serverWebsiteError ??
    (website.trim().length > 0 &&
    websiteState.invalid &&
    (websiteState.isTouched || form.formState.isSubmitted)
      ? copy.websiteInvalid
      : null);

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          if (locked) return;
          onSubmit(values.website);
        })(event);
      }}
    >
      <OnboardingStage
        step={copy.step}
        title={copy.title}
        description={copy.subtitle}
        preview={
          <OnboardingPreview
            workspaceName={previewWorkspace(website)}
            companyName={previewCompany(website)}
            scene={locked ? 'to-integrations' : 'home'}
          />
        }
      >
        <Field
          className="gap-1.5"
          data-invalid={websiteError ? true : undefined}
        >
          <FieldLabel htmlFor="company-website">{copy.website}</FieldLabel>
          <div className="relative">
            <WebsiteGlyph website={website} />
            <Input
              id="company-website"
              type="text"
              inputMode="url"
              autoComplete="url"
              placeholder={copy.websitePlaceholder}
              disabled={locked}
              aria-invalid={websiteError ? true : undefined}
              aria-required="true"
              aria-describedby={
                websiteError ? 'company-website-error' : undefined
              }
              className="h-11 pl-10"
              {...form.register('website')}
            />
          </div>
          {websiteError ? (
            <FieldError id="company-website-error">{websiteError}</FieldError>
          ) : null}
        </Field>
        {children}
        <Button
          type="submit"
          disabled={!ready || locked}
          className="mt-2 h-11 w-full disabled:opacity-35"
        >
          {copy.create}
          <ArrowRight aria-hidden="true" className="size-4" />
        </Button>
      </OnboardingStage>
    </form>
  );
}

function WebsiteGlyph({ website }: { website: string }) {
  const domain = domainOf(website);
  if (domain === undefined) {
    return (
      <Globe
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
    );
  }
  return (
    <span className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2">
      <LogoMark
        src={logoDevUrl(domain, 32)}
        name={domain}
        className="size-4 block"
      />
    </span>
  );
}

function onboardingAccess(
  identity: ReturnType<typeof useIdentity>,
  connectPending: boolean,
) {
  if (identity.isPending) return <PageLoading presentation="form" />;
  if (hasBlockingQueryError(identity))
    return (
      <PagePanel title={copy.title}>
        <RequestError
          error={identity.error}
          retry={() => void identity.refetch()}
        />
      </PagePanel>
    );
  if (
    !identity.data?.canCreateOrganization &&
    identity.data?.defaultSwitchCandidate
  )
    return <BootstrapScreen connectPending={connectPending} />;
  // Someone who still needs an invite code is taken to enter one.
  if (identity.data?.inviteCodeRequired)
    return <BootstrapScreen connectPending={connectPending} />;
  if (!identity.data?.canCreateOrganization)
    return (
      <PagePanel
        title={copy.noAccess}
        description={copy.noAccessDescription}
        footer={
          <>
            <form action={signOutFromBrowser} className="mr-auto">
              <Button size="sm" variant="ghost">
                {authCopy.signOut}
              </Button>
            </form>
            <Button size="sm" asChild variant="secondary">
              <Link href={routes.invitations}>{copy.invitation}</Link>
            </Button>
          </>
        }
      />
    );

  return null;
}
