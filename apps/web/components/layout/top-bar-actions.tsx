'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// The top bar's page actions, before the quota gauge: a page puts its own
// controls there, and they go when the page does.
export const TopBarActionsContext = createContext<HTMLElement | null>(null);

export function ShellTopBarActions({ children }: { children: ReactNode }) {
  const target = useContext(TopBarActionsContext);
  // The slot mounts with the shell, a render after the page first does.
  if (!target) return null;
  return createPortal(children, target);
}
