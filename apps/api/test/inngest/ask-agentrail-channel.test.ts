import type { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

const getSubscriptionTokenMock =
  vi.fn<() => Promise<{ key?: string; apiBaseUrl?: string }>>();

vi.mock('inngest/realtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('inngest/realtime')>();
  return {
    ...actual,
    getSubscriptionToken: () => getSubscriptionTokenMock(),
  };
});

import {
  createRealtimeTokens,
  RealtimeUnavailableError,
} from '../../src/inngest/realtime/ask-agentrail-channel.js';

describe('createRealtimeTokens', () => {
  // Fails if someone allows self-hosted Ask Agentrail to mint a realtime token
  // without INNGEST_REALTIME_PUBLIC_URL (which causes the browser SDK to send
  // the self-hosted token to Inngest Cloud at wss://api.inngest.com).
  it('refuses to mint a self-hosted token without realtimePublicUrl and uses it when set', async () => {
    getSubscriptionTokenMock.mockReset();
    const fakeInngest = {} as Inngest;

    const unconfigured = createRealtimeTokens(fakeInngest, {
      devServer: false,
      selfHosted: true,
    });
    await expect(unconfigured.token('conv_1')).rejects.toBeInstanceOf(
      RealtimeUnavailableError,
    );
    expect(getSubscriptionTokenMock).not.toHaveBeenCalled();

    getSubscriptionTokenMock.mockResolvedValue({
      key: 'sub_tok_123',
      apiBaseUrl: 'http://inngest:8288',
    });
    const configured = createRealtimeTokens(fakeInngest, {
      devServer: false,
      selfHosted: true,
      realtimePublicUrl: 'https://realtime.example.com',
    });
    await expect(configured.token('conv_1')).resolves.toEqual({
      token: 'sub_tok_123',
      apiBaseUrl: 'https://realtime.example.com',
    });
  });
});
