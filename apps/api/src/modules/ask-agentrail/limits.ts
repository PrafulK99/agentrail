import { ApplicationError } from '../../errors/index.js';
import { QUESTIONS_PER_DAY, QUESTIONS_PER_MINUTE } from './constants.js';

/**
 * The question limits: the repository counts under the
 * person's lock; this compares and writes the sentence.
 */

/** A person's questions in this organization, counted under their lock. */
export interface QuestionCounts {
  readonly lastMinute: number;
  /** When the oldest of `lastMinute` was asked; null when there is none. */
  readonly oldestInLastMinute: Date | null;
  /** Since 00:00 UTC. */
  readonly today: number;
}

/**
 * Refused: the person reached a limit. Its own class and code, because the
 * web app shows it above the composer instead of as a toast.
 */
export class QuestionLimitError extends ApplicationError {
  readonly code = 'ASK_LIMIT_REACHED';
  readonly statusCode = 429;

  constructor(message: string) {
    super(message);
  }
}

/**
 * Whether the limits apply to an organization: Agentrail's one
 * place to let an organization skip them once paid accounts exist. In this
 * version they apply to every organization.
 */
export function limitsApply(orgId: string): boolean {
  void orgId;
  return true;
}

const MINUTE_MS = 60_000;

/**
 * The refusal's sentence when a limit is reached, or null. The time the
 * person can ask again is written in their own time zone, an IANA name the
 * browser sent.
 */
export function limitRefusal(
  counts: QuestionCounts,
  now: Date,
  timeZone: string,
): string | null {
  if (counts.today >= QUESTIONS_PER_DAY) {
    const tomorrow = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    return `You've asked ${String(QUESTIONS_PER_DAY)} questions today. You can ask again at ${timeOf(tomorrow, timeZone)}.`;
  }
  if (
    counts.lastMinute >= QUESTIONS_PER_MINUTE &&
    counts.oldestInLastMinute !== null
  ) {
    // Rounded up to the minute shown, so the time said is never too early.
    const freed = new Date(
      Math.ceil((counts.oldestInLastMinute.getTime() + MINUTE_MS) / MINUTE_MS) *
        MINUTE_MS,
    );
    return `You've asked ${String(QUESTIONS_PER_MINUTE)} questions in the last minute. You can ask again at ${timeOf(freed, timeZone)}.`;
  }
  return null;
}

/** "5:30 AM", in the person's time zone. */
function timeOf(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(at);
}
