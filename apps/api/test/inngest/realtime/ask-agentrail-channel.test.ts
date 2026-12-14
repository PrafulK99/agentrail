import { describe, expect, it, vi } from 'vitest';
import type { Inngest } from 'inngest';

const mocks = vi.hoisted(() => ({
  getSubscriptionToken: vi.fn(),
}));

vi.mock('inngest/realtime', async () => {
  const actual =
    await vi.importActual<typeof import('inngest/realtime')>(
      'inngest/realtime',
    );
  return {
    ...actual,
    getSubscriptionToken: mocks.getSubscriptionToken,
  };
});

import { createRealtimeTokens } from '../../../src/inngest/realtime/ask-agentrail-channel.js';

describe('createRealtimeTokens', () => {
  const fakeInngest = {} as Inngest;

  it('returns realtimeBaseUrl in self-hosted mode even when devServer is false', async () => {
    mocks.getSubscriptionToken.mockResolvedValue({
      key: 'sub-token-1',
      apiBaseUrl: 'http://inngest:8288',
    });

    const tokens = createRealtimeTokens(fakeInngest, {
      devServer: false,
      realtimeBaseUrl: 'http://localhost:8288',
    });

    await expect(tokens.token('conv-1')).resolves.toEqual({
      token: 'sub-token-1',
      apiBaseUrl: 'http://localhost:8288',
    });
  });

  it('omits apiBaseUrl when deployed without realtimeBaseUrl so SDK uses Inngest Cloud', async () => {
    mocks.getSubscriptionToken.mockResolvedValue({
      key: 'sub-token-2',
      apiBaseUrl: 'https://api.inngest.com',
    });

    const tokens = createRealtimeTokens(fakeInngest, { devServer: false });

    await expect(tokens.token('conv-2')).resolves.toEqual({
      token: 'sub-token-2',
    });
  });

  it('forwards token apiBaseUrl when running against a local Inngest dev server', async () => {
    mocks.getSubscriptionToken.mockResolvedValue({
      key: 'sub-token-3',
      apiBaseUrl: 'http://127.0.0.1:8288',
    });

    const tokens = createRealtimeTokens(fakeInngest, { devServer: true });

    await expect(tokens.token('conv-3')).resolves.toEqual({
      token: 'sub-token-3',
      apiBaseUrl: 'http://127.0.0.1:8288',
    });
  });
});
