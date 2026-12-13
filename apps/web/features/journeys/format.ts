import type { Journey } from '@agentrail/contracts';

export const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const regionNames = new Intl.DisplayNames(undefined, { type: 'region' });

// Where a journey came from, by the names its row shows: the city (else the
// region), the country's name and all of it in one line; null when its
// location recorded none of them.
export function placeOf(location: Journey['location']) {
  if (!location) return null;
  const country =
    location.country === null
      ? null
      : (regionNames.of(location.country) ?? location.country);
  const local = location.city ?? location.region;
  if (local === null && country === null) return null;
  return {
    local,
    country,
    full: [location.city, location.region, country]
      .filter((part) => part !== null)
      .join(', '),
  };
}

// A step's time to the second, where steps a moment apart must read apart.
export const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

// Largest first, in seconds.
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['year', 365 * 24 * 60 * 60],
  ['month', 30 * 24 * 60 * 60],
  ['day', 24 * 60 * 60],
  ['hour', 60 * 60],
  ['minute', 60],
];

// "3 minutes ago", "yesterday", against when the list was read.
export function timeAgo(at: string, now: number) {
  const seconds = (Date.parse(at) - now) / 1000;
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);
  return unit
    ? relative.format(Math.round(seconds / unit[1]), unit[0])
    : relative.format(Math.round(seconds), 'second');
}

// A length of time as "1h 4m", "3m 12s", "48s" or "850ms": an agent's
// steps are often under a second apart.
export function durationLabel(milliseconds: number) {
  const ms = Math.max(0, Math.round(milliseconds));
  if (ms < 1000) return `${String(ms)}ms`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${String(hours)}h ${String(minutes % 60)}m`;
  if (minutes > 0) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(seconds)}s`;
}

// Offset from the journey's start, as the timeline shows it: "0:06", "4:16".
export function elapsed(startedAt: string, at: string) {
  return offsetClock(Date.parse(at) - Date.parse(startedAt));
}

// A number of milliseconds into the journey, as `elapsed` writes it.
export function offsetClock(milliseconds: number) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60);
  const padded = seconds.toString().padStart(2, '0');
  if (minutes < 60) return `${String(minutes)}:${padded}`;
  const hours = Math.floor(minutes / 60);
  return `${String(hours)}:${(minutes % 60).toString().padStart(2, '0')}:${padded}`;
}

// A body's size as "812 B", "4.1 KB" or "2.3 MB".
export function bytesLabel(bytes: number) {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
