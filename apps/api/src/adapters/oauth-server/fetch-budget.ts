/**
 * How often the sign-in server may fetch client metadata documents from one
 * host. A document it read is cached, so this binds only on
 * fetches that keep failing: without it, anyone could make the API send as
 * many requests as they like to a public host of their choosing, by naming a
 * document there that never loads. One budget per process.
 */
export interface FetchBudget {
  /** Whether one more fetch from this host fits this minute; counts it if so. */
  allow(host: string): boolean;
}

const WINDOW_MS = 60_000;
/** Hosts remembered before ended windows are swept. */
const REMEMBERED_HOSTS = 10_000;

export function createFetchBudget(options: {
  readonly perMinute: number;
  readonly now: () => number;
}): FetchBudget {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    allow(host) {
      const now = options.now();
      const window = windows.get(host);
      if (window === undefined || now - window.start >= WINDOW_MS) {
        if (windows.size >= REMEMBERED_HOSTS) {
          for (const [key, value] of windows) {
            if (now - value.start >= WINDOW_MS) windows.delete(key);
          }
        }
        windows.set(host, { start: now, count: 1 });
        return true;
      }
      if (window.count >= options.perMinute) return false;
      window.count += 1;
      return true;
    },
  };
}
