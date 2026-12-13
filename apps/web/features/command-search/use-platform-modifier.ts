'use client';

import { useSyncExternalStore } from 'react';
import { commandModifier, type CommandModifier } from './destinations';

function subscribeToPlatform() {
  return () => undefined;
}

function platformModifier() {
  return commandModifier(navigator.platform);
}

function platformModifierOnServer(): CommandModifier | null {
  return null;
}

// The platform is only known in the browser; the server renders no shortcut.
export function usePlatformModifier() {
  return useSyncExternalStore(
    subscribeToPlatform,
    platformModifier,
    platformModifierOnServer,
  );
}
