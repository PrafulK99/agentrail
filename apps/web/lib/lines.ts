// Short free-text lists are edited as one entry per line. Blank lines are
// dropped, so an emptied textarea means an empty list.
export function splitLines(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

// Chip fields commit on Enter or comma, and a paste may carry several.
export function splitChipEntries(raw: string) {
  return raw
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function joinLines(items: readonly string[] | null | undefined) {
  return (items ?? []).join('\n');
}
