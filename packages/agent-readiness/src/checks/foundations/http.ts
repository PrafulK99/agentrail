import { MIMEType } from 'node:util';
import { parse as parseContentDisposition } from 'content-disposition';
import { EngineInvariantError } from '../../domain/engine-error.js';
import { canonicalHttpUrl } from '../../domain/identity.js';
import { parseDocument } from './document-structure.js';
import { parseMarkdown } from './markdown.js';
import { inspectXmlIdentity } from './sitemap.js';
import { PAGE_ACCEPT, probeRead, requestHeader } from '../site-reads.js';
import type {
  CaptureBundle,
  Assertion,
  Finding,
  Observation,
  Outcome,
} from '@agentrail/readiness-contracts';

export const readabilityHeuristic = Object.freeze({
  version: 'agentrail-readability-v1',
  minimumMainCharacters: 1,
  soft404MinimumWords: 20,
  soft404Jaccard: 0.9,
  parserCharacters: 5_242_880,
  parserNodes: 50_000,
  parserDepth: 128,
});

/**
 * Reason codes recorded when the collector skipped or hashed a response body
 * without retaining text.
 */
export const COLLECTION_REASON = Object.freeze({
  NOT_A_PAGE: 'collection.not_a_page',
  DIGEST_ONLY: 'collection.digest_only',
} as const);

export type UnreadBodyReason =
  (typeof COLLECTION_REASON)[keyof typeof COLLECTION_REASON];

/**
 * The MIME essence (`type/subtype`, lowercased, without parameters) parsed per
 * the WHATWG MIME Sniffing Standard via Node's built-in `MIMEType`, or empty
 * when absent or syntactically invalid.
 */
export function parseMediaType(value: string | null | undefined): string {
  if (!value) return '';
  try {
    return new MIMEType(value).essence;
  } catch (error) {
    if (error instanceof TypeError) return '';
    throw error;
  }
}

/**
 * The disposition type of a Content-Disposition header (RFC 6266), lowercased
 * without parameters (`attachment`, `inline`, etc.), or empty when absent.
 */
