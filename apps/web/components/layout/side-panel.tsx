'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// The shell's right-hand column: a page docks a panel there, beside its
// content rather than over it, and the panel goes when the page does.
export const SidePanelContext = createContext<HTMLElement | null>(null);

export function ShellSidePanel({ children }: { children: ReactNode }) {
  const target = useContext(SidePanelContext);
  // The column mounts with the shell, a render after the page first does.
  if (!target) return null;
  return createPortal(children, target);
}
