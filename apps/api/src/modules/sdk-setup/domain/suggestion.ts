import type { GithubRepository } from '../../../ports/integration-vendor.js';

/**
 * Whether a repository is likely to need the SDK, for the setup list's
 * first ticks: one written in a
 * language an Agentrail SDK covers, by GitHub's own guess in the listing
 * already read. Reading each repository's tree and manifests for this would
 * cost a token and several reads per repository on every page load, against
 * the installation's hourly limit, and seconds of waiting. Pure.
 */

/** GitHub's names for the languages an SDK covers. */
const LIKELY = new Set(['TypeScript', 'JavaScript', 'Go', 'Python']);

const DAY_MS = 86_400_000;

function pushedAgo(pushedAt: string, now: Date): string {
  const days = Math.floor((now.getTime() - Date.parse(pushedAt)) / DAY_MS);
  if (days < 1) return 'pushed today';
  return days === 1 ? 'pushed 1 day ago' : `pushed ${String(days)} days ago`;
}

/** The reason one is suggested ("TypeScript, pushed 3 days ago"), or null. */
export function suggestionOf(
  repository: Pick<GithubRepository, 'language' | 'pushedAt'>,
  now: Date,
): string | null {
  const language = repository.language;
  if (language === undefined || language === null || !LIKELY.has(language))
    return null;
  return repository.pushedAt === null
    ? language
    : `${language}, ${pushedAgo(repository.pushedAt, now)}`;
}
