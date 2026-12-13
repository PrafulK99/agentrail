import type { ComponentProps } from 'react';

import { cn } from '../lib/utils';

/**
 * The selection pill that floats over a list while rows are ticked: a count,
 * a divider, the bulk actions and a clear. The inverse tone is the navy bulk
 * bar (bottom centre, Workflows and Standalone scenarios); the surface tone is
 * a card-coloured pill. It is a labelled region, so give it an aria-label.
 * Render it only while there is a selection; it slides up as it enters.
 */
function FloatingBar({
  tone = 'inverse',
  placement = 'bottom-center',
  className,
  ...props
}: ComponentProps<'div'> & {
  tone?: 'inverse' | 'surface';
  placement?: 'bottom-center' | 'bottom-right';
  'aria-label': string;
}) {
  return (
    <div
      role="region"
      data-slot="floating-bar"
      data-tone={tone}
      className={cn(
        'fixed bottom-6 z-40 inline-flex items-center gap-2 rounded-md pr-2 pl-3.5 text-[13px] whitespace-nowrap animate-in fade-in-0 slide-in-from-bottom-2 duration-[var(--motion-menu-in)] ease-out motion-reduce:animate-none',
        placement === 'bottom-center' ? 'left-1/2 -translate-x-1/2' : 'right-6',
        tone === 'inverse'
          ? 'h-11 bg-[var(--color-bg-accent)] text-[var(--color-text-on-accent)] shadow-[var(--shadow-toast)]'
          : 'h-10 border border-[var(--color-border-default)] bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-menu)]',
        className,
      )}
      {...props}
    />
  );
}

// The leading count, such as "2 selected"; the caller writes the words.
function FloatingBarCount({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="floating-bar-count"
      className={cn('font-medium', className)}
      {...props}
    />
  );
}

// The upright rule between the count and the actions, in 20% of the bar's ink.
function FloatingBarSeparator({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-slot="floating-bar-separator"
      className={cn(
        'mx-0.5 h-5 w-px bg-[color-mix(in_srgb,currentColor_20%,transparent)]',
        className,
      )}
    />
  );
}

export { FloatingBar, FloatingBarCount, FloatingBarSeparator };
