// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clearSession: vi.fn(),
  resetProductAnalytics: vi.fn(),
}));

vi.mock('./actions', () => ({
  clearSession: mocks.clearSession,
}));

vi.mock('../analytics/client', () => ({
  resetProductAnalytics: mocks.resetProductAnalytics,
}));

import { signOutFromBrowser } from './sign-out';
import { isSessionRetired, resumeSession } from './session-events';

describe('signOutFromBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resumeSession();
  });

  it('clears the session without a soft redirect and hard-replaces to /login', async () => {
    mocks.clearSession.mockResolvedValue(undefined);
    const replace = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { replace },
    });
    const postMessage = vi.fn();
    const close = vi.fn();
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        postMessage = postMessage;
        close = close;
      },
    );

    await signOutFromBrowser();

    expect(isSessionRetired()).toBe(true);
    expect(mocks.resetProductAnalytics).toHaveBeenCalledTimes(1);
    expect(mocks.clearSession).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/login');
    expect(postMessage).toHaveBeenCalledWith('session-invalidated');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
