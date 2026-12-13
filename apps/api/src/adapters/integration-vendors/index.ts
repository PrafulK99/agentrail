import type { IntegrationProvider } from '@agentrail/db';

import type { IntegrationVendor } from '../../ports/integration-vendor.js';
import { createGithubIntegration } from './github.js';
import { createLinearIntegration } from './linear.js';
import { createSlackIntegration } from './slack.js';

/** Each vendor whose keys are set; the rest are not offered here. */
export interface IntegrationVendorSettings {
  readonly requestTimeoutMs: number;
  readonly slack?: {
    clientId: string;
    clientSecret: string;
    signingSecret: string;
  };
  readonly linear?: {
    clientId: string;
    clientSecret: string;
    webhookSecret: string;
  };
  readonly github?: {
    appId: string;
    slug: string;
    privateKey: string;
    clientId: string;
    clientSecret: string;
    webhookSecret: string;
  };
}

export function createIntegrationVendors(
  settings: IntegrationVendorSettings,
): Partial<Record<IntegrationProvider, IntegrationVendor>> {
  const { requestTimeoutMs } = settings;
  return {
    ...(settings.slack
      ? {
          slack: createSlackIntegration({
            ...settings.slack,
            requestTimeoutMs,
          }),
        }
      : {}),
    ...(settings.linear
      ? {
          linear: createLinearIntegration({
            ...settings.linear,
            requestTimeoutMs,
          }),
        }
      : {}),
    ...(settings.github
      ? {
          github: createGithubIntegration({
            ...settings.github,
            requestTimeoutMs,
          }),
        }
      : {}),
  };
}
