'use client';

import { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useSession } from '@agentrail/web-auth';
import { useTheme } from 'next-themes';
import { LogOut, Mail } from 'lucide-react';
import { Avatar, AvatarFallback } from '@agentrail/ui/components/avatar';
import { Button } from '@agentrail/ui/components/button';
import {
  RadioGroup,
  RadioGroupItem,
} from '@agentrail/ui/components/radio-group';
import { SettingsRow } from '@agentrail/ui/components/settings-row';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { Switch } from '@agentrail/ui/components/switch';
import { cn } from '@agentrail/ui/lib/utils';
import { useCurrentContext, useIdentity } from '../../api/context/queries';
import { useSetJourneyAlertEmails } from '../../api/journey-alerts/mutations';
import { usePersonalInvitations } from '../../api/invitations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { accountInitial } from '../../components/layout/sidebar-chrome';
import { authCopy } from '../auth/copy';
import { signOutFromBrowser } from '../../lib/auth/sign-out';
import { routes } from '../../lib/routes';
import { settingsCopy as copy } from './copy';
import { InviteCode } from './invite-code';
import { SettingsSection } from './settings-section';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';

type ThemeChoice = 'light' | 'dark' | 'system';
type PreviewPalette = Exclude<ThemeChoice, 'system'>;

export function AccountScreen() {
  return (
    <div className="flex flex-col [&>section:first-child]:pt-0">
      <SettingsSection title={copy.profile} hint={copy.profileHint}>
        <Profile />
      </SettingsSection>
      <SettingsSection title={copy.appearance} hint={copy.appearanceHint}>
        <ThemeChoices />
      </SettingsSection>
      <AlertEmailsRow />
      <InvitationSettingsRow />
      <InviteSection />
      <SettingsSection title={copy.session} hint={copy.sessionHint}>
        <form action={signOutFromBrowser}>
          <Button size="sm" variant="danger">
            <LogOut aria-hidden="true" />
            {authCopy.signOut}
          </Button>
        </form>
      </SettingsSection>
    </div>
  );
}

function InvitationSettingsRow() {
  const { query } = usePersonalInvitations();
  const count =
    query.data?.pages.reduce((total, page) => total + page.items.length, 0) ??
    0;
  const label = query.isPending
    ? copy.loadingInvitations
    : count > 0
      ? copy.pendingInvitations(count)
      : copy.noPendingInvitations;
  return (
    <SettingsRow title={copy.invitations} description={copy.invitationsHint}>
      <Button asChild variant="ghost" className="h-auto gap-2 px-0 py-0">
        <Link href={routes.invitations}>
          <Mail aria-hidden="true" />
          {label}
        </Link>
      </Button>
    </SettingsRow>
  );
}

// Each person's own journey-alert emails (Settings → Account); every alert
// email links here.
function AlertEmailsRow() {
  const context = useCurrentContext();
  const update = useSetJourneyAlertEmails();
  return (
    <SettingsRow title={copy.alertEmails} description={copy.alertEmailsHint}>
      {hasBlockingQueryError(context) ? (
        <RequestError
          error={context.error}
          message={readFailure(context.error, copy.alertEmailsUnavailable)}
          retry={() => void context.refetch()}
        />
      ) : context.data === undefined ? (
        <span role="status">
          <span className="sr-only">{copy.loadingAlertEmails}</span>
          <Skeleton aria-hidden="true" className="h-6 w-10" />
        </span>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <Switch
            aria-label={copy.alertEmails}
            checked={context.data.journeyAlertEmails}
            disabled={update.isPending}
            onCheckedChange={(enabled) => update.mutate(enabled)}
          />
          {update.error ? (
            <RequestError
              error={update.error}
              message={writeErrorMessage(update.error)}
            />
          ) : null}
        </div>
      )}
    </SettingsRow>
  );
}

/** Shown only while sign-up asks for codes: otherwise one lets nobody in. */
function InviteSection() {
  const identity = useIdentity();
  if (!identity.data?.inviteCodesEnabled) return null;
  return (
    <SettingsSection title={copy.invite} hint={copy.inviteHint}>
      <InviteCode />
    </SettingsSection>
  );
}

