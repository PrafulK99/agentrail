/**
 * Maps every item with at most `size` calls in flight, answers in the items'
 * order: a bounded fan-out. Each batch starts once the previous one settled; the first
 * failure rejects, as `Promise.all` does.
 */
export async function mapInBatches<Item, Answer>(
  items: readonly Item[],
  size: number,
  map: (item: Item) => Promise<Answer>,
): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (let start = 0; start < items.length; start += size) {
    // eslint-disable-next-line no-await-in-loop -- the next batch waits for this one: that is the bound
    const batch = await Promise.all(items.slice(start, start + size).map(map));
    answers.push(...batch);
  }
  return answers;
}
