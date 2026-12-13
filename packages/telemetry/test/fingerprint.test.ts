import { describe, expect, it } from 'vitest';

import { providerFingerprint } from '../src/index.js';

class ModelFailure extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly failure: string,
  ) {
    super(`${provider} could not answer: ${failure}`);
  }
}

class ResearchFailure extends Error {
  readonly code = 'research_unavailable';
  constructor(
    readonly provider: string,
    readonly failure: string,
  ) {
    super(`Researching the brand failed: ${failure}`);
  }
}

describe('providerFingerprint', () => {
  // A changed key's 401 and an earlier "credit too low" 400 are different
  // issues, so the second one posts to Slack; a route's wrapper reads the
  // same as the error it wraps.
  it('separates provider failures by status and by failure', () => {
    const credit = new ModelFailure('anthropic', 400, 'credit balance too low');

    expect(providerFingerprint(credit)).not.toEqual(
      providerFingerprint(new ModelFailure('anthropic', 401, credit.failure)),
    );
    expect(providerFingerprint(credit)).not.toEqual(
      providerFingerprint(
        new ModelFailure('anthropic', 400, 'key not scoped to a workspace'),
      ),
    );
    expect(
      providerFingerprint(new Error('persona failed', { cause: credit })),
    ).toEqual(providerFingerprint(credit));
  });

  // A rate limit's text carries its counters and reset time, which differ
  // on every event; one issue per event would post to Slack every time.
  it('does not split a failure that has a code on its changing text', () => {
    expect(
      providerFingerprint(
        new ResearchFailure('exa', 'Consumed: 3, resets 10:01'),
      ),
    ).toEqual(
      providerFingerprint(
        new ResearchFailure('exa', 'Consumed: 4, resets 10:02'),
      ),
    );
  });

  it('leaves an error that names no provider on default grouping', () => {
    expect(providerFingerprint(new Error('no provider'))).toBeUndefined();
  });
});
