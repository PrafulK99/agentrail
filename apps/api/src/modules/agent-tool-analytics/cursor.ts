import { z } from 'zod';

import { invalidCursor } from '../../domain/keyset-cursor.js';

/**
 * Where a busiest-first table page ended: the last row's call count and its
 * sort key, what the table orders by after the count. A table is an
 * aggregate, so its key is the row's own grouping, not an id: the start of
 * each grouping column and a digest of them all, so it is short whatever the
 * names are.
 *
 * A table's counts move as calls arrive, so every page of one table reads
 * the period that ended when its first page was read (`to`, in milliseconds
 * since the epoch): a later page against a later period would skip or repeat
 * the rows whose counts changed between them. A cursor issued before it was
 * carried has none, and its page reads the period ending now.
 */
export interface TableCursor {
  readonly calls: number;
  readonly key: readonly string[];
  readonly to?: number;
}

type TableKind = 'agent_tool_tools' | 'agent_tool_clients';

const serializedSchema = z
  .object({
    v: z.literal(1),
    kind: z.enum(['agent_tool_tools', 'agent_tool_clients']),
    // A table's count is a PostgreSQL integer, and PostgreSQL cannot hold
    // the NUL character, so a larger count or a key with NUL is a link we
    // never issued, refused here rather than by the query.
    calls: z.number().int().nonnegative().max(2_147_483_647),
    // A time PostgreSQL holds, from 1970 to what a JavaScript date can say.
    to: z.number().int().nonnegative().max(8_640_000_000_000_000).optional(),
    key: z
      .array(
        z
          .string()
          .max(1_024)
          .refine((part) => !part.includes('\u0000')),
      )
      .max(8),
  })
  .strict();

export function encodeTableCursor(
  kind: TableKind,
  cursor: TableCursor,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      kind,
      calls: cursor.calls,
      key: cursor.key,
      to: cursor.to,
    }),
    'utf8',
  ).toString('base64url');
}

/** The page a cursor names, or nothing for the first page. */
export function decodeTableCursor(
  kind: TableKind,
  keyLength: number,
  encoded: string | undefined,
): TableCursor | undefined {
  if (encoded === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return invalidCursor();
  }
  const parsed = serializedSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.kind !== kind ||
    parsed.data.key.length !== keyLength
  )
    return invalidCursor();
  const { calls, key, to } = parsed.data;
  return to === undefined ? { calls, key } : { calls, key, to };
}
