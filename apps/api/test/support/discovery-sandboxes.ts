import {
  DiscoverySandboxBusyError,
  DiscoverySandboxStartError,
  type DiscoverySandboxes,
} from '../../src/ports/discovery-sandbox.js';

type StartAnswer = 'started' | 'busy' | 'refused';

/**
 * A recording stand-in for brand discovery's sandboxes, for any test of a
 * function or service that starts attempts: each `start` takes the next
 * queued answer (`started` once the queue is empty), and every start and
 * stop is kept for the test to read. No Vercel.
 */
export function fakeDiscoverySandboxes(
  answers: StartAnswer[] = [],
  /** Runs while a start is in flight, before it answers. */
  during: { onStart?: () => Promise<void> } = {},
) {
  const queue = [...answers];
  const starts: Parameters<DiscoverySandboxes['start']>[0][] = [];
  const stops: string[] = [];
  const sandboxes: DiscoverySandboxes = {
    start: async (input) => {
      starts.push(input);
      await during.onStart?.();
      const answer = queue.shift() ?? 'started';
      if (answer === 'busy')
        throw new DiscoverySandboxBusyError('Vercel asked to wait', undefined);
      if (answer === 'refused')
        throw new DiscoverySandboxStartError('Vercel refused the token');
    },
    stop: (attemptId) => {
      stops.push(attemptId);
      return Promise.resolve();
    },
  };
  return { sandboxes, starts, stops };
}
