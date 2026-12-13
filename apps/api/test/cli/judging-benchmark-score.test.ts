import { describe, expect, it } from 'vitest';

import {
  scoreCandidate,
  type ScoredItem,
} from '../../src/cli/judging-benchmark/score.js';

/** Synthetic labels: the arithmetic under test needs no record. */
function items(labels: readonly string[]): ScoredItem[] {
  return labels.map((label, index) => ({
    id: `item-${String(index)}`,
    label,
    positive: ['yes'],
  }));
}

function repeated(label: string, count: number): string[] {
  return Array.from({ length: count }, () => label);
}

function answered(
  list: readonly ScoredItem[],
  answer: (item: ScoredItem, index: number) => string | null,
) {
  return new Map(list.map((item, index) => [item.id, answer(item, index)]));
}

describe('scoring a candidate', () => {
  // Fails if someone drops failed answers from the count, or reads one as the
  // label: a model that refuses its hardest items would score as if it had
  // answered them right.
  it('counts a refusal or parse failure as wrong', () => {
    const labelled = items([...repeated('yes', 10), ...repeated('no', 10)]);
    const answers = answered(labelled, (item, index) =>
      index === 0 || index === 10 ? null : item.label,
    );

    const score = scoreCandidate('reason_against', labelled, [answers]);

    expect(score.failed).toBe(2);
    expect(score.recall).toBeCloseTo(9 / 10);
    expect(score.precision).toBeCloseTo(9 / 10);
  });

  // Fails if someone reports κ below 5 negatives, where one disagreement
  // swings it.
  it.each([
    { negatives: 4, kappa: null },
    { negatives: 5, kappa: 1 },
  ])('leaves κ out with $negatives negatives', ({ negatives, kappa }) => {
    const labelled = items([
      ...repeated('yes', 10),
      ...repeated('no', negatives),
    ]);
    const answers = answered(labelled, (item) => item.label);

    expect(scoreCandidate('reason_against', labelled, [answers]).kappa).toBe(
      kappa,
    );
  });
});
