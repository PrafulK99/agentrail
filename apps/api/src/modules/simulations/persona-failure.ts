import type {
  SimulationRunEnding,
  SimulationRunKind,
} from '@agentrail/contracts';

/**
 * A readiness gate's run whose simulated user could not answer the agent is
 * ours, not the workflow's (the owner, 2026-11-19).
 *
 * PURE: an attempt's ending, its run's kind and whether its persona failed
 * in, the ending it keeps out. The persona is Agentrail's: AgentMail
 * refusing an inbox or unreachable, Workers AI or Claude unavailable, its
 * record refused. The driver ends the agent on any such answer, and the
 * agent then finishes, fails or runs out of time having never been
 * answered. A gate's run judged that way fails its version at the step it
 * stopped ("Known-good run stopped at step 1", prod 2026-11-19), so for a
 * gate run those three become `interrupted`, which is retried while the run
 * has attempts left and never judged; the gate stays pending. Every other
 * run keeps its ending: finished, with the question as
 * its last message. `could_not_start` and `interrupted` already say the run
 * was not the agent's and are kept.
 *
 * Applied after the provider's refusal (`provider-refusal.ts`), whose
 * sentence is kept when it already replaced the ending: both are ours, and
 * its credit or quota refusal also says whether to try again.
 */

export const PERSONA_COULD_NOT_ANSWER =
  "This run stopped because Agentrail's simulated user could not answer the agent. Run it again, and contact support if it continues.";

const REPLACED_ENDINGS: ReadonlySet<SimulationRunEnding> = new Set([
  'finished',
  'agent_failed',
  'time_limit_reached',
]);

export interface PersonaFailureReconciliation {
  readonly ending: SimulationRunEnding;
  readonly cause: string;
  /** Whether the persona's failure replaced the attempt's own ending. */
  readonly changed: boolean;
}

export function reconcilePersonaFailure(input: {
  readonly ending: SimulationRunEnding;
  readonly cause: string;
  readonly runKind: SimulationRunKind;
  /** When the persona answered the attempt's driver with a failure; null when it never did. */
  readonly personaFailedAt: Date | null;
}): PersonaFailureReconciliation {
  if (
    input.personaFailedAt === null ||
    input.runKind !== 'gate' ||
    !REPLACED_ENDINGS.has(input.ending)
  ) {
    return { ending: input.ending, cause: input.cause, changed: false };
  }
  return {
    ending: 'interrupted',
    cause: PERSONA_COULD_NOT_ANSWER,
    changed: true,
  };
}
