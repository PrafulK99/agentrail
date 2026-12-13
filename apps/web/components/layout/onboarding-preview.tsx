'use client';

import { useEffect, useRef, useState } from 'react';
import type { IntegrationProvider } from '@agentrail/contracts';
import { useSession } from '@agentrail/web-auth';
import { buttonVariants } from '@agentrail/ui/components/button';
import { Kbd } from '@agentrail/ui/components/kbd';
import { LogoMark } from '@agentrail/ui/components/logo-mark';
import { cn } from '@agentrail/ui/lib/utils';
import { ArrowUp, ChevronsUpDown, PanelLeft } from 'lucide-react';
import { useIdentity } from '../../api/context/queries';
import { contextCopy } from '../../features/context/copy';
import { commandShortcutLabel } from '../../features/command-search/destinations';
import { commandSearchCopy } from '../../features/command-search/copy';
import { usePlatformModifier } from '../../features/command-search/use-platform-modifier';
import { homeCopy } from '../../features/home/copy';
import { askSuggestions, quickActions } from '../../features/home/model';
import { integrationsCopy } from '../../features/integrations/copy';
import { onboardingCopy } from '../../features/onboarding/copy';
import { settingsCopy } from '../../features/settings/copy';
import {
  sidebarNavigation,
  visibleDestinationGroups,
  type NavigationItem,
} from './sidebar-navigation';
import { accountInitial } from './sidebar-chrome';
import { SidebarSearch } from './sidebar-icons';

type Scene = 'home' | 'to-integrations' | 'integrations';

const logos: Record<IntegrationProvider, string> = {
  github: '/integrations/github.svg',
  slack: '/integrations/slack.svg',
  linear: '/integrations/linear.svg',
};

const tools: {
  provider: IntegrationProvider;
  group: string;
  hint: string;
}[] = [
  {
    provider: 'github',
    group: integrationsCopy.groups.codeHosts.title,
    hint: integrationsCopy.groups.codeHosts.hint,
  },
  {
    provider: 'slack',
    group: integrationsCopy.groups.notifications.title,
    hint: integrationsCopy.groups.notifications.hint,
  },
  {
    provider: 'linear',
    group: integrationsCopy.groups.issueTrackers.title,
    hint: integrationsCopy.groups.issueTrackers.hint,
  },
];

const tileClassName = {
  implement: 'bg-[var(--tag-implement-bg)] text-[var(--tag-implement-ink)]',
  installation:
    'bg-[var(--tag-installation-bg)] text-[var(--tag-installation-ink)]',
  troubleshooting:
    'bg-[var(--tag-troubleshooting-bg)] text-[var(--tag-troubleshooting-ink)]',
  error: 'bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
} as const;

