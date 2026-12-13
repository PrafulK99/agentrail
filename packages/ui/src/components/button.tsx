import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '../lib/utils';
import { Spinner } from './spinner';

// Primary is the navy call to action (Raise PR, Save, Apply). Secondary and
// outline rest on a light border; the accent border is the hover and open
// state. Outline is transparent, for a brief's call to action. Soft copies
// steps or snippets. Ghost is a text action (Clear, All projects). Danger
// deletes; destructive confirms a deletion inside a dialog. The inverse
// variants sit on navy surfaces (a banner, a floating bar, a tour card):
// inverse is the solid call to action, inverse-outline the quiet one and
// inverse-ghost a text action. Secondary, outline and ghost show aria-pressed
// as a toggle's on state.
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-60 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        primary:
          'bg-[var(--color-bg-accent)] text-[var(--color-text-on-accent)] hover:bg-[var(--color-bg-accent-hover)]',
        secondary:
          'border-[var(--color-border-button)] bg-[var(--color-bg-canvas)] text-[var(--color-text-primary)] hover:border-[var(--color-border-accent)] hover:bg-[var(--color-bg-highlight)] data-[state=open]:border-[var(--color-border-accent)] aria-pressed:border-[var(--color-border-accent)] aria-pressed:bg-[var(--color-bg-selected)]',
        outline:
          'border-[var(--color-border-button)] bg-transparent text-[var(--color-text-primary)] hover:border-[var(--color-border-accent)] hover:bg-[var(--color-bg-highlight)] data-[state=open]:border-[var(--color-border-accent)] aria-pressed:border-[var(--color-border-accent)] aria-pressed:bg-[var(--color-bg-selected)]',
        soft: 'border-[var(--color-border-soft)] bg-[var(--color-bg-soft)] text-[var(--color-text-primary)] hover:border-[var(--color-border-control)]',
        ghost:
          'bg-transparent font-normal text-[var(--color-text-muted-strong)] hover:bg-[var(--color-bg-highlight)] hover:text-[var(--color-text-primary)] aria-pressed:border-[var(--color-border-accent)] aria-pressed:bg-[var(--color-bg-selected)] aria-pressed:text-[var(--color-text-primary)]',
        danger:
          'border-[var(--color-border-danger-soft)] bg-[var(--color-bg-canvas)] text-[var(--color-text-danger-strong)] hover:bg-[var(--tone-error-bg)]',
        destructive:
          'bg-[var(--color-bg-danger-solid)] text-[var(--color-text-on-accent)] hover:opacity-90',
        link: 'text-[var(--color-text-accent)] underline-offset-4 hover:underline',
        inverse:
          'bg-[var(--color-text-on-accent)] text-[var(--palette-warm-ink)] hover:bg-[color-mix(in_srgb,var(--color-text-on-accent)_88%,transparent)] focus-visible:outline-[var(--color-text-on-accent)]',
        'inverse-outline':
          'border-[color-mix(in_srgb,var(--color-text-on-accent)_14%,transparent)] bg-[color-mix(in_srgb,var(--color-text-on-accent)_8%,transparent)] text-[var(--color-text-on-accent)] hover:bg-[color-mix(in_srgb,var(--color-text-on-accent)_14%,transparent)] focus-visible:outline-[var(--color-text-on-accent)]',
        'inverse-ghost':
          'bg-transparent text-[color-mix(in_srgb,var(--color-text-on-accent)_75%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-text-on-accent)_8%,transparent)] hover:text-[var(--color-text-on-accent)] focus-visible:outline-[var(--color-text-on-accent)]',
      },
      size: {
        default: 'h-9 px-3.5',
        sm: 'h-8 gap-1.5 px-3',
        // A call to action inside a 36px bar, such as the system banner.
        xs: 'h-6 gap-1 px-[9px] text-xs [&_svg:not([class*="size-"])]:size-3',
        compact: 'h-8 gap-1.5 px-2.5 text-xs',
        xl: 'h-13 px-5 text-[15px]',
        icon: 'size-9 [&_svg:not([class*="size-"])]:size-4',
        'icon-sm': 'size-8',
        'icon-xs': 'size-7',
        // A row's "more actions" trigger; it stays filled while its menu is open.
        kebab:
          'h-9 w-8 data-[state=open]:bg-[var(--color-bg-selected)] [&_svg:not([class*="size-"])]:size-[18px]',
      },
    },
    compoundVariants: [
      { variant: 'ghost', size: ['default', 'sm'], className: 'px-2.5' },
      {
        variant: 'ghost',
        size: ['icon', 'icon-sm', 'icon-xs'],
        className:
          'text-[var(--color-icon-secondary)] hover:text-[var(--color-text-primary)] aria-pressed:border-transparent aria-pressed:bg-[var(--color-bg-selected)] aria-pressed:text-[var(--color-text-primary)] disabled:opacity-40',
      },
    ],
    defaultVariants: {
      variant: 'primary',
      size: 'default',
    },
  },
);

// While loading, a spinner takes the leading icon's place, so a button with an
// icon keeps its width; a text-only button gains the spinner in front. The
// button is disabled and reports aria-busy until loading ends.
function Button({
  className,
  variant = 'primary',
  size = 'default',
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    loading?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-loading={loading || undefined}
      aria-busy={loading || undefined}
      disabled={disabled || loading || undefined}
      className={cn(
        buttonVariants({ variant, size, className }),
        loading && 'disabled:cursor-progress disabled:opacity-100',
      )}
      {...props}
    >
      {loading && !asChild ? withSpinner(children) : children}
    </Comp>
  );
}

function withSpinner(children: React.ReactNode) {
  const spinner = <Spinner key="loading" tone="current" />;
  const [first, ...rest] = React.Children.toArray(children);
  const leadingIcon =
    React.isValidElement(first) &&
    (first.type === 'svg' || typeof first.type !== 'string');
  if (leadingIcon) return [spinner, ...rest];
  return first === undefined ? [spinner] : [spinner, first, ...rest];
}

export { Button, buttonVariants };
