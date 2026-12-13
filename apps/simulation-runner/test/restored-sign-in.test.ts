import { describe, expect, it } from 'vitest';

import {
  restoredOutcome,
  SAVED_SIGN_IN_STALE,
  SIGN_IN_FAILED,
  type SignedInState,
} from '../images/base/setup/sign-in.ts';

/**
 * What `argus-setup prepare` does with a restored state once the persona has
 * judged its signed-in page: only a sign-in or session-expired page clears
 * the saved sign-in and has it renewed (exit 5). A second factor or an
 * account, organization or app error ends the run as a sign-in that could
 * not finish (exit 4), with nothing cleared.
 */
describe("a restored state's judged page", () => {
  const url = 'https://app.example.com/onboarding?code=secret-oauth-code#frag';
  const safeUrl = 'https://app.example.com/onboarding';

  // Fails if someone maps every answer other than `signed_in` to stale
  // again: an "Organization unavailable" page clears the saved sign-in and
  // loops renewals that land on the same page, or a second
  // factor is renewed blind, or leaks query/fragment values into stderr.
  it.each<{
    state: Exclude<SignedInState, 'signed_in'>;
    recorded: string;
    exit: number;
  }>([
    { state: 'signed_out', recorded: 'stale', exit: SAVED_SIGN_IN_STALE },
    { state: 'error', recorded: 'error', exit: SIGN_IN_FAILED },
    { state: 'second_factor', recorded: 'second_factor', exit: SIGN_IN_FAILED },
  ])(
    'ends $state with exit $exit and says the state and the page on stderr',
    ({ state, recorded, exit }) => {
      const outcome = restoredOutcome({ state, url });

      expect(outcome).toEqual({
        recorded,
        exit,
        diagnostic: `restore_state: ${state} on ${safeUrl}\n`,
      });
    },
  );

  // Fails if someone ends a signed-in restore with an exit: every run with
  // a saved sign-in would stop before its agent starts.
  it('goes on when the page is signed in', () => {
    expect(restoredOutcome({ state: 'signed_in', url })).toEqual({
      recorded: 'signed_in',
    });
  });
});
