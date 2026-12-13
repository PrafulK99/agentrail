import type { SimulationPersonaVia } from '@agentrail/contracts';

/**
 * One file per action the simulated user was asked to take,
 * `simulated-user/<n>.json` under the attempt's record prefix. The API chose the action, so its file -- not the driver's
 * line, which the agent could forge -- is the trusted record.
 */

export interface SimulatedUserFile {
  readonly n: number;
  readonly at: string;
  readonly question: {
    readonly via: SimulationPersonaVia;
    readonly agentText: string;
  };
  readonly choice: 'open_link' | 'approve_consent' | 'read_email_code';
  readonly action:
    | { readonly kind: 'open_link'; readonly url: string }
    | { readonly kind: 'approve_consent' }
    | { readonly kind: 'read_email_code'; readonly code: string };
  readonly message: {
    readonly from: string;
    readonly subject: string | null;
    readonly received: string;
  } | null;
}

/** Where an attempt's files go: the same prefix the runner writes under. */
export function simulatedUserKey(
  runId: string,
  executionId: string,
  n: number,
) {
  return `records/${runId}/${executionId}/simulated-user/${String(n)}.json`;
}

/**
 * The next file's number: one past the highest taken, never a count, so a
 * failed write's given-up number can't hand a later file a number already in
 * use.
 */
export function nextFileNumber(keys: readonly string[]): number {
  let highest = 0;
  for (const key of keys) {
    const n = Number(/\/simulated-user\/(\d+)\.json$/.exec(key)?.[1]);
    if (Number.isInteger(n) && n > highest) highest = n;
  }
  return highest + 1;
}
