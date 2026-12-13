import { DatabaseUnavailableError } from '@agentrail/db';
import { lru } from 'tiny-lru';

const FRESH_MS = 30_000;
const MAX_STALE_AGE_MS = 10 * 60_000;
const MAX_ENTRIES = 10_000;

interface Entry<Source> {
  lastRead: { readonly source: Source | null; readonly at: number } | undefined;
  pending: Promise<Source | null> | undefined;
}

/** Positive and negative results share a bounded cache keyed by secret hash. */
export function createSourceCache<Source>(
  read: (hash: string) => Promise<Source | undefined>,
  now: () => number,
  reportFailure: (error: Error) => void,
) {
  const cache = lru<Entry<Source>>(MAX_ENTRIES);

  async function refresh(
    hash: string,
    entry: Entry<Source>,
  ): Promise<Source | null> {
    // Use the start of the read so a concurrent revocation cannot extend
    // the freshness of an older snapshot by the duration of the query.
    const at = now();
    try {
      const source = (await read(hash)) ?? null;
      entry.lastRead = { source, at };
      return source;
    } catch (error) {
      const previous = entry.lastRead;
      if (
        error instanceof DatabaseUnavailableError &&
        previous !== undefined &&
        previous.source !== null &&
        now() - previous.at < MAX_STALE_AGE_MS
      ) {
        reportFailure(error);
        return previous.source;
      }
      throw error;
    }
  }

  return (hash: string): Promise<Source | null> => {
    const entry = cache.get(hash) ?? {
      lastRead: undefined,
      pending: undefined,
    };
    if (entry.lastRead !== undefined && now() - entry.lastRead.at < FRESH_MS)
      return Promise.resolve(entry.lastRead.source);
    entry.pending ??= refresh(hash, entry).finally(() => {
      entry.pending = undefined;
    });
    cache.set(hash, entry);
    return entry.pending;
  };
}
