'use client';

import { useSyncExternalStore } from 'react';

const MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function subscribe(change: () => void) {
  const query = window.matchMedia(MOTION_QUERY);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

/** Whether the person asked for reduced motion, kept current as they change it. */
export function useReducedMotion() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(MOTION_QUERY).matches,
    () => false,
  );
}
