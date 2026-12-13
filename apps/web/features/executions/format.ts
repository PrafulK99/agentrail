export const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const clockTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

/** Whether `at` falls on the local calendar day of `now`. */
export function sameLocalDay(at: string, now: number) {
  const date = new Date(at);
  const today = new Date(now);
  return (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  );
}

export function timeOfDay(at: string) {
  return clockTime.format(new Date(at));
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

// Largest first, in seconds. Days run on into weeks, as in "21 days ago".
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['year', 365 * 24 * 60 * 60],
  ['month', 30 * 24 * 60 * 60],
  ['day', 24 * 60 * 60],
  ['hour', 60 * 60],
  ['minute', 60],
];

// "3 minutes ago", "yesterday", "last month".
export function timeAgo(at: string, now: number) {
  const seconds = (Date.parse(at) - now) / 1000;
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  return unit
    ? relative.format(Math.round(seconds / unit[1]), unit[0])
    : relative.format(Math.round(seconds), 'second');
}

// From the attempt's claim to its end: what the agent's run took.
export function durationOf(startedAt: string, endedAt: string) {
  return secondsLabel(
    Math.max(
      0,
      Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000),
    ),
  );
}

// A length of time in seconds as "1h 4m", "3m 12s" or "48s".
export function secondsLabel(total: number) {
  const seconds = Math.round(total);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${String(hours)}h ${String(minutes % 60)}m`;
  if (minutes > 0) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(seconds)}s`;
}

const AGENT_NAMES: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  'grok-build': 'Grok Build',
  'muse-code': 'Muse Code',
  pi: 'Pi',
  openclaw: 'OpenClaw',
};

// The catalogue id as a person reads it: the known agents by name, and any
// other as its words.
export function agentLabel(agent: string) {
  return (
    AGENT_NAMES[agent] ??
    agent
      .split('-')
      .map((part) =>
        part.length === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1),
      )
      .join(' ')
  );
}

// `github.com/owner/repository`: the scheme says nothing a reader needs.
export function repositoryName(url: string) {
  return url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
}
