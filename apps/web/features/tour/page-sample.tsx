import type { ReactNode } from 'react';

/**
 * Where the old product tour swapped an empty page for sample data. That
 * tour is off until the revamped tour replaces it, so the page always shows
 * itself: its own empty state when it has nothing, never sample data. The
 * sample props stay so the screens that pass them need no change now.
 */
export function PageSample({
  children,
}: {
  empty: boolean;
  pending: boolean;
  children: ReactNode;
  sample?: ReactNode;
  sampleRecord?: boolean;
  exitHref?: string | undefined;
  onExit?: (() => void) | undefined;
}) {
  return children;
}
