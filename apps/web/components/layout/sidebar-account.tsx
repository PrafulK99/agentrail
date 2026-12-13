'use client';

import { startTransition, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSession } from '@agentrail/web-auth';
import { useTheme } from 'next-themes';
import {
  ChevronsUpDown,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Sun,
} from 'lucide-react';
import { Avatar, AvatarFallback } from '@agentrail/ui/components/avatar';
import { Kbd } from '@agentrail/ui/components/kbd';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { cn } from '@agentrail/ui/lib/utils';
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@agentrail/ui/components/sidebar';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from '@agentrail/ui/components/dropdown-menu';
import { useIdentity } from '../../api/context/queries';
import { authCopy } from '../../features/auth/copy';
import {
  commandModifier,
  isSettingsShortcut,
  settingsShortcutLabel,
  type CommandModifier,
} from '../../features/command-search/destinations';
import { usePlatformModifier } from '../../features/command-search/use-platform-modifier';
import { contextCopy } from '../../features/context/copy';
import { settingsCopy } from '../../features/settings/copy';
import { useTour } from '../../features/tour/tour-context';
import { signOutFromBrowser } from '../../lib/auth/sign-out';
import { logoDevUrl } from '../../lib/logo-dev';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { accountInitial } from './sidebar-chrome';

const themeChoices = [
  { value: 'light', label: settingsCopy.light, icon: Sun },
  { value: 'dark', label: settingsCopy.dark, icon: Moon },
  { value: 'system', label: settingsCopy.system, icon: Monitor },
] as const;

const menuRow =
  'h-11 gap-2.5 rounded-md px-3.5 text-sm text-foreground [&_svg]:size-4 [&_svg]:text-[var(--color-text-tertiary)]';

type AccountIdentity = {
  pending: boolean;
  label: string;
  // Shown under the label only when the label is the name.
  email: string | undefined;
  initial: string;
};

function useAccountIdentity(): AccountIdentity {
  const { user } = useSession();
  const identity = useIdentity();
  const email = identity.data?.email;
  const pending = identity.isPending && email === undefined;
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
  if (pending) {
    return {
      pending,
      label: settingsCopy.loadingEmail,
      email: undefined,
      initial: '',
    };
  }
  return {
    pending,
    label: name || (email ?? contextCopy.account),
    email: name ? email : undefined,
    initial: accountInitial(name || (email ?? '')),
  };
}

