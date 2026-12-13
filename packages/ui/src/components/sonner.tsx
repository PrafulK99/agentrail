'use client';

import type { CSSProperties } from 'react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

// The navy toast at the bottom centre. Each tone leads with its icon, and a
// close × sits at the end.
function Toaster({
  theme = 'light',
  position = 'bottom-center',
  closeButton = true,
  icons,
  ...props
}: ToasterProps) {
  return (
    <Sonner
      theme={theme}
      position={position}
      closeButton={closeButton}
      className="toaster group"
      icons={{
        success: (
          <CircleCheck
            aria-hidden="true"
            className="size-4 text-[var(--dot-success)]"
          />
        ),
        error: (
          <CircleAlert
            aria-hidden="true"
            className="size-4 text-[var(--color-text-danger)]"
          />
        ),
        info: (
          <Info
            aria-hidden="true"
            className="size-4 text-[var(--color-text-on-accent-muted)]"
          />
        ),
        ...icons,
      }}
      style={
        {
          '--normal-bg': 'var(--color-bg-accent)',
          '--normal-text': 'var(--color-text-on-accent)',
          '--normal-border': 'transparent',
          '--border-radius': 'var(--radius)',
        } as CSSProperties
      }
      toastOptions={{
        classNames: {
          toast:
            'group toast group-[.toaster]:gap-2.5 group-[.toaster]:rounded-md group-[.toaster]:border-0 group-[.toaster]:bg-[var(--color-bg-accent)] group-[.toaster]:px-3.5 group-[.toaster]:py-3 group-[.toaster]:text-[13px] group-[.toaster]:leading-[18px] group-[.toaster]:text-[var(--color-text-on-accent)] group-[.toaster]:shadow-[var(--shadow-toast)]',
          title: 'group-[.toast]:font-normal',
          description: 'group-[.toast]:text-[var(--color-text-on-accent)]/80',
          icon: 'group-[.toast]:size-4',
          actionButton:
            'group-[.toast]:bg-transparent group-[.toast]:px-0 group-[.toast]:font-semibold group-[.toast]:text-[var(--color-text-on-accent)] group-[.toast]:underline',
          cancelButton:
            'group-[.toast]:bg-transparent group-[.toast]:text-[var(--color-text-on-accent)]/80',
          // In line at the end of the toast rather than on its corner.
          closeButton:
            'group-[.toast]:static! group-[.toast]:order-last group-[.toast]:ml-auto group-[.toast]:size-5! group-[.toast]:shrink-0 group-[.toast]:transform-none! group-[.toast]:rounded-sm! group-[.toast]:border-0! group-[.toast]:bg-transparent! group-[.toast]:text-[var(--color-text-on-accent)]/80! group-[.toast]:hover:text-[var(--color-text-on-accent)]! group-[.toast]:[&_svg]:size-3.5',
        },
      }}
      {...props}
    />
  );
}

export { Toaster };

export { toast } from 'sonner';
