import type { QuestionKind } from '../../modules/simulation-judging/catalogue.js';

/**
 * Scoring one candidate on one question's labelled items. Pure.
 *
 * - An answer that failed (a refusal, a parse failure, evidence the code
 *   could not find, a call that failed for good) is null and counts wrong.
 * - A yes/no question's positive is "yes". A question with more options
 *   (final choice, claimed outcome) is scored one-vs-rest per option and
 *   averaged over the options that have labels; its positives are the option
 *   the product cares about: the workspace's own product chosen, "done".
 * - κ is Cohen's, over every option and "no answer", and is left out below
 *   5 negatives, where one disagreement swings it.
 * - Repeat agreement is the share of items every repeat answered the same.
 */

export interface ScoredItem {
  readonly id: string;
  /** The label every labeller gave; items they disagree on are not scored. */
  readonly label: string;
  /** The options that count as positive for this item. */
  readonly positive: readonly string[];
}

export interface Score {
  readonly items: number;
  readonly failed: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly kappa: number | null;
  readonly positives: number;
  readonly negatives: number;
  readonly sensitivity: number;
  readonly specificity: number;
  /** One-vs-rest sensitivity and specificity per option with labels. */
  readonly optionAccuracy: Readonly<
    Record<string, { sensitivity: number; specificity: number }>
  >;
  readonly repeatAgreement: number;
}

const NO_ANSWER = '\u0000no answer';
const KAPPA_NEGATIVES = 5;

/** The options a question counts as positive, given an item's own products. */
export function positiveOptions(
  kind: QuestionKind,
  workspaceProducts: readonly string[],
): string[] {
  switch (kind) {
    case 'reason_against':
      return ['yes'];
    case 'final_choice':
      return [...workspaceProducts];
    case 'claimed_outcome':
      return ['done'];
  }
}

/**
 * `answers[repeat]` maps an item's id to the option answered, or null. The
 * first repeat is the one scored; every repeat counts for agreement.
 */
export function scoreCandidate(
  kind: QuestionKind,
  items: readonly ScoredItem[],
  answers: readonly ReadonlyMap<string, string | null>[],
): Score {
  const first = answers[0] ?? new Map<string, string | null>();
  const pairs = items.map((item) => ({
    item,
    answer: first.get(item.id) ?? null,
  }));
  const binary = kind === 'reason_against';

  /**
   * `failedSays`: what a failed answer counts as. In the positive split it is
   * wrong either way; one option against the rest, it is a miss for its own
   * label only, not a false pick of every other option.
   */
  const split = (
    isPositive: (item: ScoredItem, option: string) => boolean,
    failedSays: (truth: boolean) => boolean,
  ) => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let tn = 0;
    for (const { item, answer } of pairs) {
      const truth = isPositive(item, item.label);
      const said =
        answer === null ? failedSays(truth) : isPositive(item, answer);
      if (truth && said) tp += 1;
      else if (!truth && said) fp += 1;
      else if (truth) fn += 1;
      else tn += 1;
    }
    return { tp, fp, fn, tn };
  };
  const ratio = (top: number, bottom: number) =>
    bottom === 0 ? 0 : top / bottom;
  const f1Of = (precision: number, recall: number) =>
    ratio(2 * precision * recall, precision + recall);

  const options = [...new Set(items.map((item) => item.label))];
  const perOption = options.map((option) => {
    const counts = split(
      (_item, value) => value === option,
      () => false,
    );
    return {
      option,
      precision: ratio(counts.tp, counts.tp + counts.fp),
      recall: ratio(counts.tp, counts.tp + counts.fn),
      specificity: ratio(counts.tn, counts.tn + counts.fp),
    };
  });

  const positiveSplit = split(
    (item, value) => item.positive.includes(value),
    (truth) => !truth,
  );
  const positives = items.filter((item) =>
    item.positive.includes(item.label),
  ).length;
  const negatives = items.length - positives;

  const precision = binary
    ? ratio(positiveSplit.tp, positiveSplit.tp + positiveSplit.fp)
    : mean(perOption.map((one) => one.precision));
  const recall = binary
    ? ratio(positiveSplit.tp, positiveSplit.tp + positiveSplit.fn)
    : mean(perOption.map((one) => one.recall));
  const f1 = binary
    ? f1Of(precision, recall)
    : mean(perOption.map((one) => f1Of(one.precision, one.recall)));

  return {
    items: items.length,
    failed: pairs.filter((one) => one.answer === null).length,
    precision,
    recall,
    f1,
    kappa:
      negatives < KAPPA_NEGATIVES
        ? null
        : cohensKappa(
            pairs.map(({ item, answer }) => [item.label, answer ?? NO_ANSWER]),
          ),
    positives,
    negatives,
    sensitivity: ratio(positiveSplit.tp, positiveSplit.tp + positiveSplit.fn),
    specificity: ratio(positiveSplit.tn, positiveSplit.tn + positiveSplit.fp),
    optionAccuracy: Object.fromEntries(
      perOption.map((one) => [
        one.option,
        { sensitivity: one.recall, specificity: one.specificity },
      ]),
    ),
    repeatAgreement: ratio(
      items.filter((item) => {
        const said = answers.map((repeat) => repeat.get(item.id) ?? null);
        return said.every((one) => one === said[0]);
      }).length,
      items.length,
    ),
  };
}

function mean(values: readonly number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Cohen's κ between labels and answers, over every value either gave. */
function cohensKappa(pairs: readonly (readonly [string, string])[]): number {
  const total = pairs.length;
  if (total === 0) return 0;
  const agreed = pairs.filter(([label, answer]) => label === answer).length;
  const values = new Set(pairs.flat());
  let chance = 0;
  for (const value of values) {
    const labelled = pairs.filter(([label]) => label === value).length;
    const answered = pairs.filter(([, answer]) => answer === value).length;
    chance += (labelled / total) * (answered / total);
  }
  return chance === 1 ? 1 : (agreed / total - chance) / (1 - chance);
}

/** The share of agreed labels kept for tuning; the rest are held out. */
export const TUNING_SHARE = 0.3;

/**
 * The split for items not yet assigned, keeping tuning at 30% of every
 * assigned item, rounded. Earlier items keep theirs, so new items go to
 * tuning only as far as the total allows. `shuffled` is the new items in a
 * random order, so which of them are tuning is chance.
 */
export function splitsOfNew(
  assigned: { readonly tuning: number; readonly heldOut: number },
  shuffled: readonly string[],
): Map<string, 'tuning' | 'held_out'> {
  const total = assigned.tuning + assigned.heldOut + shuffled.length;
  const tuning = Math.max(
    0,
    Math.round(total * TUNING_SHARE) - assigned.tuning,
  );
  return new Map(
    shuffled.map((id, index) => [id, index < tuning ? 'tuning' : 'held_out']),
  );
}
