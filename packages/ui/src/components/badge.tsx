import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '../lib/utils';

// Neutral reads as "Edited by you", accent as "Researched" or "Regressed",
// warning as "Empty", success as "Fastest", error as a failure; info and
// mention are plain tints, such as one product's tag among several. `line` adds a
// 1px border in the tone's line colour ("Low sample", a status code); `xs` is
// the 16px chip for "New" on a tab. A `label` can take a warning or error tone
// (a console WARN or ERROR level).
const badgeVariants = cva(
  'inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 rounded-md border border-transparent px-1.5 text-xs leading-4 font-medium whitespace-nowrap transition-colors [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-3',
  {
    variants: {
      variant: {
        neutral: 'bg-[var(--badge-neutral-bg)] text-[var(--badge-neutral-ink)]',
        accent: 'bg-[var(--color-bg-soft)] text-[var(--color-text-primary)]',
        warning: 'bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
        success: 'bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]',
        error: 'bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
        mention: 'bg-[var(--tone-mention-bg)] text-[var(--tone-mention-ink)]',
        info: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]',
        // An outlined read-only chip, such as an audience.
        outline:
          'h-6 border-[var(--color-border-button)] px-2.5 font-normal text-[var(--color-text-primary)]',
        // A kind or a source, set in capitals the way code labels are. One that
        // is a link darkens under the pointer.
        label:
          'border-[var(--color-border-button)] font-mono text-[11px] tracking-wider text-[var(--color-text-secondary)] uppercase [a&]:hover:text-[var(--color-text-primary)]',
      },
      size: {
        default: '',
        xs: 'h-4 px-[5px] text-[11px] leading-[14px] [&_svg:not([class*="size-"])]:size-2.5',
      },
      line: {
        true: '',
        false: '',
      },
      tone: {
        default: '',
        warning: '',
        error: '',
      },
    },
    compoundVariants: [
      {
        line: true,
        variant: 'neutral',
        className: 'border-[var(--color-border-button)]',
      },
      {
        line: true,
        variant: 'accent',
        className: 'border-[var(--color-border-soft)]',
      },
      {
        line: true,
        variant: 'warning',
        className: 'border-[var(--tone-warning-line)]',
      },
      {
        line: true,
        variant: 'success',
        className: 'border-[var(--tone-success-line)]',
      },
      {
        line: true,
        variant: 'error',
        className: 'border-[var(--tone-error-line)]',
      },
      {
        variant: 'label',
        tone: 'warning',
        className:
          'border-[var(--tone-warning-line)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]',
      },
      {
        variant: 'label',
        tone: 'error',
        className:
          'border-[var(--tone-error-line)] bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]',
      },
    ],
    defaultVariants: {
      variant: 'neutral',
      size: 'default',
      line: false,
      tone: 'default',
    },
  },
);

function Badge({
  className,
  variant = 'neutral',
  size = 'default',
  line = false,
  tone = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span';

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-size={size}
      className={cn(badgeVariants({ variant, size, line, tone }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