function Profile() {
  const { user } = useSession();
  const identity = useIdentity();
  const email = identity.data?.email;
  const pending = identity.isPending && email === undefined;
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
  if (hasBlockingQueryError(identity))
    return (
      <RequestError
        error={identity.error}
        message={readFailure(identity.error, copy.profileUnavailable)}
        retry={() => void identity.refetch()}
      />
    );
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      {pending ? (
        <Skeleton aria-hidden="true" className="size-11 rounded-md" />
      ) : (
        <Avatar className="size-11">
          <AvatarFallback className="text-lg font-semibold">
            {accountInitial(name || (email ?? ''))}
          </AvatarFallback>
        </Avatar>
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        {name ? (
          <p className="truncate text-[15px] leading-[19px] font-semibold">
            {name}
          </p>
        ) : null}
        <div className="truncate text-[13px] text-muted-foreground">
          {email ?? (
            <>
              <span className="sr-only">{copy.loadingEmail}</span>
              <Skeleton aria-hidden="true" className="h-4 w-48" />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function subscribeToNothing() {
  return () => undefined;
}

// The stored theme is only known in the browser; until then no card is chosen.
function useHydrated() {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
}

function ThemeChoices() {
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const value: ThemeChoice | undefined = hydrated
    ? theme === 'dark' || theme === 'system'
      ? theme
      : 'light'
    : undefined;
  return (
    <RadioGroup
      aria-label={copy.theme}
      value={value ?? ''}
      onValueChange={setTheme}
      className="flex flex-wrap gap-3"
    >
      <ThemeCard choice="light" label={copy.light} selected={value} />
      <ThemeCard choice="dark" label={copy.dark} selected={value} />
      <ThemeCard choice="system" label={copy.system} selected={value} />
    </RadioGroup>
  );
}

// A miniature of the shell in each theme's own palette.
const previewPalette: Record<PreviewPalette, string> = {
  light:
    '[--p-canvas:var(--theme-preview-light-canvas)] [--p-surface:var(--theme-preview-light-surface)] [--p-line:var(--theme-preview-light-line)] [--p-ink:var(--theme-preview-light-ink)] [--p-accent:var(--theme-preview-light-accent)]',
  dark: '[--p-canvas:var(--theme-preview-dark-canvas)] [--p-surface:var(--theme-preview-dark-surface)] [--p-line:var(--theme-preview-dark-line)] [--p-ink:var(--theme-preview-dark-ink)] [--p-accent:var(--theme-preview-dark-accent)]',
};

function ThemeCard({
  choice,
  label,
  selected,
}: {
  choice: ThemeChoice;
  label: string;
  selected: ThemeChoice | undefined;
}) {
  const id = `theme-${choice}`;
  const checked = selected === choice;
  return (
    <label
      htmlFor={id}
      className={cn(
        'group/theme flex h-[135px] w-44 cursor-pointer flex-col overflow-hidden rounded-md border border-[var(--color-border-button)] bg-card transition-[border-color,box-shadow] duration-150 hover:border-[var(--color-border-strong)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring motion-reduce:transition-none',
        checked &&
          'border-[var(--color-text-tertiary)] shadow-[0_0_0_1px_var(--color-text-tertiary)] hover:border-[var(--color-text-tertiary)] dark:border-[var(--color-text-primary)] dark:shadow-[0_0_0_1px_var(--color-text-primary)] dark:hover:border-[var(--color-text-primary)]',
      )}
    >
      {choice === 'system' ? (
        // System shows both palettes, split down the middle.
        <span aria-hidden="true" className="relative">
          <ThemePreview palette="light" />
          <ThemePreview
            palette="dark"
            className="absolute inset-0 [clip-path:inset(0_0_0_50%)]"
          />
        </span>
      ) : (
        <ThemePreview palette={choice} />
      )}
      <span className="flex h-[38px] items-center gap-2 border-t border-[var(--color-border-subtle)] px-3 text-[13px] font-medium">
        <RadioGroupItem id={id} value={choice} className="size-3.5" />
        {label}
      </span>
    </label>
  );
}

function ThemePreview({
  palette,
  className,
}: {
  palette: PreviewPalette;
  className?: string | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative flex h-24 shrink-0 overflow-hidden bg-[var(--p-canvas)]',
        previewPalette[palette],
        className,
      )}
    >
      <span className="flex w-[59px] shrink-0 flex-col border-r border-[var(--p-line)] bg-[var(--p-surface)] px-2 pt-2.5">
        <span className="h-[5px] w-[30px] rounded-sm bg-[var(--p-accent)]" />
        <span className="mt-1.5 h-1 w-9 rounded-sm bg-[var(--p-ink)]" />
        <span className="mt-1.5 h-1 w-[25px] rounded-sm bg-[var(--p-ink)]" />
      </span>
      <span className="relative flex-1">
        <span className="absolute top-2.5 left-2.5 h-[5px] w-[52px] rounded-sm bg-[var(--p-ink)]" />
        <span className="absolute top-[21px] left-2.5 h-[51px] w-[95px] rounded-sm border border-[var(--p-line)] bg-[var(--p-canvas)]" />
        <span className="absolute right-2.5 bottom-2.5 h-2 w-8 rounded-sm bg-[var(--p-accent)]" />
      </span>
    </span>
  );
}
