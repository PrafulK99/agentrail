import { describe, expect, it, vi } from 'vitest';
import type { Inngest } from 'inngest';
import type { getSubscriptionToken } from 'inngest/realtime';

import {
  createRealtimeTokens,
  RealtimeUnavailableError,
} from '../../../src/inngest/realtime/ask-agentrail-channel.js';

describe('createRealtimeTokens', () => {
  const fakeInngest = {} as Inngest;

  it('refuses to mint a self-hosted token without realtimeBaseUrl', async () => {
    const fetchToken = vi.fn() as unknown as typeof getSubscriptionToken;

    const tokens = createRealtimeTokens(fakeInngest, {
      devServer: false,
      selfHosted: true,
      fetchToken,
    });

    await expect(tokens.token('conv-0')).rejects.toBeInstanceOf(
      RealtimeUnavailableError,
    );
    expect(fetchToken).not.toHaveBeenCalled();
  });

  it('returns realtimeBaseUrl in self-hosted mode even when devServer is false', async () => {
    const fetchToken = vi.fn().mockResolvedValue({
      key: 'sub-token-1',
      apiBaseUrl: 'http://inngest:8288',
    }) as unknown as typeof getSubscriptionToken;

    const tokens = createRealtimeTokens(fakeInngest, {
      devServer: false,
      realtimeBaseUrl: 'http://localhost:8288',
      fetchToken,
    });

    await expect(tokens.token('conv-1')).resolves.toEqual({
      token: 'sub-token-1',
      apiBaseUrl: 'http://localhost:8288',
    });
  });

  it('omits apiBaseUrl when deployed without realtimeBaseUrl so SDK uses Inngest Cloud', async () => {
    const fetchToken = vi.fn().mockResolvedValue({
      key: 'sub-token-2',
      apiBaseUrl: 'https://api.inngest.com',
    }) as unknown as typeof getSubscriptionToken;

    const tokens = createRealtimeTokens(fakeInngest, {
      devServer: false,
      fetchToken,
    });

    await expect(tokens.token('conv-2')).resolves.toEqual({
      token: 'sub-token-2',
    });
  });

  it('forwards token apiBaseUrl when running against a local Inngest dev server', async () => {
    const fetchToken = vi.fn().mockResolvedValue({
      key: 'sub-token-3',
      apiBaseUrl: 'http://127.0.0.1:8288',
    }) as unknown as typeof getSubscriptionToken;

    const tokens = createRealtimeTokens(fakeInngest, {
      devServer: true,
      fetchToken,
    });

    await expect(tokens.token('conv-3')).resolves.toEqual({
      token: 'sub-token-3',
      apiBaseUrl: 'http://127.0.0.1:8288',
    });
  });
});