const hintKbdClassName =
  'h-[18px] min-w-[18px] rounded-[3px] border-border bg-muted px-1 font-sans text-[11px] font-normal text-muted-foreground';

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function usePrompt(company: string, running: boolean) {
  const companyRef = useRef(company);
  const [text, setText] = useState('');
  useEffect(() => {
    companyRef.current = company;
  }, [company]);
  useEffect(() => {
    if (!running) return;
    if (reducedMotion()) {
      const timeout = window.setTimeout(() => {
        const [first] = onboardingCopy.preview.questions(companyRef.current);
        setText(first);
      }, 0);
      return () => window.clearTimeout(timeout);
    }
    let cancelled = false;
    let index = 0;
    let typed = '';
    let deleting = false;
    let timeout = 0;
    const tick = () => {
      if (cancelled) return;
      const questions = onboardingCopy.preview.questions(companyRef.current);
      const question = questions[index % questions.length] ?? questions[0];
      if (!deleting) {
        typed = question.slice(0, typed.length + 1);
        setText(typed);
        if (typed === question) {
          deleting = true;
          timeout = window.setTimeout(tick, 1800);
          return;
        }
        timeout = window.setTimeout(tick, 38 + Math.random() * 40);
        return;
      }
      typed = typed.slice(0, -1);
      setText(typed);
      if (!typed) {
        deleting = false;
        index += 1;
        timeout = window.setTimeout(tick, 380);
        return;
      }
      timeout = window.setTimeout(tick, 18);
    };
    timeout = window.setTimeout(tick, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [running]);
  return text;
}

type Frame = {
  collapsed: boolean;
  view: 'home' | 'integrations';
  leavingHome: boolean;
  entering: boolean;
};

function homeFrame(): Frame {
  return {
    collapsed: false,
    view: 'home',
    leavingHome: false,
    entering: false,
  };
}

function integrationsFrame(entering: boolean): Frame {
  return {
    collapsed: true,
    view: 'integrations',
    leavingHome: false,
    entering,
  };
}

function useScene(scene: Scene) {
  const [transition, setTransition] = useState<Frame>(homeFrame);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (scene === 'integrations') {
      const timeout = window.setTimeout(
        () => setSettled(true),
        reducedMotion() ? 0 : 2600,
      );
      return () => window.clearTimeout(timeout);
    }
    if (scene !== 'to-integrations') return;
    if (reducedMotion()) {
      const timeout = window.setTimeout(
        () => setTransition(integrationsFrame(false)),
        0,
      );
      return () => window.clearTimeout(timeout);
    }
    const timers = [
      window.setTimeout(
        () =>
          setTransition((current) => ({
            ...current,
            collapsed: true,
            leavingHome: true,
          })),
        420,
      ),
      window.setTimeout(() => setTransition(integrationsFrame(true)), 1200),
      window.setTimeout(
        () => setTransition((current) => ({ ...current, entering: false })),
        3800,
      ),
    ];
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [scene]);
  if (scene === 'home') return homeFrame();
  if (scene === 'integrations') return integrationsFrame(!settled);
  return transition;
}

export function OnboardingPreview({
  workspaceName,
  companyName,
  scene,
  connected,
}: {
  workspaceName: string;
  companyName: string;
  scene: Scene;
  connected?: Partial<Record<IntegrationProvider, boolean>>;
}) {
  const frame = useScene(scene);
  const prompt = usePrompt(companyName, frame.view === 'home');

  return (
    <aside
      aria-hidden="true"
      className="relative hidden min-h-0 w-1/2 shrink-0 overflow-hidden bg-[var(--color-bg-subtle)] min-[1100px]:block"
    >
      <div className="absolute top-8 left-8 right-0 bottom-0 overflow-hidden border-t border-l border-[var(--color-border-subtle)] bg-background shadow-[0_16px_40px_rgb(14_26_58/0.08)]">
        <div className="flex h-full w-[1280px]">
          <PreviewSidebar
            workspaceName={workspaceName}
            collapsed={frame.collapsed}
            homeActive={frame.view === 'home'}
          />
          {frame.view === 'home' ? (
            <HomePane
              companyName={companyName}
              prompt={prompt}
              leaving={frame.leavingHome}
            />
          ) : (
            <IntegrationsPane entering={frame.entering} connected={connected} />
          )}
        </div>
      </div>
    </aside>
  );
}

function PreviewSidebar({
  workspaceName,
  collapsed,
  homeActive,
}: {
  workspaceName: string;
  collapsed: boolean;
  homeActive: boolean;
}) {
  const modifier = usePlatformModifier();
  return (
    <div
      className={cn(
        'flex h-full shrink-0 flex-col overflow-hidden border-r border-[var(--color-border-subtle)] bg-background transition-[width] duration-700 ease-[cubic-bezier(0.4,0,0.2,1)]',
        collapsed ? 'w-[3.75rem]' : 'w-[15rem]',
      )}
    >
      <div
        className={cn(
          'flex h-14 shrink-0 items-center border-b border-[var(--color-border-subtle)] px-2.5',
          collapsed && 'justify-center',
        )}
      >
        {collapsed ? null : (
          <div className="flex h-9 min-w-0 flex-1 items-center gap-2.5 px-1.5">
            <LogoMark
              src={undefined}
              name={workspaceName}
              className="size-7 rounded-sm"
            />
            <span
              key={workspaceName}
              className="min-w-0 flex-1 truncate text-left text-sm text-sidebar-foreground motion-safe:animate-onboarding-live"
            >
              {workspaceName}
            </span>
            <ChevronsUpDown
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--color-icon-secondary)]"
            />
          </div>
        )}
        <PanelLeft
          aria-hidden="true"
          strokeWidth={1.8}
          className="size-4 shrink-0 text-[var(--color-icon-secondary)]"
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden px-2.5 py-3">
        <div
          className={cn(
            'flex h-8 items-center gap-2 overflow-hidden rounded-md bg-background p-2 text-sm shadow-[0_0_0_1px_var(--sidebar-border)]',
            collapsed && 'size-9 justify-center p-2',
          )}
        >
          <SidebarSearch aria-hidden="true" className="size-4 shrink-0" />
          {collapsed ? null : (
            <span className="flex min-w-0 flex-1 items-center gap-2 text-sidebar-foreground">
              {commandSearchCopy.label}
              {modifier ? (
                <kbd className="ml-auto font-sans text-xs">
                  {commandShortcutLabel(modifier)}
                </kbd>
              ) : null}
            </span>
          )}
        </div>
        {visibleDestinationGroups(new Set()).map((group) => (
          <div key={group[0]?.href ?? 'group'}>
            <NavDivider />
            <div className="flex flex-col gap-0.5">
              {group.map((item) => (
                <NavRow
                  key={item.href}
                  item={item}
                  collapsed={collapsed}
                  active={homeActive && item.href === '/home'}
                />
              ))}
            </div>
          </div>
        ))}
        <NavDivider />
        <NavRow item={sidebarNavigation.setup} collapsed={collapsed} />
      </div>
      <PreviewAccount collapsed={collapsed} inSettings={!homeActive} />
    </div>
  );
}

