import { formatUsd } from '@agentrail/contracts';

/**
 * The operations' money fields: a run's or attempt's `cost` and a summary's
 * `usd`, both US dollars as the API stores them ("0.4499976").
 */
const MONEY_FIELDS: ReadonlySet<string> = new Set(['cost', 'usd']);

/**
 * A result's data as the chat reads it: every money field keeps its value,
 * which a chart takes as returned, and gains its written form beside it
 * (`costShown: "$0.45"`, by `formatUsd`), which the instructions tell the
 * model to write. Left to itself the model printed "$0.4499976" (prod,
 * 2026-11-17). A null amount, not counted or not priced, gets none.
 */
export function withShownMoney(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return shown(data) as Record<string, unknown>;
}

function shown(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shown);
  if (typeof value !== 'object' || value === null) return value;
  const entries: [string, unknown][] = [];
  for (const [key, field] of Object.entries(value)) {
    entries.push([key, shown(field)]);
    if (
      MONEY_FIELDS.has(key) &&
      (typeof field === 'number' ||
        (typeof field === 'string' &&
          field.trim() !== '' &&
          Number.isFinite(Number(field))))
    )
      entries.push([`${key}Shown`, formatUsd(field)]);
  }
  return Object.fromEntries(entries);
}
