import type { Candidate, CurrentFact } from './candidate.js';
import { entityIdentity } from './candidate.js';
import { isPersonFact } from './person.js';

/**
 * One statement per claim and capability (decided 2026-11-07: repeats are
 * merged across pages, every page kept as evidence). A claim's value carried
 * the page it was read on, so one sentence on five pages was five values;
 * and the matcher joins a claim or capability each page words its own way
 * ("Offers 3,000 free minutes per month", "Start with 3,000 free minutes per
 * month") into one entity. Each such entity keeps one value: the vault's
 * live one, a person's first, else the wording the run found most (the
 * shorter, then the first alphabetically, on a tie), at the first page it
 * was read on. Every candidate becomes a source of that one value. Pure:
 * decide applies it.
 */

/** The attribute that states each such entity. */
const STATED_BY: Readonly<Partial<Record<string, string>>> = {
  claim: 'claim_text',
  capability: 'job',
  // A reworded situation keeps its stored sentence, so an ask written from
  // it keeps what it was written from.
  situation: 'situation',
};

export interface MergedCandidates {
  readonly candidates: Candidate[];
  /** Live research facts another value of their entity replaces. */
  readonly superseded: string[];
}

function states(fact: {
  readonly entity: Candidate['entity'];
  readonly attribute: string;
  readonly value: Readonly<Record<string, unknown>>;
}): boolean {
  return (
    STATED_BY[fact.entity.kind] === fact.attribute &&
    typeof fact.value.text === 'string'
  );
}

/** The run's most found wording, the shorter then the first alphabetically on a tie. */
function mostFound(
  candidates: readonly Candidate[],
): Readonly<Record<string, unknown>> | undefined {
  const counts = new Map<string, { value: Candidate['value']; n: number }>();
  for (const { value } of candidates) {
    const text = String(value.text);
    const held = counts.get(text);
    if (held) held.n += 1;
    else counts.set(text, { value, n: 1 });
  }
  return [...counts]
    .sort(
      ([a, x], [b, y]) =>
        y.n - x.n || a.length - b.length || a.localeCompare(b),
    )
    .at(0)?.[1].value;
}

export function oneStatementPerThing(input: {
  readonly candidates: readonly Candidate[];
  readonly current: readonly CurrentFact[];
}): MergedCandidates {
  const live = input.current.filter(
    (fact) => fact.status === 'live' && states(fact),
  );
  const kept = new Map<string, Readonly<Record<string, unknown>>>();
  // The vault's own value first: a person's, then the oldest live row's.
  for (const fact of [...live].sort(
    (a, b) => Number(isPersonFact(b)) - Number(isPersonFact(a)),
  )) {
    const id = entityIdentity(fact.entity);
    if (!kept.has(id)) kept.set(id, fact.value);
  }
  const found = new Map<string, Candidate[]>();
  for (const candidate of input.candidates)
    if (states(candidate)) {
      const id = entityIdentity(candidate.entity);
      found.set(id, [...(found.get(id) ?? []), candidate]);
    }
  for (const [id, stated] of found) {
    const value = mostFound(stated);
    if (!kept.has(id) && value !== undefined) kept.set(id, value);
  }

  const candidates = input.candidates.map((candidate) => {
    const value = states(candidate)
      ? kept.get(entityIdentity(candidate.entity))
      : undefined;
    return value === undefined ? candidate : { ...candidate, value };
  });
  const same = (a: Readonly<Record<string, unknown>>, b: typeof a) =>
    JSON.stringify(a) === JSON.stringify(b);
  const superseded = live.flatMap((fact) => {
    const value = kept.get(entityIdentity(fact.entity));
    return value !== undefined &&
      !isPersonFact(fact) &&
      !same(value, fact.value)
      ? [fact.id]
      : [];
  });
  return { candidates, superseded };
}
