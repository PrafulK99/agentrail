'use client';

import { createContext, useContext } from 'react';

// The old spotlight tour is off, so nothing provides this context and every
// caller reads the inactive default: no tour running, nothing to replay.
export const TourContext = createContext<{
  active: boolean;
  replay: (() => void) | null;
  target: string | undefined;
  ended: boolean;
  settling: boolean;
  dismiss: () => void;
}>({
  active: false,
  replay: null,
  target: undefined,
  ended: false,
  settling: false,
  dismiss: () => undefined,
});

export function useTour() {
  return useContext(TourContext);
}