function useSettingsShortcut() {
  const { active } = useTour();
  const router = useRouter();
  useEffect(() => {
    if (active) return;
    function onKeyDown(event: KeyboardEvent) {
      if (window.innerWidth < 1024) return;
      if (!isSettingsShortcut(event, commandModifier(navigator.platform))) {
        return;
      }
      event.preventDefault();
      router.push(routes.organization);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, router]);
}

// The account row is the way into Settings, so it reads as current there.
export function SidebarAccount({ inSettings }: { inSettings: boolean }) {
  const account = useAccountIdentity();
  useSettingsShortcut();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              aria-label={account.label}
              isActive={inSettings}
              tooltip={{
                children: account.label,
                className: 'hidden min-[1024px]:inline-flex',
              }}
              className="group-data-[collapsible=icon]:size-10! data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <AccountAvatar account={account} presentation="row" />
              <span className="flex min-w-0 flex-1 flex-col text-left group-data-[collapsible=icon]:hidden">
                <AccountLines account={account} presentation="row" />
              </span>
              <ChevronsUpDown
                aria-hidden="true"
                data-icon="inline-end"
                className="ml-auto size-3.5! group-data-[collapsible=icon]:hidden"
              />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <AccountMenu account={account} />
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

// It opens upward from the account row.
function AccountMenu({ account }: { account: AccountIdentity }) {
  const modifier = usePlatformModifier();
  return (
    <DropdownMenuContent
      align="start"
      side="top"
      className="w-72 rounded-md border border-[var(--color-border-menu)] p-0 shadow-[var(--shadow-menu)] ring-0"
    >
      <DropdownMenuLabel className="flex flex-col gap-3 px-3.5 pt-3.5 pb-3 font-normal text-foreground">
        <span className="flex min-w-0 items-center gap-3">
          <AccountAvatar account={account} presentation="menu" />
          <span className="flex min-w-0 flex-col">
            <AccountLines account={account} presentation="menu" />
          </span>
        </span>
        <WorkspaceSummary />
      </DropdownMenuLabel>
      <MenuDivider />
      <DropdownMenuGroup className="py-1">
        <DropdownMenuItem asChild className={menuRow}>
          <Link
            href={routes.organization}
            aria-keyshortcuts={keyShortcut(modifier)}
          >
            <Settings aria-hidden="true" strokeWidth={1.8} />
            {settingsCopy.title}
            {modifier ? (
              <Kbd className="ml-auto">{settingsShortcutLabel(modifier)}</Kbd>
            ) : null}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <MenuDivider />
      <ThemeSwitch />
      <MenuDivider />
      <DropdownMenuGroup className="py-1">
        <DropdownMenuItem
          className={cn(
            menuRow,
            'text-[var(--tone-warning-ink)] [&_svg]:!text-[var(--tone-warning-ink)] focus:bg-[var(--color-bg-highlight)] focus:text-[var(--tone-warning-ink)] not-data-[variant=destructive]:focus:**:text-[var(--tone-warning-ink)]',
          )}
          onSelect={() => startTransition(signOutFromBrowser)}
        >
          <LogOut aria-hidden="true" strokeWidth={1.8} />
          {authCopy.signOut}
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  );
}

function keyShortcut(modifier: CommandModifier | null) {
  if (modifier === 'meta') return 'Meta+Comma';
  if (modifier === 'ctrl') return 'Control+Comma';
  return undefined;
}

function WorkspaceSummary() {
  const { organization, role, workspace } = useOrganization();
  return (
    <span className="flex h-[34px] items-center gap-2 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-2.5">
      <LogoMark
        src={logoDevUrl(workspace.normalizedDomain, 32)}
        name={organization.name}
      />
      <span className="min-w-0 flex-1 truncate text-[13px] leading-[19px] font-medium">
        {organization.name}
      </span>
      <span className="text-xs text-[var(--color-text-tertiary)]">
        {role === 'admin' ? contextCopy.admin : contextCopy.member}
      </span>
    </span>
  );
}

// Choosing a theme keeps the menu open, so the switch shows the new choice.
function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenuGroup className="flex flex-col gap-2 px-3.5 pt-[11px] pb-3.5">
      <DropdownMenuLabel className="p-0 text-xs leading-[17px] font-medium text-[var(--color-text-tertiary)]">
        {settingsCopy.theme}
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={theme === 'dark' || theme === 'system' ? theme : 'light'}
        onValueChange={setTheme}
        className="grid h-[34px] w-full min-w-0 grid-cols-3 overflow-hidden rounded-md bg-[var(--color-bg-surface-2)] p-[3px]"
      >
        {themeChoices.map((choice) => (
          <DropdownMenuRadioItem
            key={choice.value}
            value={choice.value}
            onSelect={(event) => event.preventDefault()}
            className="h-7 min-h-0 min-w-0 justify-center gap-1 overflow-hidden rounded-md px-1 pr-0 pl-0 text-xs font-medium text-[var(--color-text-tertiary)] focus:bg-transparent focus:text-foreground data-[state=checked]:bg-[var(--color-bg-canvas)] data-[state=checked]:text-foreground data-[state=checked]:shadow-[var(--shadow-segment)] [&>[data-slot=dropdown-menu-radio-item-indicator]]:hidden"
          >
            <choice.icon
              aria-hidden="true"
              strokeWidth={2}
              className="size-3.5"
            />
            {choice.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
}

function AccountAvatar({
  account,
  presentation,
}: {
  account: AccountIdentity;
  presentation: 'row' | 'menu';
}) {
  if (account.pending) {
    return (
      <Skeleton
        aria-hidden="true"
        className={cn(
          'rounded-md',
          presentation === 'menu' ? 'size-9' : 'size-8',
        )}
      />
    );
  }
  return (
    <Avatar
      className={cn('after:border-0', presentation === 'menu' && 'size-9')}
    >
      <AvatarFallback
        className={cn(
          'bg-[var(--color-bg-avatar)] font-numeric text-[var(--color-text-on-accent)]',
          presentation === 'menu' && 'text-[15px] font-semibold',
        )}
      >
        {account.initial}
      </AvatarFallback>
    </Avatar>
  );
}

function AccountLines({
  account,
  presentation,
}: {
  account: AccountIdentity;
  presentation: 'row' | 'menu';
}) {
  if (account.pending) {
    return (
      <span role="status" className="inline-flex">
        <span className="sr-only">{settingsCopy.loadingEmail}</span>
        <Skeleton aria-hidden="true" className="h-4 w-32" />
      </span>
    );
  }
  return (
    <>
      <span
        className={cn(
          'truncate text-sm',
          presentation === 'menu'
            ? 'font-semibold'
            : 'font-medium text-sidebar-foreground',
        )}
      >
        {account.label}
      </span>
      {account.email ? (
        <span
          className={cn(
            'truncate text-xs text-[var(--color-text-tertiary)]',
            presentation === 'menu' ? 'leading-[17px]' : 'leading-4',
          )}
        >
          {account.email}
        </span>
      ) : null}
    </>
  );
}

function MenuDivider() {
  return (
    <DropdownMenuSeparator className="mx-0 my-0 bg-[var(--color-border-subtle)]" />
  );
}
