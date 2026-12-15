import type { ComponentProps } from 'react';

import { cn } from '../lib/utils';

/*
 * Status dot, pulled from the leading dot of affectUI's free Badge
 * (Copyright (c) 2026 Florian Höller (adfects), MIT; see NOTICE and
 * LICENSES/MIT.txt): a 6 or 8 px dot in its tone, and a soft halo that grows
 * out of it and fades while something is live. Reduced motion keeps a still
 * ring instead. The colours read the --ui-* bridge in globals.css. Visible
 * text goes in children; `label` names the dot for a screen reader when
 * nothing visible does.
 */

type DotBadgeTone =
  'success' | 'warning' | 'error' | 'neutral' | 'info' | 'accent';

function DotBadge({
  tone = 'neutral',
  size = 6,
  live = false,
  label,
  className,
  children,
  ...props
}: ComponentProps<'span'> & {
  tone?: DotBadgeTone;
  size?: 6 | 8;
  live?: boolean;
  label?: string;
}) {
  return (
    <span
      data-slot="dot-badge"
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 text-xs leading-4',
        className,
      )}
      {...props}
    >
      <style href="ui-dot-badge" precedence="default">
        {css}
      </style>
      <span
        aria-hidden="true"
        className="ui-dot"
        data-tone={tone}
        data-size={size}
        data-live={live || undefined}
      />
      {label ? <span className="sr-only">{label}</span> : null}
      {children}
    </span>
  );
}

const css = /* css */ `
.ui-dot {
  --dot: var(--ui-gray);

  position: relative;
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dot);
}
.ui-dot[data-size='8'] { width: 8px; height: 8px; }
.ui-dot[data-tone='success'] { --dot: var(--ui-green); }
.ui-dot[data-tone='warning'] { --dot: var(--ui-amber); }
.ui-dot[data-tone='error'] { --dot: var(--ui-red); }
.ui-dot[data-tone='info'] { --dot: var(--ui-blue); }
.ui-dot[data-tone='accent'] { --dot: var(--ui-primary); }

/* Live: a soft halo grows out of the dot and fades, over and over. */
.ui-dot[data-live]::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--dot);
  animation: ui-dot-live 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}
@keyframes ui-dot-live {
  0% { transform: scale(1); opacity: 0.5; }
  70%, 100% { transform: scale(2.6); opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-dot[data-live]::after { animation: none; opacity: 0; }
  .ui-dot[data-live] {
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--dot) 30%, transparent);
  }
}
`;

export { DotBadge };
