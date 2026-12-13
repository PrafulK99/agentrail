'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import Link from 'next/link';
import { Bot, Database, Users, type LucideIcon } from 'lucide-react';
import type { SettingsOverviewResponse } from '@agentrail/contracts';
import {
  SystemBanner,
  SystemBannerAction,
  SystemBannerStep,
} from '@agentrail/ui/components/banner';
import { useEditionBanners } from '@edition/destinations';
import { useSettingsOverview } from '../../api/settings-overview/queries';
import { contextCopy } from '../../features/context/copy';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';

const copy = contextCopy.banners;

// How long each message shows before the next true one takes its place.
export const BANNER_ROTATION_MS = 30_000;

export type BannerTone = NonNullable<
  ComponentProps<typeof SystemBanner>['tone']
>;

export type ShellBanner = {
  id: string;
  /** The 14px icon before the title. */
  icon: LucideIcon;
  tone: BannerTone;
  title: string;
  detail?: string;
  action?: { label: string; href: string; external: boolean };
};

/**
 * Core's setup messages, most urgent first; they are available to Admins.
 * An edition's own messages come before these (`useEditionBanners`).
 */
export function shellBanners(
  overview: SettingsOverviewResponse | undefined,
  isAdmin: boolean,
): ShellBanner[] {
  const banners: ShellBanner[] = [];
  if (!isAdmin || overview === undefined) return banners;
  const silent = overview.sources.awaitingFirstEvent;
  if (silent > 0) {
    banners.push({
      id: 'sources-silent',
      icon: Database,
      tone: 'warning',
      title: copy.sourcesSilent(silent),
      detail: copy.sourcesSilentDetail,
      action: {
        label: copy.reviewSources,
        href: routes.sources,
        external: false,
      },
    });
  }
  if (overview.agents.connected === 0) {
    banners.push({
      id: 'no-agent',
      icon: Bot,
      tone: 'accent',
      title: copy.noAgent,
      action: {
        label: copy.connectAgent,
        href: routes.agents,
        external: false,
      },
    });
  }
  if (overview.members.active === 1) {
    banners.push({
      id: 'one-member',
      icon: Users,
      tone: 'accent',
      title: copy.oneMember,
      detail: copy.oneMemberDetail,
      action: { label: copy.inviteTeam, href: routes.members, external: false },
    });
  }
  return banners;
}

export function useShellBanners(): ShellBanner[] {
  const { role } = useOrganization();
  const isAdmin = role === 'admin';
  const edition = useEditionBanners();
  const overview = useSettingsOverview(isAdmin).data;
  return [...edition, ...shellBanners(overview, isAdmin)];
}

/**
 * The 36px strip above the whole app. It shows one message at a time and
 * moves to the next every thirty seconds while two or more are true; pointing
 * at it or focusing inside it holds the current one. With two or more, an
 * arrow at each end steps back or forward, and a step starts the thirty
 * seconds again. One message stays put and has no arrows.
 * It has no close button: a message goes when its condition does.
 */
export function SystemBanners({
  banners,
}: {
  banners: readonly ShellBanner[];
}) {
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const total = banners.length;
  const paused = hovered || focused;

  // A timeout rather than an interval: every change of message, rotated or
  // stepped, schedules the next one a full thirty seconds out.
  useEffect(() => {
    if (total < 2 || paused) return;
    const timer = window.setTimeout(
      () => setIndex((current) => (current + 1) % total),
      BANNER_ROTATION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [index, total, paused]);

  const banner = banners[index % Math.max(total, 1)];
  if (!banner) return null;
  const step = (by: 1 | -1) =>
    setIndex((current) => (current + by + total) % total);
  const canStep = total > 1;
  return (
    <section
      aria-label={copy.label}
      className="shrink-0"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocused(false);
      }}
    >
      <SystemBanner
        data-banner={banner.id}
        icon={banner.icon}
        tone={banner.tone}
        title={banner.title}
        {...(banner.detail ? { detail: banner.detail } : {})}
        action={banner.action ? <BannerAction {...banner.action} /> : undefined}
        previous={
          canStep ? (
            <SystemBannerStep
              direction="previous"
              label={copy.previous}
              onClick={() => step(-1)}
            />
          ) : undefined
        }
        next={
          canStep ? (
            <SystemBannerStep
              direction="next"
              label={copy.next}
              onClick={() => step(1)}
            />
          ) : undefined
        }
      />
    </section>
  );
}

function BannerAction({
  label,
  href,
  external,
}: NonNullable<ShellBanner['action']>) {
  return (
    <SystemBannerAction asChild>
      {external ? (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ) : (
        <Link href={href}>{label}</Link>
      )}
    </SystemBannerAction>
  );
}
