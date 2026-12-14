import type { ScanRef } from './scan-lifecycle.js';

/**
 * The few numbers and rules a scan's life depends on, stated once.
 */

/**
 * One scan's time budget: the product's starting value, to be
 * revisited against real scans. Each scan keeps the budget it was claimed
 * with, so changing this never re-judges a scan already taken.
 */
export const SCAN_BUDGET_SECONDS = 10 * 60;

/**
 * How long after its budget a running scan may stay silent before the API
 * ends it. A starting value: the worker reports once, after the collector
 * stops and its evidence is stored, and pulling the image does not spend the
 * budget, so the report can arrive well after the budget itself.
 */
export const SILENCE_BUFFER_SECONDS = 30 * 60;

/**
 * How long after its report a scan may still be scoring before the hourly job
 * sends its scoring again. Scoring took at most 53 minutes across 814 public
 * scans (measured 2026-11-15, queue waits in bursts included). A second send
 * for a scan whose run is only slow is skipped: the scoring function keeps
 * one run per scan (Inngest's `singleton`).
 */
export const SCORING_RESEND_SECONDS = 60 * 60;

/** With nothing saved, a workspace is scanned every seven days. */
export const DEFAULT_INTERVAL_DAYS = 7;

/**
 * A silent scan's ending, as a workspace member or a visitor reads it: the
 * claim time and budget behind it stay on the scan's row.
 */
export const SILENT_SCAN_CAUSE = `The scan stopped answering for ${String(SILENCE_BUFFER_SECONDS / 60)} minutes after its time ran out, so it was ended. Try scanning again.`;

/**
 * A scan that could not be scored, as a workspace member or a visitor reads
 * it. What went wrong is logged with the error, never shown.
 */
export const SCORING_FAILED_CAUSE =
  'The scan could not be scored because of a problem on our side. Try scanning again.';

/**
 * Where a scan's evidence lives. The worker is handed this and stores under
 * it without knowing whose scan it is; the API reads and writes beside it. A
 * workspace's scans are under its organization and workspace, the platform's
 * public scans under `public/`.
 */
export function evidencePrefix(scan: ScanRef): string {
  return scan.owner === 'workspace'
    ? `${scan.orgId}/${scan.workspaceId}/${scan.scanId}/`
    : `public/${scan.scanId}/`;
}

/** What the scan scored to, stored next to its evidence. */
export const RESULT_FILE = 'result.json';

/** What was decided about the site before scoring, stored next to its evidence. */
export const SITE_FACTS_FILE = 'site-facts.json';

/** The answers to the checks' own questions, stored next to its evidence. */
export const CHECK_ANSWERS_FILE = 'check-answers.json';
/** What outside sources said about the company, stored next to its evidence. */
export const LOOKUPS_FILE = 'lookups.json';
/**
 * Each source's outcome, stored as its step ends (`lookups/npm.json`) and
 * read back into the lookups file: a source's answer can be larger than an
 * Inngest step may return (the MCP Registry's servers named "github": over
 * 30,000 of them, 5 MB, on 13 Dec 2026).
 */
export function lookupSourceFile(source: string): string {
  return `lookups/${source}.json`;
}

/** The three files a worker stores for a scan that ended by itself. */
export const EVIDENCE_FILES = {
  scan: 'scan.json',
  observations: 'observations.jsonl',
  coverage: 'coverage.json',
} as const;

/**
 * A running scan whose worker has said nothing for its budget plus the
 * buffer. Elapsed time is compared, rather than a deadline computed, so a
 * scan is judged by the budget it was claimed with.
 */
export function isSilent(
  scan: { readonly claimedAt: Date; readonly budgetSeconds: number },
  now: Date,
): boolean {
  return (
    now.getTime() - scan.claimedAt.getTime() >
    (scan.budgetSeconds + SILENCE_BUFFER_SECONDS) * 1000
  );
}
