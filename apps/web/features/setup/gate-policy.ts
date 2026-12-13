import type { SetupProgress } from '../../api/setup/progress';
import { routes } from '../../lib/routes';

export type SetupGateDecision =
  | { kind: 'wait' }
  | { kind: 'unavailable' }
  | { kind: 'redirect'; to: string }
  | { kind: 'show' };

// The product opens once an onboarding row exists, including while research
// or generation is running or has failed. No row means Finish Setup has not
// been pressed, so the shell sends people to /onboarding. `progress` is
// undefined when it could not be read: an unknown step is not a started one,
// so the shell waits for a successful read instead.
export function productGate(
  settled: boolean,
  progress: SetupProgress | undefined,
): SetupGateDecision {
  if (!settled) return { kind: 'wait' };
  if (progress === undefined) return { kind: 'unavailable' };
  if (progress === null) return { kind: 'redirect', to: routes.onboarding };
  return { kind: 'show' };
}

// The tools screen is shown only before the flow starts. Any row, including
// a failed one, has already left this screen for Home.
export function setupPageGate(
  settled: boolean,
  progress: SetupProgress | undefined,
): SetupGateDecision {
  if (!settled) return { kind: 'wait' };
  if (progress === undefined) return { kind: 'unavailable' };
  if (progress === null) return { kind: 'show' };
  return { kind: 'redirect', to: routes.productHome };
}
