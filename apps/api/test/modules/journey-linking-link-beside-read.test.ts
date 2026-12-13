import { describe, expect, it } from 'vitest';

import {
  JourneyLinkAndReadFailedError,
  linkBesideRead,
} from '../../src/modules/journey-linking/service.js';

/**
 * A run links on a worker thread while it reads the journeys it reopened as
 * stored. The worker cannot be stopped, so the run ends only once both have.
 */

function later<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Lets every settled promise run its handlers. */
const settle = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

describe('a link and the read beside it', () => {
  // Fails if someone awaits the two with `Promise.all`: the run would end at
  // the first failure while the worker kept linking past it, holding its
  // heap after Inngest handed the workspace's slot to the next run.
  it.each([
    { first: 'the read', fails: 'reading' },
    { first: 'the link', fails: 'linking' },
  ] as const)(
    'fails only once both have settled, when $first fails first',
    async ({ fails }) => {
      const failure = new Error(`${fails} failed`);
      const other = later<string>();
      const run =
        fails === 'reading'
          ? linkBesideRead(other.promise, Promise.reject(failure))
          : linkBesideRead(Promise.reject(failure), other.promise);
      let ended = false;
      run.then(
        () => (ended = true),
        () => (ended = true),
      );

      await settle();
      expect(ended).toBe(false);
      other.resolve('done');
      await expect(run).rejects.toBe(failure);
    },
  );

  // Fails if someone throws only one of two failures: the other, a database
  // error say, would reach no log and no report.
  it('keeps both failures when both fail', async () => {
    const linking = new Error('the worker ran out of heap');
    const reading = new Error('the read lost its connection');

    const run = linkBesideRead(
      Promise.reject(linking),
      Promise.reject(reading),
    );

    await expect(run).rejects.toBeInstanceOf(JourneyLinkAndReadFailedError);
    await expect(run).rejects.toHaveProperty('cause.errors', [
      linking,
      reading,
    ]);
  });
});