function PreviewAccount({
  collapsed,
  inSettings,
}: {
  collapsed: boolean;
  inSettings: boolean;
}) {
  const { user } = useSession();
  const identity = useIdentity();
  const email = identity.data?.email;
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
  const label = name || email || '';
  const initial = accountInitial(email ?? name);
  return (
    <div
      className={cn(
        'mt-auto flex h-12 shrink-0 items-center gap-2 overflow-hidden px-2.5',
        collapsed && 'justify-center px-0',
        inSettings && 'bg-sidebar-accent',
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-avatar)] text-xs font-medium text-[var(--color-text-on-accent)]">
        {initial}
      </span>
      {collapsed ? null : (
        <span className="min-w-0 flex-1 text-left">
          <span className="block truncate text-sm text-sidebar-foreground">
            {label}
          </span>
          {name && email ? (
            <span className="block truncate text-xs text-muted-foreground">
              {email}
            </span>
          ) : null}
        </span>
      )}
    </div>
  );
}

function NavDivider() {
  return (
    <div className="px-2 py-2.5">
      <div className="h-px bg-[var(--color-border-subtle)]" />
    </div>
  );
}

function NavRow({
  item,
  collapsed,
  active,
}: {
  item: NavigationItem;
  collapsed: boolean;
  active?: boolean;
}) {
  const Icon = item.icon;
  return (
    <div
      className={cn(
        'flex h-8 items-center gap-2 overflow-hidden rounded-md p-2 text-sm whitespace-nowrap text-sidebar-foreground',
        active &&
          'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
        collapsed && 'size-9 justify-center p-2',
      )}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {collapsed ? null : <span className="truncate">{item.label}</span>}
    </div>
  );
}

function CompanyLine({ name }: { name: string }) {
  const subtitle = homeCopy.subtitle(name);
  const token = `about ${name},`;
  const at = subtitle.indexOf(token);
  if (at < 0) return subtitle;
  const start = at + 'about '.length;
  return (
    <>
      {subtitle.slice(0, start)}
      <span key={name} className="motion-safe:animate-onboarding-live">
        {name}
      </span>
      {subtitle.slice(start + name.length)}
    </>
  );
}

