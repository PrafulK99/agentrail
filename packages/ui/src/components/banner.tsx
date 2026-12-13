import type { ComponentProps, ReactNode } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { Slot } from 'radix-ui';

import { cn } from '../lib/utils';
import { Badge } from './badge';
import { Button } from './button';

const bannerCopy = { dismiss: 'Dismiss' } as const;

const systemBannerTones = {
  accent: 'bg-[var(--color-bg-accent)] text-[var(--color-text-on-accent)]',
  danger:
    'bg-[var(--color-bg-danger-solid)] text-[var(--color-text-on-accent)]',
  warning:
    'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)] not-dark:border-b not-dark:border-[var(--tone-warning-line)] not-dark:[&_[data-variant=inverse]]:border-[var(--color-border-warning)] not-dark:[&_[data-variant=inverse]:hover]:bg-[var(--color-bg-highlight)] dark:[&_[data-variant=inverse]]:border-[var(--tone-warning-line)] [&_[data-slot=button]:focus-visible]:outline-[var(--tone-warning-ink)]',
} as const;

/**
 * The 36px strip above the app: an optional 14px icon,
 * a title, an optional detail after a separator, and one call to action. It
 * has no close button; the shell decides when it shows and what it rotates
 * through. With `previous` and `next` (two SystemBannerStep buttons) it holds
 * a step arrow at each end.
 */
function SystemBanner({
  icon: Icon,
  title,
  tone = 'accent',
  detail,
  action,
  previous,
  next,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'title' | 'children'> & {
  /** Decorative: the title says what the message is. */
  icon?: LucideIcon;
  title: string;
  tone?: keyof typeof systemBannerTones;
  detail?: string;
  /** One SystemBannerAction. */
  action?: ReactNode;
  /** A SystemBannerStep pinned to the left end. */
  previous?: ReactNode;
  /** A SystemBannerStep pinned to the right end. */
  next?: ReactNode;
}) {
  return (
    <div
      data-slot="system-banner"
      data-tone={tone}
      className={cn(
        'relative flex h-9 w-full items-center justify-center gap-2.5 px-4 text-xs leading-4',
        (previous || next) && 'px-11',
        systemBannerTones[tone],
        className,
      )}
      {...props}
    >
      {Icon ? (
        <Icon
          aria-hidden="true"
          data-slot="system-banner-icon"
          className="size-3.5 shrink-0"
        />
      ) : null}
      <span className="truncate font-semibold">{title}</span>
      {detail ? (
        <>
          <span aria-hidden="true" className="shrink-0">
            ·
          </span>
          <span className="truncate">{detail}</span>
        </>
      ) : null}
      {action ? (
        <span className="flex shrink-0 items-center">{action}</span>
      ) : null}
      {previous ? (
        <span className="absolute inset-y-0 left-2 flex items-center">
          {previous}
        </span>
      ) : null}
      {next ? (
        <span className="absolute inset-y-0 right-2 flex items-center">
          {next}
        </span>
      ) : null}
    </div>
  );
}

// A step arrow at one end of the system banner. It takes the banner's own ink,
// so it reads on every tone; `label` names it for assistive technology.
function SystemBannerStep({
  direction,
  label,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children' | 'variant' | 'size'> & {
  direction: 'previous' | 'next';
  label: string;
}) {
  const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
  return (
    <Button
      type="button"
      variant="inverse-ghost"
      size="icon-xs"
      aria-label={label}
      data-step={direction}
      className={cn(
        'size-6 text-current opacity-80 hover:bg-[color-mix(in_srgb,currentColor_12%,transparent)] hover:text-current hover:opacity-100 focus-visible:outline-current',
        className,
      )}
      {...props}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}

// The system banner's call to action: an xs inverse button with an arrow.
// With `asChild` it is the link passed in, the arrow placed inside it.
function SystemBannerAction({
  children,
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="inverse"
      size="xs"
      className={cn('leading-none', className)}
      {...props}
    >
      <Slot.Slottable>{children}</Slot.Slottable>
      <ArrowRight aria-hidden="true" />
    </Button>
  );
}

/**
 * One line of release news on the accent surface: a "New" chip, the message,
 * an outline button and a dismiss.
 */
function AnnouncementBanner({
  chip,
  title,
  detail,
  action,
  onDismiss,
  dismissLabel = bannerCopy.dismiss,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'title' | 'children'> & {
  /** The chip text, such as "New". */
  chip: string;
  title: string;
  detail?: string;
  /** One AnnouncementBannerAction. */
  action?: ReactNode;
  onDismiss: () => void;
  dismissLabel?: string;
}) {
  return (
    <div
      data-slot="announcement-banner"
      className={cn(
        'flex h-[42px] w-full items-center gap-2.5 rounded-md bg-[var(--color-bg-accent)] pr-2 pl-3.5 text-[13px] leading-[18px] text-[var(--color-text-on-accent)]',
        className,
      )}
      {...props}
    >
      <Badge
        size="xs"
        className="bg-[var(--color-text-on-accent)] font-numeric tracking-[0.08em] text-[var(--palette-warm-ink)] uppercase"
      >
        {chip}
      </Badge>
      <span className="shrink-0 font-semibold">{title}</span>
      {detail ? (
        <span className="min-w-0 truncate text-[color-mix(in_srgb,var(--color-text-on-accent)_80%,transparent)]">
          {detail}
        </span>
      ) : null}
      <span className="flex-1" />
      {action}
      <Button
        type="button"
        variant="inverse-ghost"
        size="icon-xs"
        onClick={onDismiss}
      >
        <XIcon aria-hidden="true" />
        <span className="sr-only">{dismissLabel}</span>
      </Button>
    </div>
  );
}

// The announcement's outline button on the accent surface, with an arrow.
function AnnouncementBannerAction({
  children,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button variant="inverse-outline" size="xs" {...props}>
      {children}
      <ArrowRight aria-hidden="true" />
    </Button>
  );
}

export {
  AnnouncementBanner,
  AnnouncementBannerAction,
  SystemBanner,
  SystemBannerAction,
  SystemBannerStep,
};
