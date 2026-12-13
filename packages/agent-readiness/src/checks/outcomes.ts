import type {
  CaptureBundle,
  Finding,
  Observation,
  Outcome,
  ReadinessCheckStatus,
  ReadinessDetails,
} from '@agentrail/readiness-contracts';

import { catalogById, type CatalogId } from '../catalog.js';
import type { CheckOutcome } from '../domain/outcome.js';
import { metadata } from './api-auth/metadata.js';
import {
  assertion,
  entryRefusal,
  finding,
  mediaType,
  notReached,
  pageFor,
  successful,
  unavailable,
} from './foundations/http.js';
import { EngineInvariantError } from '../domain/engine-error.js';
import { probeRead, requestHeader, websiteOf } from './site-reads.js';

import type { ReasonCode } from '../remediation/details.js';

const FINDING_OUTCOME: Readonly<Record<ReadinessCheckStatus, Outcome>> = {
  passed: 'pass',
  warning: 'fail',
  failed: 'fail',
  not_applicable: 'not_applicable',
  couldnt_check: 'unverified',
};

/** How a check ended; a warning says how many of its points it earned. */
export type Verdict =
  | { readonly status: Exclude<ReadinessCheckStatus, 'warning'> }
  | { readonly status: 'warning'; readonly earned: number };

export const PASSED: Verdict = { status: 'passed' };
export const FAILED: Verdict = { status: 'failed' };
export const NOT_APPLICABLE: Verdict = { status: 'not_applicable' };
export const COULDNT_CHECK: Verdict = { status: 'couldnt_check' };
export const warning = (earned: number): Verdict => ({
  status: 'warning',
  earned,
});

/**
 * A check's outcome with its one finding: the evidence it rests on, about
 * the resource it judged. Passed earns all the check's points; failed, not
 * applicable and couldn't check earn none.
 */
export function judged(
  id: CatalogId,
  verdict: Verdict,
  reasonCode: ReasonCode,
  evidence: readonly Observation[],
  options: {
    readonly details?: ReadinessDetails;
    readonly resourceId?: string;
    readonly surfaceIds?: readonly string[];
  } = {},
): CheckOutcome {
  const entry = catalogById.get(id);
  if (!entry) throw new EngineInvariantError(`the catalogue has no ${id}`);
  const { status } = verdict;
  const earned =
    verdict.status === 'passed'
      ? entry.points
      : verdict.status === 'warning'
        ? verdict.earned
        : 0;
  const resourceId = options.resourceId ?? evidence[0]?.resourceId;
  const findings: Finding[] = resourceId
    ? [
        finding(
          id,
          resourceId,
          options.surfaceIds ?? [
            ...new Set(evidence.flatMap((o) => o.surfaceIds)),
          ],
          [assertion('result', FINDING_OUTCOME[status], reasonCode, evidence)],
        ),
      ]
    : [];
  return {
    status,
    earned,
    reasonCode,
    details: options.details ?? {},
    findings,
  };
}

/**
 * A file the scan asked for and never got an answer about, addressed at the
 * website's origin so the finding still names it.
 */
export function unanswered(bundle: CaptureBundle, path: string) {
  const website = websiteOf(bundle);
  return {
    resourceId: new URL(path, website.url).href,
    surfaceIds: [website.id],
  };
}

/** What the scan's plain read (no JavaScript) got for the website's entry page; never a browser view. */
export function entryPage(bundle: CaptureBundle): Observation | undefined {
  return pageFor(
    {
      ...bundle,
      observations: bundle.observations.filter((o) => o.kind !== 'browser'),
    },
    websiteOf(bundle).url,
  );
}

/**
 * Why agents could not read the entry page -- a refusal, robots.txt, a
 * timeout, a server error -- or null when they could. "Agents can't get in"
 * fails the checks that need the page, with this cause.
 */
export function entryCause(entry: Observation | undefined): string | null {
  if (!entry) return 'collection.not_observed';
  return entryRefusal(entry) ?? unavailable(entry);
}

/** An HTML page the scan read whole, plainly (no JavaScript). */
export function readablePage(o: Observation): boolean {
  return (
    o.kind === 'http' &&
    metadata(o) === null &&
    !notReached(o) &&
    o.state === 'complete' &&
    successful(o) &&
    mediaType(o) === 'text/html'
  );
}

/**
 * Every HTML page the scan read whole, the entry page first. A read that
 * tested the site is not one, nor is a file asked for as Markdown that
 * answered with the app's HTML shell (a single-page app's /index.md).
 */
export function readablePages(bundle: CaptureBundle): Observation[] {
  const entry = entryPage(bundle);
  const pages = bundle.observations.filter(
    (o) =>
      readablePage(o) &&
      !probeRead(o, bundle) &&
      !requestHeader(o, 'accept')?.startsWith('text/markdown'),
  );
  return entry && readablePage(entry)
    ? [entry, ...pages.filter((o) => o.id !== entry.id)]
    : pages;
}

/**
 * The file the scan read at a well-known address of the site, whether it
 * probed the address or a page linked to it (the collector reads each file
 * once, recorded as advertised when a page named it).
 */
export function wellKnownFile(
  bundle: CaptureBundle,
  operation: string,
  path: string,
): Observation | undefined {
  const origins = new Set([
    new URL(websiteOf(bundle).url).origin,
    new URL(entryPage(bundle)?.finalUrl ?? websiteOf(bundle).url).origin,
  ]);
  return bundle.observations.find((o) => {
    const url = new URL(o.requestedUrl);
    return (
      metadata(o)?.operation === operation &&
      url.pathname === path &&
      origins.has(url.origin)
    );
  });
}
