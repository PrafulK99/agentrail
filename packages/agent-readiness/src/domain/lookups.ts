import {
  READINESS_LOOKUP_SOURCES,
  type ReadinessLookups,
} from '@agentrail/readiness-contracts';

function everySource(
  subject: ReadinessLookups['subject'],
  cause: string,
  status: 'failed' | 'not_asked',
): ReadinessLookups {
  return {
    version: 1,
    subject,
    productTerm: { status: 'unanswered', cause },
    sources: Object.fromEntries(
      READINESS_LOOKUP_SOURCES.map((source) => [source, { status, cause }]),
    ) as ReadinessLookups['sources'],
  };
}

/**
 * Lookups where no source was asked, each `not_asked` with `cause`: what a
 * scan scored without its lookups reads (one run on the scanning machine).
 * Every check that needs one is couldn't-check, saying why, and none of them
 * counts: nothing was asked, so nothing failed.
 */
export function unansweredLookups(
  subject: ReadinessLookups['subject'],
  cause: string,
): ReadinessLookups {
  return everySource(subject, cause, 'not_asked');
}

/**
 * Lookups that were due but could not be made, each source failed with
 * `cause` (the company to look up could not be named): every check that
 * needs one is couldn't-check and counts at none of its points.
 */
export function failedLookups(
  subject: ReadinessLookups['subject'],
  cause: string,
): ReadinessLookups {
  return everySource(subject, cause, 'failed');
}