export function parseDispositionType(value: string | null | undefined): string {
  if (!value) return '';
  const { type } = parseContentDisposition(value);
  // The parser tolerates malformed fields. Keep only an RFC 9110 token,
  // since the returned value is also persisted as redacted header evidence.
  return /^[!#$%&'*+.^_`|~a-z0-9-]+$/u.test(type) ? type : '';
}

export function mediaType(observation: Observation): string {
  return parseMediaType(
    observation.response.headers.find(
      (h) => h.name.toLowerCase() === 'content-type',
    )?.value,
  );
}
/**
 * Records of what the scan never read: a link out of its scope, one robots.txt
 * refuses, a page its budget cut off, a link that led to a download rather
 * than a page (`readsAsDocument`), whose body the collector does not read, or
 * a skill archive read only for its digest (which the Agent Skills index
 * check alone compares). They count neither way.
 */
export const notReachedReasons: readonly string[] = [
  'destination.out_of_scope',
  'destination.robots_disallowed',
  'collection.deadline_exhausted',
  COLLECTION_REASON.NOT_A_PAGE,
  COLLECTION_REASON.DIGEST_ONLY,
];
/** True when the collector skipped the body because the response is a download, not a page. */
export const isNotAPage = (observation: Observation): boolean =>
  observation.reasonCode === COLLECTION_REASON.NOT_A_PAGE;
/** True when the collector hashed the body without keeping text (a sampled skill archive). */
export const isDigestOnly = (observation: Observation): boolean =>
  observation.reasonCode === COLLECTION_REASON.DIGEST_ONLY;
/**
 * A read the collector made for its answer only, without keeping its body: a
 * link that led to a download (`COLLECTION_REASON.NOT_A_PAGE`) or the sampled
 * skill archive, kept as its digest (`COLLECTION_REASON.DIGEST_ONLY`). The
 * collector records either only for a successful answer, so the address
 * resolves, and its status and type are observed facts, though no check reads
 * its body.
 */
export const answeredDownload = (observation: Observation): boolean =>
  observation.kind === 'http' &&
  (isNotAPage(observation) || isDigestOnly(observation));
/**
 * The media types the checks parse from a page read, and so the documents a
 * page the crawl follows is read as: HTML, Markdown, plain text (an llms.txt,
 * a Markdown copy served as text), XML (a sitemap) and JSON (a declared
 * document), any `+xml` or `+json` type included. A successful page read
 * answered with any other type (an installer, a video, a PDF, an archive, a
 * CSV export) is a download: the collector records its answer and does not
 * read its body (`COLLECTION_REASON.NOT_A_PAGE`).
 */
const DOCUMENT_TYPES: readonly string[] = [
  'text/html',
  'application/xhtml+xml',
  'text/markdown',
  'text/plain',
  'text/xml',
  'application/xml',
  'application/json',
];
export function readsAsDocument(type: string): boolean {
  return (
    DOCUMENT_TYPES.includes(type) ||
    type.endsWith('+json') ||
    type.endsWith('+xml')
  );
}
/**
 * The media types that name no type: none at all, the MIME Sniffing
 * Standard's unknown types, and `application/octet-stream`, which servers send
 * for any file they have no type for (readiness.example.com serves its JSON as
 * one). What such an answer is can only be told from its bytes.
 * https://mimesniff.spec.whatwg.org/#mime-type-sniffing-algorithm
 */
export function untypedMediaType(type: string): boolean {
  return [
    '',
    'unknown/unknown',
    'application/unknown',
    '*/*',
    'application/octet-stream',
  ].includes(type);
}
/**
 * Header-based classification of a successful response for a page read:
 * - `'download'`: `Content-Disposition: attachment` (RFC 6266) or a media type
 *   the checks do not parse (`!readsAsDocument`: installer, video, PDF, image,
 *   archive, CSV export).
 * - `'document'`: a media type the checks parse (`readsAsDocument`) without an
 *   attachment disposition.
 * - `'unknown'`: no type or a generic/unknown type (`untypedMediaType`), so
 *   only the response bytes can tell.
 */
export type ResponseBodyClassification = 'download' | 'document' | 'unknown';
export function classifyResponseHeaders(headers: {
  contentType?: string | null | undefined;
  contentDisposition?: string | null | undefined;
}): ResponseBodyClassification {
  if (parseDispositionType(headers.contentDisposition) === 'attachment')
    return 'download';
  const type = parseMediaType(headers.contentType);
  if (untypedMediaType(type)) return 'unknown';
  return readsAsDocument(type) ? 'document' : 'download';
}
export const notReached = (observation: Observation) =>
  notReachedReasons.includes(observation.reasonCode ?? '');
/**
 * The body of a response the collector received. It keeps the body of every
 * page and file it reads, so asking for the body of an observation without
 * one is a bug in the caller or broken evidence: it throws. A read it answered
 * with a download (`answeredDownload`: an attachment, or a type the checks do
 * not parse) keeps no body and is recorded `unsupported`, and neither does a
 * browser view: a check that reads bodies only from successful reads never
 * meets one, and a check that counts a download as an answer
 * (`servesMarkdown`) reads its body only where `response.text` holds one.
 */
export function body(observation: Observation): string {
  if (observation.response.text === null)
    throw new EngineInvariantError(
      'Reading a response body failed: the evidence holds none',
    );
  return observation.response.text;
}
/**
 * Why the collector could not read something. It names a reason for every
 * observation that is not complete or missing; one without is broken evidence.
 */
export function failureReason(observation: Observation): string {
  if (observation.reasonCode === null)
    throw new EngineInvariantError(
      'Reading why the collector could not read something failed: the evidence names no reason',
    );
  return observation.reasonCode;
}
export function unavailable(observation?: Observation): string | null {
  if (!observation) return 'collection.not_observed';
  if (
    observation.state === 'blocked' ||
    [401, 403, 429].includes(observation.response.status ?? 0)
  )
    return 'collection.access_blocked';
  if (observation.state !== 'complete' && observation.state !== 'missing')
    return failureReason(observation);
  if ((observation.response.status ?? 0) >= 500)
    return 'collection.server_error';
  return null;
}
/**
 * Why agents can't get into a surface's entry page, or null when they can.
 * A refusal (robots.txt, 401/403/429, a private address) or no answer (timeout,
 * refused connection, server error) is a failure, never a couldn't-check.
 */
export function entryRefusal(entry: Observation): string | null {
  const status = entry.response.status ?? 0;
  if ([401, 403, 429].includes(status) || status >= 500)
    return 'access.http_' + status;
  if (entry.state === 'blocked' || entry.state === 'error')
    return failureReason(entry);
  return null;
}
export function successful(observation: Observation): boolean {
  return (
    observation.state === 'complete' &&
    (observation.response.status ?? 0) >= 200 &&
    (observation.response.status ?? 0) < 300
  );
}
export function soft404Similarity(text: string, baseline: string): boolean {
  const words = (value: string) =>
    new Set(value.toLowerCase().split(/\s+/u).filter(Boolean));
  const a = words(text),
    b = words(baseline);
  if (
    a.size < readabilityHeuristic.soft404MinimumWords ||
    b.size < readabilityHeuristic.soft404MinimumWords
  )
    return false;
  return (
    [...a].filter((w) => b.has(w)).length / new Set([...a, ...b]).size >=
    readabilityHeuristic.soft404Jaccard
  );
}
export function assertion(
  id: string,
  outcome: Outcome,
  reasonCode: string,
  observations: readonly Observation[] = [],
): Assertion {
  return {
    id,
    outcome,
    reasonCode,
    evidenceIds: [...new Set(observations.map((o) => o.id))],
  };
}
export function finding(
  checkId: string,
  resourceId: string,
  surfaceIds: readonly string[],
  assertions: readonly Assertion[],
): Finding {
  const outcome = assertions.some((a) => a.outcome === 'fail')
    ? 'fail'
    : assertions.some((a) => a.outcome === 'unverified')
      ? 'unverified'
      : assertions.every((a) => a.outcome === 'not_applicable')
        ? 'not_applicable'
        : 'pass';
  return {
    checkId,
    checkVersion: '1.0.0',
    resourceId,
    surfaceIds,
    assertions,
    outcome,
    reasonCode:
      assertions.find((a) => a.outcome === outcome)?.reasonCode ??
      checkId + '.observed',
    evidenceIds: [...new Set(assertions.flatMap((a) => a.evidenceIds))],
  };
}

/**
 * The pages and files the scan read, without the reads it made only to test
 * the site (the entry address as an AI agent, for Markdown or in agent mode,
 * and the made-up address): those are not what lives at an address.
 */
export function observations(bundle: CaptureBundle): Observation[] {
  return bundle.observations.filter(
    (o) => (o.kind === 'http' || o.kind === 'browser') && !probeRead(o, bundle),
  );
}
/**
 * A read the crawl made of an address as a page (`PAGE_ACCEPT`): a page a
 * link led to, and the sandbox's root files and the made-up address, which
 * the collector also asks for as a page. A file agents read (robots.txt, a
 * sitemap, llms.txt) is asked for with the file's own types, as
 * ChatGPT-User, and is what a file check judges when both exist.
 */
export const crawledAsPage = (o: Observation): boolean =>
  requestHeader(o, 'accept') === PAGE_ACCEPT;
/**
 * The reads of a file to judge among an address's plain reads: every read
 * asked for as a file, or the crawl's page reads only when there is none.
 */
function agentReadsOf(reads: readonly Observation[]): readonly Observation[] {
  const asFile = reads.filter((o) => !crawledAsPage(o));
  return asFile.length ? asFile : reads;
}
/** The read of a file to judge among an address's plain reads. */
function asAgentReads(reads: readonly Observation[]): Observation | undefined {
  return agentReadsOf(reads)[0];
}
/**
 * The files the scan read by address (robots.txt, sitemaps, llms.txt), as an
 * agent reads them: every read asked for as a file, or, only when an address
 * has none, the page reads the crawl made of the address
 * after following a link (which a site can answer differently: a CDN that
 * refuses ChatGPT-User serves a browser). Never a download, whose body was
 * not read, and never Chrome's render, which holds no body.
 */
export function fileReads(bundle: CaptureBundle): Observation[] {
  const byUrl = new Map<string, Observation[]>();
  for (const o of observations(bundle))
    if (o.kind === 'http' && !answeredDownload(o)) {
      const identity = canonicalHttpUrl(o.requestedUrl);
      byUrl.set(identity, [...(byUrl.get(identity) ?? []), o]);
    }
  return [...byUrl.values()].flatMap((reads) => agentReadsOf(reads));
}
// Built once per bundle, so looking up thousands of sitemap locations costs one
// pass over the observations instead of one pass per location.
const pagesByUrl = new WeakMap<CaptureBundle, Map<string, Observation[]>>();
function pageIndex(bundle: CaptureBundle): Map<string, Observation[]> {
  const known = pagesByUrl.get(bundle);
  if (known) return known;
  const index = new Map<string, Observation[]>();
  for (const o of observations(bundle)) {
    const identity = canonicalHttpUrl(o.requestedUrl);
    index.set(identity, [...(index.get(identity) ?? []), o]);
  }
  pagesByUrl.set(bundle, index);
  return index;
}
/** Every plain or browser read of a URL the scan made. */
export function pagesFor(
  bundle: CaptureBundle,
  url: string,
): readonly Observation[] {
  return pageIndex(bundle).get(canonicalHttpUrl(url)) ?? [];
}
/**
 * The page read of a URL: never the skill archive's digest read of the same
 * address, which is no page read (`COLLECTION_REASON.DIGEST_ONLY`).
 */
export function pageFor(
  bundle: CaptureBundle,
  url: string,
): Observation | undefined {
  const matching = pagesFor(bundle, url).filter((o) => !isDigestOnly(o));
  // A plain read before Chrome's render of the same address, which holds no
  // body and no media type (a Markdown file is still Markdown to an agent).
  const plain = matching.filter((o) => o.kind === 'http');
  return (
    plain.find((o) => mediaType(o) !== 'text/markdown') ??
    plain[0] ??
    matching[0]
  );
}
/**
 * The read of a file at a URL as an agent reads it: the first read made as
 * an agent, or the crawl's page read only when there is none. The collector
 * reads each file once as an agent per scan, so there is one to pick; a
 * bundle that merges repeated captures is judged on its first.
 */
export function fileFor(
  bundle: CaptureBundle,
  url: string,
): Observation | undefined {
  return asAgentReads(
    pagesFor(bundle, url).filter(
      (o) => o.kind === 'http' && !answeredDownload(o),
    ),
  );
}
export function content(o: Observation) {
  return mediaType(o) === 'text/markdown'
    ? parseMarkdown(body(o))
    : parseDocument(body(o), o.finalUrl);
}

/** A site's percent-encoded text decoded, or null when an escape is broken. */
export function decodeComponent(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}
/** A site's text as JSON, or null when it is not JSON. */
export function readJson(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
export function evaluateHttp(
  bundle: CaptureBundle,
  entry: Observation,
  surfaceId: string,
): Assertion[] {
  const parsed = content(entry),
    a: Assertion[] = [];
  const expected = [
    'text/html',
    'application/xhtml+xml',
    'text/plain',
    'text/markdown',
  ].includes(mediaType(entry));
  a.push(
    assertion(
      'entry-access',
      successful(entry) && expected && !!body(entry).trim() ? 'pass' : 'fail',
      'http.entry_access',
      [entry],
    ),
  );
  // Any plain read the site answered as missing; Chrome's render holds no body.
  const baseline = observations(bundle)
    .filter((o) => o.kind === 'http')
    .find(
      (o) =>
        o.state === 'missing' &&
        new URL(o.finalUrl).origin === new URL(entry.finalUrl).origin &&
        soft404Similarity(parsed.text, content(o).text),
    );
  const declared = observations(bundle).filter(
    (o) =>
      o.surfaceIds.includes(surfaceId) &&
      successful(o) &&
      [
        'application/xml',
        'text/xml',
        'text/markdown',
        'application/json',
        'application/ld+json',
      ].includes(mediaType(o)),
  );
  const identities = declared.map((o) =>
    mediaType(o).includes('xml')
      ? inspectXmlIdentity(body(o))
      : mediaType(o) === 'text/markdown'
        ? parseMarkdown(body(o)).html
          ? 'invalid'
          : 'complete'
        : readJson(body(o))
          ? 'complete'
          : 'invalid',
  );
  const invalid = identities.includes('invalid');
  const incomplete =
    identities.includes('unsupported') || identities.includes('truncated');
  a.push(
    assertion(
      'response-identity',
      baseline || invalid || !expected
        ? 'fail'
        : !parsed.complete || incomplete
          ? 'unverified'
          : 'pass',
      baseline
        ? 'http.soft_404_similarity'
        : invalid
          ? 'http.invalid_representation'
          : 'http.response_identity',
      baseline ? [entry, baseline] : [entry, ...declared],
    ),
  );
  return a;
}
