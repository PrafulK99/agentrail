// What the log must do to show a step a link named: read the next page until
// a row at or after the step is loaded -- a step can be hidden by a kind
// filter, and then the next shown row stands in for it -- then scroll to it.
// With every page read and nothing that far, there is nothing to scroll to.
export function reachStep(input: {
  step: number | undefined;
  loadedSeqs: readonly number[];
  hasNextPage: boolean;
}): { kind: 'idle' } | { kind: 'fetch' } | { kind: 'scroll'; seq: number } {
  const { step } = input;
  if (step === undefined) return { kind: 'idle' };
  const at = input.loadedSeqs.find((seq) => seq >= step);
  if (at !== undefined) return { kind: 'scroll', seq: at };
  return input.hasNextPage ? { kind: 'fetch' } : { kind: 'idle' };
}
