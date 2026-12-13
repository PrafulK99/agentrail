import type { CurrentFact } from './candidate.js';

/** A fact a person added, edited or deleted: research never changes it. */
export function isPersonFact(fact: CurrentFact): boolean {
  return (
    fact.statusChangedBy !== null ||
    fact.evidence.some(({ origin }) => origin === 'person')
  );
}