function HomePane({
  companyName,
  prompt,
  leaving,
}: {
  companyName: string;
  prompt: string;
  leaving: boolean;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <PageHeader title={contextCopy.home} />
      <div
        className={cn(
          'px-10 py-8 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.4,0,0.2,1)]',
          leaving && '-translate-y-1 opacity-0',
        )}
      >
        <div className="flex w-full max-w-[640px] flex-col pt-10">
          <h2 className="text-[30px] leading-[38px] font-semibold tracking-[-0.7px]">
            {homeCopy.greeting(null)}
          </h2>
          <p className="mt-1.5 text-[14px] leading-[22px] text-muted-foreground">
            <CompanyLine name={companyName} />
          </p>
          <AskField prompt={prompt} />
          <ul className="mt-4 flex flex-wrap gap-1.5">
            {quickActions.map((action) => (
              <li
                key={action.href}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                <action.icon aria-hidden="true" className="size-[13px]" />
                {action.label}
              </li>
            ))}
          </ul>
          <div className="mt-12 flex flex-col gap-3">
            <p className="text-[12px] font-medium text-muted-foreground">
              {homeCopy.ask.title}
            </p>
            <ul className="grid grid-cols-2 gap-2.5">
              {askSuggestions.map((suggestion) => (
                <li
                  key={suggestion.text}
                  className="flex h-[146px] flex-col rounded-[4px] border border-[var(--color-border-subtle)] bg-card px-[18px] pt-4 pb-[18px]"
                >
                  <span
                    className={cn(
                      'flex size-8 items-center justify-center rounded-[4px]',
                      tileClassName[suggestion.tile],
                    )}
                  >
                    <suggestion.icon aria-hidden="true" className="size-4" />
                  </span>
                  <span className="mt-[18px] text-[14px] leading-5 font-medium tracking-[-0.1px]">
                    {suggestion.text}
                  </span>
                  <span className="mt-1 text-[13px] leading-[18px] text-muted-foreground">
                    {suggestion.description}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

function AskField({ prompt }: { prompt: string }) {
  return (
    <div className="mt-12 flex h-[116px] flex-col rounded-[4px] border border-border bg-card px-[18px] pt-3.5 pb-3 shadow-[0_8px_14px_rgb(14_26_58/0.06),0_1px_1px_rgb(14_26_58/0.04)]">
      <p className="h-6 text-[15px] text-foreground">
        {prompt ? (
          <>
            {prompt}
            <i className="ml-px inline-block h-4 w-px translate-y-0.5 bg-foreground motion-safe:animate-onboarding-caret" />
          </>
        ) : (
          <span className="text-[var(--color-text-tertiary)]">
            {homeCopy.composer.askPlaceholder}
          </span>
        )}
      </p>
      <div className="mt-auto flex items-center gap-2">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-muted-foreground">
          <Kbd className={hintKbdClassName}>{homeCopy.composer.slash}</Kbd>
          {homeCopy.composer.commands}
          <Kbd className={cn(hintKbdClassName, 'ml-1.5 min-w-[30px]')}>
            {homeCopy.composer.tab}
          </Kbd>
          {homeCopy.composer.search}
        </p>
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-[4px]',
            prompt
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground',
          )}
        >
          <ArrowUp aria-hidden="true" className="size-[15px]" />
        </span>
      </div>
    </div>
  );
}

function PageHeader({ title, parent }: { title: string; parent?: string }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--color-border-subtle)] pr-6 pl-8 text-sm text-muted-foreground">
      {parent ? (
        <>
          <span>{parent}</span>
          <span aria-hidden="true">/</span>
        </>
      ) : null}
      <span className="font-semibold text-foreground">{title}</span>
    </header>
  );
}

function IntegrationsPane({
  entering,
  connected,
}: {
  entering: boolean;
  connected: Partial<Record<IntegrationProvider, boolean>> | undefined;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <PageHeader title={integrationsCopy.title} parent={settingsCopy.title} />
      <div className="px-10 py-8">
        {tools.map((tool, index) => (
          <section
            key={tool.provider}
            className={cn(
              'grid grid-cols-[264px_minmax(0,1fr)] gap-8 border-b border-[var(--color-border-subtle)] py-7',
              entering && 'motion-safe:animate-onboarding-rise',
            )}
            style={
              entering
                ? { animationDelay: `${0.24 + index * 0.14}s` }
                : undefined
            }
          >
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-sm leading-5 font-semibold">{tool.group}</h2>
              <p className="text-[13px] leading-[19px] text-muted-foreground">
                {tool.hint}
              </p>
            </div>
            <VendorRow
              provider={tool.provider}
              connected={Boolean(connected?.[tool.provider])}
            />
          </section>
        ))}
      </div>
    </div>
  );
}

function VendorRow({
  provider,
  connected,
}: {
  provider: IntegrationProvider;
  connected: boolean;
}) {
  return (
    <div className="flex min-h-[72px] w-full items-center gap-3 rounded-md border border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] px-[15px] py-[15px]">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-[var(--color-bg-subtle)]">
        {/* Same static vendor marks as the Integrations cards. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt=""
          src={logos[provider]}
          width={24}
          height={24}
          className={provider === 'github' ? 'dark:invert' : undefined}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <p className="text-sm leading-5 font-medium">
            {integrationsCopy.vendors[provider]}
          </p>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs leading-[17px] font-medium',
              connected
                ? 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]'
                : 'bg-[var(--badge-neutral-bg)] text-[var(--badge-neutral-ink)]',
            )}
          >
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-current"
            />
            {connected
              ? integrationsCopy.connected
              : integrationsCopy.notConnected}
          </span>
        </div>
        <p className="truncate text-xs leading-[17px] text-muted-foreground">
          {integrationsCopy.vendorHints[provider]}
        </p>
      </div>
    </div>
  );
}
