'use client';

import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const HoldContext = createContext<(() => void) | undefined>(undefined);

// Keeps a dialog or sheet mounted after its flag turns off, until the close
// animation says it has left. Unmounting on the flag skips that exit.
export function useHeldOpen(open: boolean) {
  const [alive, setAlive] = useState(open);
  const openRef = useRef(open);
  openRef.current = open;
  if (open && !alive) setAlive(true);

  const onExited = useCallback(() => {
    if (!openRef.current) setAlive(false);
  }, []);

  useEffect(() => {
    if (open || !alive) return;
    // jsdom has no matchMedia. A missing query is not reduced motion.
    if (typeof window.matchMedia !== 'function') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      setAlive(false);
  }, [open, alive]);

  return { present: open || alive, onExited };
}

export function HoldOpen({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const held = useHeldOpen(open);
  if (!held.present) return null;
  return <HoldContext value={held.onExited}>{children}</HoldContext>;
}

// The last defined value, so a closing surface can finish after its source
// is cleared.
export function useKept<T>(value: T | undefined) {
  const [kept, setKept] = useState(value);
  if (value !== undefined && !Object.is(value, kept)) setKept(value);
  return value ?? kept;
}

export function useHoldExit(onExited?: () => void) {
  const held = use(HoldContext);
  return onExited ?? held;
}

export function ClearHold({ children }: { children: ReactNode }) {
  return <HoldContext value={undefined}>{children}</HoldContext>;
}
