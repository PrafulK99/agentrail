import type { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import {
  createRealtimeTokens,
  RealtimeUnavailableError,
} from '../../src/inngest/realtime/ask-agentrail-channel.js';

describe('createRealtimeTokens', () => {
  // Fails if someone allows self-hosted Ask Agentrail to mint a realtime token
  // without INNGEST_REALTIME_PUBLIC_URL (which causes the browser SDK to send
  // the self-hosted token to Inngest Cloud at wss://api.inngest.com).
  it('refuses to mint a self-hosted token without realtimePublicUrl and uses it when set', async () => {
    const getSubscriptionTokenMock =
      vi.fn<
        (channelId: string, topics: readonly string[]) => Promise<string>
      >();
    const fakeInngest = {
      apiBaseUrl: 'http://inngest:8288',
      inngestApi: {
        getSubscriptionToken: getSubscriptionTokenMock,
      },
    } as unknown as Inngest;

    const unconfigured = createRealtimeTokens(fakeInngest, {
      devServer: false,
      selfHosted: true,
    });
    await expect(unconfigured.token('conv_1')).rejects.toBeInstanceOf(
      RealtimeUnavailableError,
    );
    expect(getSubscriptionTokenMock).not.toHaveBeenCalled();

    getSubscriptionTokenMock.mockResolvedValue('sub_tok_123');
    const configured = createRealtimeTokens(fakeInngest, {
      devServer: false,
      selfHosted: true,
      realtimePublicUrl: 'https://realtime.example.com',
    });
    await expect(configured.token('conv_1')).resolves.toEqual({
      token: 'sub_tok_123',
      apiBaseUrl: 'https://realtime.example.com',
    });
    expect(getSubscriptionTokenMock).toHaveBeenCalledWith(
      'ask-agentrail:conv_1',
      ['text', 'status', 'saved'],
    );
  });
});
