'use client';

import posthog from 'posthog-js';
import { posthogInitOptions, posthogProjectKey } from './posthog';

export function initProductAnalytics(): void {
  const key = posthogProjectKey();
  if (!key || posthog.__loaded) return;
  posthog.init(key, posthogInitOptions());
}

export function resetProductAnalytics(): void {
  if (!posthog.__loaded) return;
  posthog.reset();
}
