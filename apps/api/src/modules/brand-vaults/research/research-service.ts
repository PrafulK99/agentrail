import { createHash, randomUUID } from 'node:crypto';
import { BlobNotFoundError, type BlobStore } from '@agentrail/blob-storage';
import {
  BRAND_SURFACE_KINDS,
  TOP_PRODUCTS,
  attributeValueSchemas,
  readBrandVaultSnapshot,
  captureResultsSchema,
  type BrandResearchTrigger,
  type CaptureRequestUrl,
  type CaptureResult,
  type ResearchRunSource,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { siteHost } from '@agentrail/contracts/site';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { NonRetriableError } from 'inngest';
import { NodeHtmlMarkdown } from 'node-html-markdown';

import {
  auditWriter,
  type BulkAuditWriter,
} from '../../../audit/audit-writer.js';
import { shareLiveWorkspaceRow } from '../../../access/access-context-repository.js';
import { normaliseQuote } from '../../../domain/quote.js';
import { InvariantViolationError } from '../../../errors/invariant-violation-error.js';
import type {
  GithubSourceReader,
  GithubRepository,
} from '../../../ports/integration-vendor.js';
import {
  BlockedPageError,
  type BlockedPageReader,
} from '../../../ports/blocked-pages.js';
import type { AddressResolver } from '../../../ports/address-resolver.js';
import type { WikidataEntityLookup } from '../../../ports/wikidata-entities.js';
import type { PageCopyReader } from '../../../ports/brand-research.js';
import { endResearching } from '../../onboarding/index.js';
import { ensureProductTopics } from '../../topics/index.js';
import {
  CAPTURE_BUDGET_SECONDS,
  CAPTURE_SILENCE_BUFFER_SECONDS,
  captureKey,
  endRunCaptureRequests,
  endRunsCaptureRequests,
  endSilentCaptureRequest,
  findCaptureRequest,
  findReusableCaptures,
  insertCaptureRequest,
  insertCaptures,
  isWorkspaceClaimable,
} from '../capture-repository.js';
import {
  ensureEntities,
  endResearchRun,
  failResearchRuns,
  findCaptureIds,
  findAnsweredSources,
  findNewestAnswers,
  findNewestJobPages,
  insertListedJobPages,
  findOwnedUnendedResearchRuns,
  insertResearchAnswers,
  lockResearchRun,
  type AnsweredPage,
  type ListedJobPages,
  type OwnedResearchRun,
  findCurrentVersionId,
  findNewestFullRun,
  findNewestReadHashes,
  findRunReadUrls,
  addRunReusedUrls,
  findWorkspaceSite,
  hasOtherResearchRunInProgress,
  insertEvidence,
  insertFacts,
  insertResearchRun,
  markAttemptsWeighed,
  listCredentialSurfaces,
  findVersionPublishedDuring,
  insertVersion,
  listCurrentFacts,
  listWorkflowProductKeys,
  listEntities,
  moveCompanyFacts,
  moveFactStatuses,
  pageWorkspacesWithVersion,
  takeVersionId,
  type AnsweredSource,
  type Scope,
} from '../repository.js';
import { buildSnapshot, sameSnapshot } from '../snapshot.js';
import {
  privateCaptureKey,
  readBlobText,
  versionKey,
  writeBlobOnce,
} from '../snapshot-reader.js';
import type {
  Candidate,
  CandidateSource,
  CompanyContext,
  CurrentFact,
  EntityRef,
  Excerpt,
  PackageRecord,
  ReadDocument,
  ReaderOutput,
} from './candidate.js';
import {
  entityIdentity,
  ownDocsName,
  sourceOrigin,
  sourceUrl,
} from './candidate.js';
import {
  codeChecked,
  decide as decideWrites,
  modelChecked,
  readsDocument,
  readsPage,
  resolvedChecked,
  resolvedReads,
  unread,
  type FactMove,
} from './decider.js';
import {
  capabilitySourceUrls,
  changeSeedUrls,
  hasNoLinks,
  navLinks,
  inventory,
  inventoryMarkdown,
  nextRoundUrls,
  registryUrls,
  siteSeedUrls,
  surfacesWithoutHost,
} from './discover.js';
import {
  EXTRACTION_QUESTIONS,
  POINT_STATES,
  answerFindings,
  companyRef,
  isExtractable,
  type ExtractionPoint,
} from './extraction.js';
import {
  ownDomains as ownDomainsOf,
  type OutsideLine,
  type ReadPage,
} from './outside.js';
import {
  companyNames,
  soleProductKey,
  productSection,
  withOwnPackageOwners,
  withStepSurfaces,
  sectionFile,
  type FoundJob,
  type LineUnderstanding,
  type ListSource,
  type ProfileProduct,
} from './lists.js';
import {
  applyResolution,
  resolvedEntity,
  resolveByCode,
  type ResolvePass,
  type ResolveQuestion,
} from './resolve.js';
import { ownSiteName } from './names.js';
import { isPersonFact } from './person.js';
import {
  textWithoutMarkers,
  unmarkedUrls,
  withoutMarker,
} from './edge-markers.js';
import { findAgentImage } from '../../simulations/catalogue-repository.js';
import { DO_NOTHING_AGENT } from '../../simulations/catalogue-service.js';
import {
  publishProbeEnd,
  type ProbeReportedPublisher,
} from '../../simulations/probe-service.js';
import { readDocument } from './readers/index.js';
import {
  findProbeCaptures,
  endUnclaimedProbes,
  findProbesOfReleases,
  insertOrFindProbes,
  type UnclaimedProbe,
} from '../../simulations/probe-repository.js';
import { wikidataItemsNamed } from './readers/json-ld.js';
import type { ReaderParseError } from './readers/parse.js';
import {
  installedOrLinkedPackages,
  installedPackages,
  linksBack,
  rejectedPackages,
  storedRejection,
  verifyCandidate,
  type VerifierContext,
} from './verifier.js';

/**
 * Each research stage's body, called from one step of `brand-vault-research`. Steps pass hashes, URLs and
 * candidate lists; the bytes stay in storage and are read here, inside the
 * step that needs them. No transaction here holds a network call.
 */

/** One document a round asked for, and what reading it came to. */
export type RoundDocument =
  | {
      readonly source: 'public';
      readonly url: string;
      readonly finalUrl: string;
      readonly kind: string;
      readonly status: CaptureResult['status'];
      readonly sha256: string | null;
      readonly captureId: string | null;
    }
  | {
      readonly source: 'private';
      readonly url: string;
      readonly finalUrl: string;
      readonly kind: string;
      readonly status: 'read' | 'not_found';
      readonly sha256: string | null;
      readonly fetchedAt: string;
    };

/** A CLI release research asks to be probed. */
export interface ProbeRelease {
  /** Absent on candidates and on previously persisted Inngest steps. */
  readonly probeId?: string;
  readonly cli: string;
  readonly version: string;
  readonly installCommand: string;
}

export interface RunStart {
  /** Null for a person's edit: it publishes without a run row. */
  readonly runId: string | null;
  readonly company: CompanyContext;
  readonly websiteUrl: string;
  /** The seed round's URLs; empty when the run reads none. */
  readonly seed: readonly CaptureRequestUrl[];
  /** A change run's change files' hashes from the newest request that read each. */
  readonly previousHashes: Readonly<Record<string, string>>;
  /** A weekly or Admin run's extra round-1 URLs: what the newest full run read, each as the kind it was asked for. */
  readonly newestFullRunReadUrls: readonly CaptureRequestUrl[];
  /**
   * A change run's pages another feature follows, captured with the change
   * files and never counted as a change: the addresses Open recommendations'
   * edits change, whose day of change measures a fix after it ships. Empty on other runs.
   */
  readonly followedPages: readonly CaptureRequestUrl[];
}

/** The kind a followed page is asked as: never a change file. */
export const FOLLOWED_PAGE_KIND = 'followed_page';

/** A competitor's maker page, captured when it has no site of its own. */
export const COMPETITOR_PAGE_KIND = 'competitor_page';

/** The search provider's own copy of a wording page, read beside ours. */
export const WORDING_COPY_KIND = 'wording_copy';

/** A page a wording search returned, captured for the outside checker. */
export const WORDING_PAGE_KIND = 'wording_page';

/**
 * Begin's answer: another of the workspace's runs is in progress, so this one
 * waits, or this run started.
 */
export type BeginOutcome =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'started'; readonly start: RunStart };

export type TriggerInput =
  // `attempts` is the scoped run after discovery's attempts, started by the
  // discovery function, never through this input.
  | {
      readonly trigger: Exclude<
        BrandResearchTrigger,
        'known_good_failed' | 'attempts'
      >;
    }
  | { readonly trigger: 'known_good_failed'; readonly capabilityKey: string }
  | { readonly trigger: 'person' };

export type CaptureRoundRequest =
  | {
      readonly kind: 'requested';
      readonly requestId: string;
      readonly reused: RoundDocument[];
    }
  | { readonly kind: 'reused_all'; readonly reused: RoundDocument[] };

export type CaptureRoundState =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'ended'; readonly documents: RoundDocument[] }
  /**
   * The round ended for our reason: the worker's collector could not start,
   * broke or was stopped, or the worker went silent past its budget. Its
   * pages were never tried, so they say nothing about the company.
   */
  | { readonly kind: 'failed'; readonly cause: string };

export interface ReadStage {
  readonly candidates: Candidate[];
  readonly packages: PackageRecord[];
  readonly urls: CaptureRequestUrl[];
  /** Package and binary names the company's own documents name, lowercased. */
  readonly namedInOwnDocs: string[];
  readonly extractions: ExtractionJob[];
  /** `codeChecked` keys: each code reader that ran, on each document. */
  readonly checked: string[];
}

export interface ExtractionJob {
  readonly point: ExtractionPoint;
  readonly sha256: string;
  readonly document: RoundDocument;
}

export type PublishOutcome =
  | { readonly kind: 'published'; readonly versionId: string }
  | { readonly kind: 'unchanged' };

/**
 * A person's edit publishes, or waits while one of the workspace's runs is
 * in progress.
 */
export type PersonPublishOutcome =
  PublishOutcome | { readonly kind: 'waiting' };

/**
 * What DNS said of the company's `status.`, `app.` and `api.` hosts: the
 * root page of each that resolves, or `wildcard` when a name made up on the
 * spot (`probe`) resolved too, so no answer under the domain means anything.
 */
export type DnsHostUrls =
  | { readonly kind: 'resolved'; readonly urls: CaptureRequestUrl[] }
  | { readonly kind: 'wildcard'; readonly probe: string };

/**
 * A first fill whose website couldn't be read: nothing to publish, so the run
 * fails visibly and the page's re-run tries again. Asking again in
 * the same run reads the same answer.
 */
export class BrandVaultSiteUnreadableError extends NonRetriableError {
  override readonly name = 'BrandVaultSiteUnreadableError';
}

/** The customer's sentence for a first fill whose website couldn't be read. */
export const SITE_UNREADABLE_CAUSE =
  'Your website could not be read, so research found nothing to add. Check that the website in Settings opens, then run research again.';

/** The customer's sentence for any other failed run. */
export const RESEARCH_FAILED_CAUSE =
  'Research stopped because of a problem on our side. Run research again in a moment.';

/**
 * The customer's sentence for a run the gone-runs sweep failed: Inngest says
 * the function that owned it ended, or holds no such run, and nothing ended
 * the row.
 */
export const RESEARCH_STOPPED_CAUSE =
  'Research stopped before it finished because of a problem on our side. Run research again in a moment.';

/**
 * A write for a research run whose row has ended: its function went on after
 * the run was failed (by the gone-runs sweep, or a cancel). Refused inside
 * the write's transaction, with the row locked, so a failed run is never
 * written to, extended or published from.
 */
export class BrandVaultRunEndedError extends NonRetriableError {
  override readonly name = 'BrandVaultRunEndedError';
}

/** The list questions whose key names a product or a job, by the kind named. */
const QUESTION_NAMES: readonly (readonly [string, 'product' | 'capability'])[] =
  [
    ['job lister ', 'product'],
    ['steps ', 'capability'],
  ];

/**
 * A list question's key with its product or job named by the stored entity
 * it was resolved to: `job lister <product key>`, `steps <job key>`; the
 * profile and the site reader name nothing.
 */
export function resolvedQuestion(
  question: string,
  sameAs: ReadonlyMap<string, EntityRef>,
): string {
  const named = QUESTION_NAMES.find(([stage]) => question.startsWith(stage));
  if (named === undefined) return question;
  const [stage, kind] = named;
  const key = question.slice(stage.length);
  return `${stage}${resolvedEntity({ kind, key }, sameAs).key}`;
}

/**
 * A capture round that ended for our reason (the worker's collector could
 * not start, broke or was stopped, or the worker went silent): the run ends
 * failed, with the "problem on our side" sentence, and publishes nothing.
 * Asking again in the same run reads the same ended request.
 */
export class BrandVaultCaptureFailedError extends NonRetriableError {
  override readonly name = 'BrandVaultCaptureFailedError';
}

/** The workspace is gone, or never had a website to start from. */
export class BrandVaultWorkspaceMissingError extends NonRetriableError {
  override readonly name = 'BrandVaultWorkspaceMissingError';
}

/**
 * Holds the workspace and its organization against deletion for a research
 * write, and ends the run when either is gone: a workspace deleted mid-run,
 * or its organization disabled, gets no facts and no version.
 */
async function requireLiveWorkspace(
  tx: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
  doing: string,
): Promise<void> {
  if (!(await shareLiveWorkspaceRow(tx, scope)))
    throw new BrandVaultWorkspaceMissingError(
      `${doing} failed: the workspace is deleted or its organization is disabled`,
    );
}

/**
 * Refuses a write for a research run whose row has ended, with the row
 * locked until the write's transaction ends. Only an ended row is refused:
 * the row is this run's own, inserted by its begin.
 */
async function requireUnendedRun(
  tx: DatabaseExecutor,
  scope: Scope & { readonly runId: string },
  doing: string,
): Promise<void> {
  if ((await lockResearchRun(tx, scope)) === 'ended')
    throw new BrandVaultRunEndedError(
      `${doing} failed: the research run has already ended`,
    );
}

/** How long one wait for a capture report lasts: the request's budget and buffer. */
export const CAPTURE_WAIT_SECONDS =
  CAPTURE_BUDGET_SECONDS + CAPTURE_SILENCE_BUFFER_SECONDS;

/** The files a connection run tries in each repository; there is no listing. */
const REPOSITORY_FILES = [
  'package.json',
  'action.yml',
  'action.yaml',
  'openapi.json',
] as const;

interface PageQuestion {
  readonly point: ExtractionPoint;
  readonly url: string;
}

/**
 * `modelChecked` keys for extraction questions that were answered. Two
 * questions can state the same fact (`plan-terms` and `plan-limit` both state
 * `plan:name`), so a page's key is checked only when every question asked of
 * that page that states it was answered: a dropped one leaves it unchecked.
 */
export function extractionChecked(
  asked: readonly PageQuestion[],
  answered: readonly PageQuestion[],
): string[] {
  const answeredOn = new Map<string, Set<ExtractionPoint>>();
  for (const { point, url } of answered)
    answeredOn.set(url, (answeredOn.get(url) ?? new Set()).add(point));
  const unchecked = new Set(
    asked.flatMap(({ point, url }) =>
      answeredOn.get(url)?.has(point) === true
        ? []
        : POINT_STATES[point].map((held) => modelChecked(url, held)),
    ),
  );
  const checked = new Set(
    answered.flatMap(({ point, url }) =>
      POINT_STATES[point].map((held) => modelChecked(url, held)),
    ),
  );
  return [...checked].filter((key) => !unchecked.has(key));
}

/**
 * A full run's `readsPage` keys for the help question: each `--help` output
 * it was asked of, answered or not.
 */
export function extractionReads(jobs: readonly ExtractionJob[]): string[] {
  return jobs.flatMap(({ point, document }) =>
    POINT_STATES[point].map((held) => readsPage(document.url, held)),
  );
}

/**
 * Whether reading a public document failed, for the package checks and the
 * CLI commands guard: blocked, behind a login, in need of JavaScript or out
 * of time. `not_found` (a 404 or 410, or a host name that doesn't resolve)
 * is the answer that the document doesn't exist: every full run asks a
 * company's origin for five `/.well-known/` paths and most answer 404 to
 * some, so counting it as failed switched those checks off on nearly every
 * run (prod review of PR #578, 2026-11-10).
 */
export function readFailed(document: RoundDocument): boolean {
  return (
    document.source === 'public' &&
    document.status !== 'read' &&
    document.status !== 'not_found'
  );
}

/**
 * A full run's `readsDocument` keys, one per public document it asked for,
 * and `unread` for each whose status is not `read`, a 404 included: a fact
 * cited to a page that answered 404 is not retired by it.
 */
export function documentReads(documents: readonly RoundDocument[]): string[] {
  return documents.flatMap((document) =>
    document.source !== 'public'
      ? []
      : [
          readsDocument(document.url),
          ...(document.status === 'read' ? [] : [unread(document.url)]),
        ],
  );
}

const SYSTEM_ATTRIBUTION = {
  caller: { type: 'system', ref: 'brand-vault-research' },
  authorityUserId: null,
  authenticationMode: 'system',
} as const;

/**
 * A fetched document as research takes it in: its address and the address
 * it ended on without the edge markers planted for research's own visit
 * (edge-markers.ts).
 */
function unmarked(document: RoundDocument): RoundDocument {
  return {
    ...document,
    url: withoutMarker(document.url),
    finalUrl: withoutMarker(document.finalUrl),
  };
}

function readDocumentOf(document: RoundDocument, text: string): ReadDocument {
  return {
    url: document.url,
    finalUrl: document.finalUrl,
    kind: document.kind,
    text,
    source: document.source,
  };
}

export interface VerifiedCompetitors {
  readonly domains: string[];
  /**
   * The names each verified competitor's own homepage uses: the one that
   * wins its name (names.ts).
   */
  readonly homepageNames: { domain: string; names: string[] }[];
  /** Each redirected homepage's website surface: its link and its host. */
  readonly redirectHosts: Candidate[];
  /**
   * Each alternative given with its maker's page whose key verification
   * changed: back to its maker's domain (its homepage names it), or to the
   * page its maker page ended on.
   */
  readonly rekeyed: [string, string][];
}

export interface ResearchService {
  /** Whether the workspace is undeleted and its organization is active. */
  isLive(scope: Scope): Promise<boolean>;
  /**
   * Starts the run under `runId`, the id its function derived, or answers
   * `waiting` while another of the workspace's runs is in progress.
   */
  begin(
    scope: Scope,
    input: TriggerInput,
    runId: string,
    /** The research function's Inngest run, stored on the row it inserts. */
    inngestRunId: string,
  ): Promise<BeginOutcome>;
  /**
   * Discovery's scoped run: a run row with trigger
   * `attempts`, or `waiting` while another research run of the workspace is
   * in progress, as `begin` answers. It reads no source: its decide weighs
   * attempts only.
   */
  beginAttempts(
    scope: Scope,
    runId: string,
    /** The discovery function's Inngest run, stored on the row it inserts. */
    inngestRunId: string,
  ): Promise<
    | { readonly kind: 'waiting' }
    | { readonly kind: 'started'; readonly company: CompanyContext }
  >;
  /**
   * A capture round: what was read within the reuse window is reused, the
   * rest requested. A change run reuses nothing: it exists to read its
   * change files as they are now, and the previous day's check read them
   * just under a day ago.
   */
  requestCaptures(
    scope: Scope & { readonly runId: string },
    urls: readonly CaptureRequestUrl[],
    trigger: TriggerInput['trigger'],
  ): Promise<CaptureRoundRequest>;
  readCaptureRound(
    scope: Scope & { readonly requestId: string },
    asked: readonly CaptureRequestUrl[],
  ): Promise<CaptureRoundState>;
  /**
   * A probe for each CLI release the candidates name with an install command, when its package links back to the company
   * (the verifier's `linksBack`): an npm search also lists other people's
   * CLIs. Found when any workspace's research already asked for that
   * release, inserted otherwise. An empty list means no verified release.
   * Only a verified release without an image or runner is unavailable.
   */
  requestProbes(
    scope: Scope,
    input: {
      readonly candidates: readonly Candidate[];
      readonly documents: readonly RoundDocument[];
      readonly company: CompanyContext;
      /** The registry reads of every round so far. */
      readonly packages: readonly PackageRecord[];
    },
  ): Promise<ProbeRelease[] | 'unavailable'>;
  /**
   * The asked releases' probes as they stand: the ones still waiting or
   * running, and each ended probe's help outputs as `cli_help` documents;
   * and any probe of any release it just ended as unclaimed, which the caller
   * logs and reports.
   */
  readProbes(releases: readonly ProbeRelease[]): Promise<{
    readonly unclaimed: readonly UnclaimedProbe[];
    readonly unended: readonly string[];
    readonly documents: readonly RoundDocument[];
  }>;
  /**
   * The round's documents with each of the company's own pages that came
   * back `blocked` read through the blocked-page reader instead (decision F,
   * 2026-11-08), stored as a public capture like any other; a page the
   * reader can't read either stays blocked. Unchanged where no reader is
   * configured.
   */
  readBlocked(input: {
    readonly company: CompanyContext;
    readonly documents: readonly RoundDocument[];
    /**
     * Pages that were read but must be read again rendered: a homepage
     * built in the browser, whose HTML names no link of the company's
     * (parcel.example.org's has one), read through the same reader.
     */
    readonly rendered?: readonly string[];
  }): Promise<RoundDocument[]>;
  discover(
    scope: Scope,
    input: {
      readonly company: CompanyContext;
      readonly documents: readonly RoundDocument[];
      readonly alreadyAsked: readonly string[];
      readonly extra: readonly CaptureRequestUrl[];
      /** Told of each document a reader accepted but could not parse. */
      readonly unparsable: (error: ReaderParseError) => void;
    },
  ): Promise<CaptureRequestUrl[]>;
  /**
   * The fallback host source: when the URLs found so far name
   * no host for a status page, a web app or an API, each of `status.`,
   * `app.` and `api.` under the company's domain that DNS resolves, as a
   * next-round URL. Asks nothing when they all have a host. `wildcard` when
   * the domain answers for any name, so a hit proves nothing. Throws
   * `AddressLookupUnavailableError` when DNS could not answer.
   */
  dnsHostUrls(input: {
    readonly company: CompanyContext;
    readonly named: readonly string[];
  }): Promise<DnsHostUrls>;
  read(
    scope: Scope,
    input: {
      readonly company: CompanyContext;
      readonly documents: readonly RoundDocument[];
      /** Told of each document a reader accepted but could not parse. */
      readonly unparsable: (error: ReaderParseError) => void;
    },
  ): Promise<ReadStage>;
  pageText(document: RoundDocument, workspaceId: string): Promise<string>;
  extractionCandidates(input: {
    readonly job: ExtractionJob;
    readonly answer: unknown;
    readonly pageText: string;
    readonly company: CompanyContext;
  }): Candidate[];
  /**
   * The search provider's own copy of each wording page at `urls`, stored as a public capture marked as read that way and
   * returned beside our own read, never in its place. None where no reader
   * is configured.
   */
  readWordingCopies(input: {
    readonly urls: readonly string[];
  }): Promise<RoundDocument[]>;
  /**
   * The read public pages at `urls`, each with its stored bytes and text,
   * for the outside checker. Called inside its step, so the text never
   * enters run state.
   */
  outsidePages(input: {
    readonly urls: readonly string[];
    readonly documents: readonly RoundDocument[];
  }): Promise<Map<string, ReadPage>>;
  /**
   * The competitor domains whose homepage, as asked for, was read and names
   * the competitor, and for each one whose homepage
   * redirected to another domain, that page as a website surface of the
   * competitor, path-scoped (rule 4): PostBox's homepage is now
   * www.twilio.com/en-us/postbox.
   */
  verifyCompetitors(input: {
    readonly candidates: readonly Candidate[];
    readonly documents: readonly RoundDocument[];
    /**
     * Each alternative's own sub-domain host and maker page, by the key its
     * candidates carry: the host's homepage is tried before its maker's,
     * the maker page after (outside research edge case 10).
     */
    readonly sites?: readonly {
      readonly key: string;
      readonly domain: string;
      readonly host: string | null;
      readonly page: string | null;
    }[];
  }): Promise<VerifiedCompetitors>;
  /**
   * The documents a list question reads, with their text as the question
   * quotes it: an HTML page as Markdown, a sitemap as its pages' titles.
   * Called inside the question's step, so the text never enters run state.
   */
  listSources(
    scope: Scope,
    picked: readonly {
      readonly document: RoundDocument;
      readonly label: string;
    }[],
  ): Promise<ListSource[]>;
  readGithub(scope: Scope): Promise<RoundDocument[]>;
  /**
   * The company's Wikidata items, read by the API through Wikidata's public
   * API and kept as a private document of the run: the items whose official
   * website is the company's site. Empty when there is none, which is
   * normal: not every company has one. Throws `WikidataError`.
   */
  readWikidata(
    scope: Scope,
    input: {
      readonly company: CompanyContext;
      /** The homepage, whose JSON-LD may name the company's own item. */
      readonly homepage: RoundDocument | undefined;
    },
  ): Promise<RoundDocument[]>;
  /**
   * Whether the workspace has a published version: a connection run waits
   * for the first one, which reads GitHub itself.
   */
  hasPublishedVersion(scope: Scope): Promise<boolean>;
  /**
   * The vault's products as the profile would list them, most important
   * first, for a run whose profile pages did not change.
   */
  storedProducts(scope: Scope): Promise<ProfileProduct[]>;
  /**
   * The stored top lines with what the site reader said of each, which run
   * feedback's alternatives question lists.
   */
  storedLines(scope: Scope): Promise<OutsideLine[]>;
  /**
   * The registrable domains of the company's own surfaces other than its
   * website's, as its live facts and this run's candidates hold them.
   */
  ownDomains(
    scope: Scope,
    input: {
      readonly company: CompanyContext;
      readonly candidates: readonly Candidate[];
    },
  ): Promise<string[]>;
  /** A stored product's jobs, with the pages its stored steps cite. */
  storedJobs(scope: Scope, productKey: string): Promise<FoundJob[]>;
  /**
   * What the vault holds of a stored line's understanding: its category,
   * audiences and situations, which its job lister works from when the site
   * reader's answer stands.
   */
  storedUnderstanding(
    scope: Scope,
    productKey: string,
  ): Promise<LineUnderstanding>;
  /** The links inside the homepage's `<nav>` elements (`navLinks`). */
  menuPages(
    scope: Scope,
    input: {
      readonly homepage: RoundDocument;
      readonly company: CompanyContext;
    },
  ): Promise<string[]>;
  /**
   * The bytes of these pages the vault's live model facts were drawn from:
   * a list stage whose pages are still those bytes is not asked again.
   */
  answeredSources(
    scope: Scope,
    urls: readonly string[],
  ): Promise<AnsweredSource[]>;
  /**
   * The pages each of these list questions read in its newest answer: a
   * question whose pages are all still those bytes is not asked again.
   */
  answeredQuestions(
    scope: Scope,
    questions: readonly string[],
  ): Promise<Map<string, AnsweredPage[]>>;
  /**
   * The docs pages the newest job lister answer that listed each of these
   * stored jobs cited for it; a job no recorded answer listed is absent.
   */
  listedJobPages(
    scope: Scope,
    jobKeys: readonly string[],
  ): Promise<Map<string, string[]>>;
  /**
   * The URLs of these pages whose bytes moved since the stored read named
   * with each, but whose text did not: the same once the edge's markers are
   * off. A page behind Agentrail's edge has new bytes on every read, since
   * every response mints new markers, so the change check and the
   * list stages' gate would otherwise see it change on every run.
   */
  unchangedPages(
    scope: Scope,
    pages: readonly {
      readonly document: RoundDocument;
      readonly storedSha256: string;
    }[],
  ): Promise<string[]>;
  /** One stored job and its product, for a failed known-good run's steps. */
  storedJob(
    scope: Scope,
    capabilityKey: string,
  ): Promise<{ job: FoundJob; product: ProfileProduct } | null>;
  /** Each product's section file, when its index lists it as one page (`sectionFile`). */
  sectionFiles(
    scope: Scope,
    input: {
      readonly index: readonly PickedDocument[];
      readonly products: readonly ProfileProduct[];
      readonly company: CompanyContext;
    },
  ): Promise<{ key: string; url: string | null }[]>;
  /** Whether the homepage's HTML names no link of the company's, so it is read rendered. */
  needsRendering(
    scope: Scope,
    input: {
      readonly company: CompanyContext;
      readonly homepage: RoundDocument;
    },
  ): Promise<boolean>;
  /**
   * Code's matches of this run's new names against the stored vault, and per
   * kind the names left for the resolve question.
   */
  resolveQuestions(
    scope: Scope,
    input: {
      readonly candidates: readonly Candidate[];
      readonly company: CompanyContext;
      /** Lines (and competitors) first, then jobs and situations inside their line. */
      readonly pass: ResolvePass;
    },
  ): Promise<{ sameAs: [string, EntityRef][]; questions: ResolveQuestion[] }>;
  decide(
    scope: Scope,
    input: {
      readonly company: CompanyContext;
      readonly candidates: readonly Candidate[];
      /** Candidate entities renamed to the stored entity each is the same as. */
      readonly sameAs: readonly (readonly [string, EntityRef])[];
      /** The run's top product, where a job of an unnamed product goes. */
      readonly topProduct: EntityRef | null;
      /** What this run asked: the decider's checked keys. */
      readonly checked: readonly string[];
      /**
       * On a full run, what today's research reads: the decider's `reads`
       * keys. Null on any other run, which retires no source and checks no
       * stored fact again.
       */
      readonly reads: readonly string[] | null;
      /**
       * On a full run, whether one of the company's own pages it asked for
       * was not read: that page may be the one that installs a stored
       * package, so no stored package's link-back is judged.
       */
      readonly ownPageUnread: boolean;
      /** The run whose answers these are. */
      readonly researchRunId: string;
      /** Each list question this run answered, with the pages it read. */
      readonly answered: readonly {
        readonly question: string;
        readonly pages: readonly AnsweredPage[];
      }[];
      /** The pages each job this run's job listers answered cited for it. */
      readonly listedJobs: readonly ListedJobPages[];
      readonly packages: readonly PackageRecord[];
      readonly namedInOwnDocs: readonly string[];
      readonly verifiedCompetitorDomains: readonly string[];
      /** The company homepage as asked for and where it ended, when read. */
      readonly homepageUrls: readonly string[];
      readonly competitorHomepageNames: VerifiedCompetitors['homepageNames'];
      /**
       * Discovery's scoped decide: the attempts it weighed, each marked with
       * this run in the same transaction. Absent for research.
       */
      readonly weighedAttemptIds?: readonly string[];
    },
  ): Promise<void>;
  /**
   * `researchRunId`: the run publishing, refused once its row has ended;
   * null for a publish no run row stands behind.
   */
  publish(scope: Scope, researchRunId: string | null): Promise<PublishOutcome>;
  /**
   * A person's edit's publish: checks that no run of the workspace is in
   * progress and publishes in the same step, so no run's begin comes
   * between the check and the version.
   */
  publishPersonEdit(scope: Scope): Promise<PersonPublishOutcome>;
  endRun(
    scope: Scope & { readonly runId: string },
    documents: readonly RoundDocument[],
  ): Promise<void>;
  /**
   * The newest version published while one of `runIds` was in progress, or
   * undefined: what a failed discovery run had already published.
   */
  versionPublishedDuring(
    scope: Scope,
    runIds: readonly string[],
  ): Promise<string | undefined>;
  /**
   * Fails exactly the run `runId` names, with its waiting capture requests;
   * one already ended stays as it is. Answers whether this call ended it.
   */
  failRun(
    scope: Scope & { readonly runId: string },
    cause: string,
  ): Promise<boolean>;
  /**
   * `failRun` for many runs across workspaces (the gone-runs sweep), in one
   * transaction of two writes. Answers the runs this call ended.
   */
  failRuns<Run extends Scope & { readonly runId: string }>(
    runs: readonly Run[],
    cause: string,
  ): Promise<Run[]>;
  /** Every workspace's unended runs with an owning Inngest run, started before `startedBefore`. */
  ownedUnendedRuns(startedBefore: Date): Promise<readonly OwnedResearchRun[]>;
  /** The refreshes' page of workspaces with a published version, across tenants. */
  workspacesWithVersion(page: {
    readonly after: string | null;
    readonly limit: number;
  }): Promise<Scope[]>;
}

/** Own pages read together when checking which CLI packages they name. */
const OWN_PAGES_READ_TOGETHER = 20;

export function createResearchService(deps: {
  readonly probeRunnerAvailable?: (() => Promise<boolean>) | undefined;
  readonly probePublisher?: ProbeReportedPublisher;
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly store: BlobStore;
  /** Absent when the GitHub App isn't configured. */
  readonly github?: GithubSourceReader;
  readonly findGithubInstallation: (
    scope: Scope,
  ) => Promise<string | undefined>;
  /** DNS, where the fallback host source looks the company's surface hosts up. */
  readonly addresses: AddressResolver;
  /**
   * Absent when context.dev's key isn't set. A page it can't read stays
   * blocked; its error is reported, since a refused key or spent credits
   * look the same from here.
   */
  readonly blockedPages?: {
    readonly reader: BlockedPageReader;
    readonly reportFailure: (error: BlockedPageError) => void;
  };
  /** Absent when Exa's key isn't set: no wording page is read as its copy. */
  readonly pageCopies?: PageCopyReader;
  readonly wikidata: WikidataEntityLookup;
  /**
   * The public addresses another feature asks the daily change check to
   * capture: Open recommendations' edited pages. Absent, it captures none.
   */
  readonly followedPages?: (scope: Scope) => Promise<readonly string[]>;
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): ResearchService {
  const { database, store } = deps;
  const audits = deps.audits ?? auditWriter;
  const now = deps.now ?? (() => new Date());

  async function text(
    document: RoundDocument,
    workspaceId: string,
  ): Promise<string> {
    if (document.sha256 === null) return '';
    // Every reader, question and quote reads the page without the markers
    // the edge planted in its links for research's visit.
    return textWithoutMarkers(
      await readBlobText(
        store,
        document.source === 'public'
          ? captureKey(document.sha256)
          : privateCaptureKey(workspaceId, document.sha256),
      ),
    );
  }

  function sourceFor(
    document: RoundDocument,
    origin: 'file' | 'registry' | 'page' | 'model',
    excerpt: Excerpt | null,
  ): CandidateSource | null {
    if (document.status !== 'read' || document.sha256 === null) return null;
    if (document.source === 'public')
      return document.captureId === null
        ? null
        : {
            kind: 'capture',
            captureId: document.captureId,
            url: document.url,
            origin,
            excerpt,
          };
    return {
      kind: 'private',
      url: document.url,
      sha256: document.sha256,
      fetchedAt: document.fetchedAt,
      origin: origin === 'file' || origin === 'model' ? origin : 'file',
      excerpt,
    };
  }

  /** The `brand_captures` row of each read result: the report wrote it by URL and hash. */
  async function withCaptureIds(
    results: readonly CaptureResult[],
    asked: readonly CaptureRequestUrl[],
  ): Promise<RoundDocument[]> {
    const ids = await findCaptureIds(
      database,
      results.flatMap((result) =>
        result.status === 'read'
          ? [{ url: result.url, sha256: result.sha256 }]
          : [],
      ),
    );
    const kinds = new Map(asked.map((entry) => [entry.url, entry.kind]));
    return results.map((result) => {
      const sha256 = result.status === 'read' ? result.sha256 : null;
      return unmarked({
        source: 'public',
        url: result.url,
        finalUrl: result.finalUrl,
        kind: kinds.get(result.url) ?? 'page',
        status: result.status,
        sha256,
        captureId:
          sha256 === null ? null : (ids.get(`${result.url} ${sha256}`) ?? null),
      });
    });
  }

  /** A run's seed round, and what a change or full run compares it with. */
  async function seedOf(
    scope: Scope,
    input: Exclude<TriggerInput, { readonly trigger: 'person' }>,
    site: {
      readonly websiteUrl: string;
      readonly fullReadUrls: CaptureRequestUrl[];
    },
  ): Promise<
    Pick<RunStart, 'seed'> &
      Partial<
        Pick<
          RunStart,
          'previousHashes' | 'newestFullRunReadUrls' | 'followedPages'
        >
      >
  > {
    switch (input.trigger) {
      case 'first_fill':
        return { seed: siteSeedUrls({ websiteUrl: site.websiteUrl }) };
      case 'weekly':
      case 'admin':
        // What the newest full run read is read again; a list stage whose
        // newest answer read the same pages, at the same bytes or the same
        // text without edge markers, is not asked again (`answeredQuestions`,
        // ).
        return {
          seed: siteSeedUrls({ websiteUrl: site.websiteUrl }),
          newestFullRunReadUrls: site.fullReadUrls,
        };
      case 'change': {
        const facts = await listCurrentFacts(database, scope);
        // A fact stored before research took markers off may still cite a
        // marked address; the run asks for the page itself.
        const seed = unmarkedUrls(
          changeSeedUrls({
            newestFullRunReadUrls: site.fullReadUrls.map(({ url }) => url),
            facts,
          }),
        );
        const hashes = await findNewestReadHashes(database, {
          ...scope,
          urls: seed.map(({ url }) => url),
        });
        const changeFiles = new Set(seed.map(({ url }) => url));
        const followed = (await deps.followedPages?.(scope)) ?? [];
        return {
          seed,
          previousHashes: Object.fromEntries(hashes),
          followedPages: [...new Set(followed.map(withoutMarker))]
            .filter((url) => !changeFiles.has(url))
            .map((url) => ({ url, kind: FOLLOWED_PAGE_KIND })),
        };
      }
      case 'known_good_failed': {
        const facts = await listCurrentFacts(database, scope);
        return {
          seed: unmarkedUrls(
            capabilitySourceUrls({
              capabilityKey: input.capabilityKey,
              facts,
            }),
          ),
        };
      }
      case 'run_feedback':
      case 'connection':
        return { seed: [] };
    }
  }

  /** Writes a version when the snapshot changed. */
  async function publish(
    scope: Scope,
    researchRunId: string | null,
  ): Promise<PublishOutcome> {
    const [entities, facts, previousId] = await Promise.all([
      listEntities(database, scope),
      listCurrentFacts(database, scope),
      findCurrentVersionId(database, scope),
    ]);
    const versionId = await takeVersionId(database);
    const snapshot = buildSnapshot({
      workspaceId: scope.workspaceId,
      versionId,
      entities: entities.map(({ id, kind, key }) => ({ id, kind, key })),
      facts,
    });
    if (previousId !== undefined) {
      const previous = readBrandVaultSnapshot(
        JSON.parse(
          await readBlobText(store, versionKey(scope.workspaceId, previousId)),
        ),
      );
      // Unchanged means nothing.
      if (sameSnapshot(previous, snapshot)) return { kind: 'unchanged' };
    }
    // The file first, so no reader sees a version whose file is missing.
    await writeBlobOnce(store, {
      key: versionKey(scope.workspaceId, versionId),
      body: Buffer.from(JSON.stringify(snapshot), 'utf8'),
      mediaType: 'application/json',
    });
    const at = now();
    await database.transaction().execute(async (tx) => {
      await requireLiveWorkspace(tx, scope, 'Publishing the brand vault');
      if (researchRunId !== null)
        await requireUnendedRun(
          tx,
          { ...scope, runId: researchRunId },
          'Publishing the brand vault',
        );
      await insertVersion(tx, { ...scope, versionId, now: at });
      // One topic per product the version holds, when the workspace has no
      // live topic of that name: a fresh workspace never ends with no
      // scenarios, and a person's topics are never touched. It takes the
      // workspace's topic-name lock, so two publishes, or a publish and
      // generation, can't write the same name twice.
      await ensureProductTopics(
        tx,
        scope,
        snapshot.products.flatMap(({ facts }) =>
          (facts.name ?? [])
            .slice(0, 1)
            .map(({ value }) => ({ name: value.text })),
        ),
        { attribution: SYSTEM_ATTRIBUTION, audits, now: at },
      );
      // A first version ends onboarding's researching step; on any other
      // step it does nothing.
      await endResearching(tx, scope, { audits, now: at });
    });
    return { kind: 'published', versionId };
  }

  return {
    isLive(scope) {
      return isWorkspaceClaimable(database, scope);
    },

    async begin(scope, input, runId, inngestRunId) {
      const site = await findWorkspaceSite(database, scope);
      if (site?.website_url == null || site.normalized_domain === null)
        throw new BrandVaultWorkspaceMissingError(
          'Researching the brand failed: the workspace is deleted, its organization is disabled, or it has no website',
        );
      const domain =
        registrableDomain(site.website_url, { privateSuffixes: true }) ??
        site.normalized_domain;
      const company: CompanyContext = { name: site.name, domain };
      const at = now();
      const base = {
        company,
        websiteUrl: site.website_url,
        previousHashes: {},
        newestFullRunReadUrls: [] as CaptureRequestUrl[],
        followedPages: [] as CaptureRequestUrl[],
      };
      // A person's edit has no row; it checks for a run in progress in its
      // publish step instead (`publishPersonEdit`).
      if (input.trigger === 'person')
        return { kind: 'started', start: { ...base, runId: null, seed: [] } };
      // Check and insert run in one step, and the function's concurrency
      // runs one step per workspace at a time, so no other run starts
      // between them.
      if (await hasOtherResearchRunInProgress(database, { ...scope, runId }))
        return { kind: 'waiting' };

      // Read before this run's own row exists, so "the newest full run" is
      // the one before it.
      const newestFull = await findNewestFullRun(database, scope);
      // A run before research took markers off may have asked for marked
      // addresses; this one asks for the pages themselves. Last run's
      // wording pages are not read again: wordings are searched afresh each
      // run, and only the outside checker reads a forum page.
      const fullReadUrls = newestFull
        ? unmarkedUrls(
            await findRunReadUrls(database, { ...scope, runId: newestFull.id }),
          ).filter(({ kind }) => kind !== WORDING_PAGE_KIND)
        : [];
      // The row last, so a step that fails before it has written nothing.
      // A retry after the insert committed inserts nothing: the id is this
      // run's own, and the insert does nothing on a conflict.
      const start: RunStart = {
        ...base,
        runId,
        ...(await seedOf(scope, input, {
          websiteUrl: site.website_url,
          fullReadUrls,
        })),
      };
      await insertResearchRun(database, {
        ...scope,
        runId,
        trigger: input.trigger,
        inngestRunId,
        now: at,
      });
      return { kind: 'started', start };
    },

    versionPublishedDuring(scope, runIds) {
      return findVersionPublishedDuring(database, {
        ...scope,
        runIds,
        now: now(),
      });
    },

    async beginAttempts(scope, runId, inngestRunId) {
      const site = await findWorkspaceSite(database, scope);
      if (site?.website_url == null || site.normalized_domain === null)
        throw new BrandVaultWorkspaceMissingError(
          'Weighing the attempts failed: the workspace is deleted, its organization is disabled, or it has no website',
        );
      const company: CompanyContext = {
        name: site.name,
        domain:
          registrableDomain(site.website_url, { privateSuffixes: true }) ??
          site.normalized_domain,
      };
      // Check and insert in one step, under the function's one step per
      // workspace, as `begin` does.
      if (await hasOtherResearchRunInProgress(database, { ...scope, runId }))
        return { kind: 'waiting' };
      await insertResearchRun(database, {
        ...scope,
        runId,
        trigger: 'attempts',
        inngestRunId,
        now: now(),
      });
      return { kind: 'started', company };
    },

    async requestCaptures(scope, urls, trigger) {
      const at = now();
      const captures = new Map(
        (trigger === 'change'
          ? []
          : await findReusableCaptures(database, {
              urls: urls.map(({ url }) => url),
              now: at,
            })
        ).map((capture) => [capture.url, capture]),
      );
      const reused: RoundDocument[] = [];
      const reusedUrls: CaptureRequestUrl[] = [];
      const remaining: CaptureRequestUrl[] = [];
      for (const entry of urls) {
        const capture = captures.get(entry.url);
        if (capture === undefined) {
          remaining.push(entry);
          continue;
        }
        reusedUrls.push(entry);
        reused.push(
          unmarked({
            source: 'public',
            url: entry.url,
            finalUrl: capture.final_url,
            kind: entry.kind,
            status: 'read',
            sha256: capture.sha256,
            captureId: capture.id,
          }),
        );
      }
      // What it reuses is recorded on the run, as what it requests is in its
      // request: the next weekly or Admin run asks again for both
      // (`findRunReadUrls`).
      const request = await database.transaction().execute(async (tx) => {
        await requireUnendedRun(tx, scope, 'Requesting captures');
        if (reusedUrls.length > 0)
          await addRunReusedUrls(tx, { ...scope, urls: reusedUrls });
        if (remaining.length === 0) return undefined;
        return insertCaptureRequest(tx, {
          ...scope,
          researchRunId: scope.runId,
          urls: remaining,
          now: at,
        });
      });
      if (request === undefined) return { kind: 'reused_all', reused };
      return { kind: 'requested', requestId: request.id, reused };
    },

    async readBlocked({ company, documents, rendered = [] }) {
      const blockedPages = deps.blockedPages;
      if (blockedPages === undefined) return [...documents];
      const read: RoundDocument[] = [];
      for (const document of documents) {
        if (
          document.source !== 'public' ||
          !(
            document.status === 'blocked' ||
            (document.status === 'read' && rendered.includes(document.url))
          ) ||
          // The company's own pages, and any page a research provider
          // cited: an independent reader.
          (registrableDomain(document.url, { privateSuffixes: true }) !==
            company.domain &&
            document.kind !== 'cited')
        ) {
          read.push(document);
          continue;
        }
        let page: { readonly finalUrl: string; readonly markdown: string };
        try {
          // One page at a time: each is one credit, and a busy service
          // fails the step, which Inngest retries.
          // eslint-disable-next-line no-await-in-loop
          page = await blockedPages.reader.read(document.url);
        } catch (error: unknown) {
          // A page the service can't read either stays blocked, as the
          // collector left it; a busy or broken service is retried.
          if (error instanceof BlockedPageError && !error.retriable) {
            blockedPages.reportFailure(error);
            read.push(document);
            continue;
          }
          throw error;
        }
        const finalUrl = withoutMarker(page.finalUrl);
        const body = Buffer.from(page.markdown, 'utf8');
        const sha256 = createHash('sha256').update(body).digest('hex');
        // eslint-disable-next-line no-await-in-loop
        await writeBlobOnce(store, {
          key: captureKey(sha256),
          body,
          mediaType: 'text/markdown',
        });
        // eslint-disable-next-line no-await-in-loop
        const [row] = await insertCaptures(database, [
          {
            url: document.url,
            finalUrl,
            sha256,
            fetchedAt: now(),
            readBy: 'context_dev',
          },
        ]);
        if (row === undefined)
          throw new InvariantViolationError(
            'Storing a blocked page failed: the capture insert returned no row',
          );
        read.push({
          ...document,
          finalUrl,
          status: 'read',
          sha256,
          captureId: row.id,
        });
      }
      return read;
    },

    async readCaptureRound(scope, asked) {
      let row = await findCaptureRequest(database, scope);
      if (row?.state === 'running') {
        // Ends it only when silent past its claim time, budget and buffer.
        await endSilentCaptureRequest(database, { ...scope, now: now() });
        row = await findCaptureRequest(database, scope);
      }
      if (row === undefined)
        throw new BrandVaultWorkspaceMissingError(
          'Reading a capture request failed: it is not in the workspace',
        );
      // The claim never hands out a request of a deleted workspace or a
      // disabled organization, so one still waiting would hold the run for
      // ever: the run can't go on, and its failure ends the request.
      if (
        row.state === 'waiting' &&
        !(await isWorkspaceClaimable(database, scope))
      )
        throw new BrandVaultWorkspaceMissingError(
          'Reading a capture request failed: the workspace is deleted or its organization is disabled',
        );
      if (row.state !== 'ended') return { kind: 'waiting' };
      // Ended for silence, by the run's failure, or by the worker for our
      // reason: nothing it did or didn't read is about the company's pages.
      if (row.failure_cause !== null)
        return { kind: 'failed', cause: row.failure_cause };
      if (row.results === null)
        throw new InvariantViolationError(
          'Reading a capture request failed: it ended with neither results nor a cause',
        );
      return {
        kind: 'ended',
        documents: await withCaptureIds(
          captureResultsSchema.parse(row.results),
          asked,
        ),
      };
    },

    async requestProbes(scope, input) {
      const all = probeReleases(input.candidates);
      if (all.length === 0) return [];
      // A release is installed only when its package links back to the
      // company, by the verifier's own rule: an npm search for "Buildrunner"
      // lists strangers' `buildrunner` and `buildrunner-cli`, and a name
      // appearing on the company's pages proves nothing.
      const current = await listCurrentFacts(database, scope);
      const context = {
        company: input.company,
        githubOrgs: githubOrgs(current, input.candidates),
        packages: new Map(input.packages.map((record) => [record.key, record])),
      };
      const packageOf = (release: ProbeRelease) =>
        /^npm i -g (.+)@[^@]+$/u.exec(release.installCommand)?.[1];
      const subject = (pkg: string) => ({
        packageKey: `npm:${pkg}`,
        name: ownDocsName('npm', pkg),
      });
      // The repository or registry name settles most packages; only the
      // rest need the company's own pages read, a batch at a time, until
      // every one of them is installed or linked there.
      const unsettled = new Set(
        all.flatMap((release) => {
          const pkg = packageOf(release);
          return pkg !== undefined &&
            !linksBack(subject(pkg), { ...context, namedInOwnDocs: new Set() })
            ? [pkg]
            : [];
        }),
      );
      const named = new Set<string>();
      const own = input.documents.filter(
        (document) =>
          document.status === 'read' &&
          registrableDomain(document.finalUrl, { privateSuffixes: true }) ===
            input.company.domain,
      );
      for (
        let start = 0;
        start < own.length && named.size < unsettled.size;
        start += OWN_PAGES_READ_TOGETHER
      ) {
        // eslint-disable-next-line no-await-in-loop
        const bodies = await Promise.all(
          own
            .slice(start, start + OWN_PAGES_READ_TOGETHER)
            .map((document) => text(document, scope.workspaceId)),
        );
        for (const name of installedOrLinkedPackages(
          bodies,
          [...unsettled].map((name) => ({ registry: 'npm', name })),
        ))
          named.add(name);
      }
      const releases = all.filter((release) => {
        const pkg = packageOf(release);
        return (
          pkg !== undefined &&
          linksBack(subject(pkg), { ...context, namedInOwnDocs: named })
        );
      });
      if (releases.length === 0) return [];
      if (!(await findAgentImage(database, DO_NOTHING_AGENT.agent)))
        return 'unavailable';
      if (deps.probeRunnerAvailable && !(await deps.probeRunnerAvailable()))
        return 'unavailable';
      const probes = await insertOrFindProbes(database, releases);
      if (probes.some((probe) => probe.state === 'waiting'))
        await deps.wakeRunner?.();
      // A concurrent retry may replace an expired row before our next read.
      // This run must finish on its own expiry, not wait on the replacement.
      return probes.map((probe) => ({
        probeId: probe.id,
        cli: probe.cli,
        version: probe.version,
        installCommand: probe.install_command,
      }));
    },

    async readProbes(releases) {
      // A timeout can precede the next lease sweep. Wake other runs waiting
      // on any probe this read closes, including in other workspaces.
      const unclaimed = await endUnclaimedProbes(database, { now: now() });
      const publisher = deps.probePublisher;
      if (publisher)
        await Promise.all(
          unclaimed.map(({ id }) => publishProbeEnd(publisher, id)),
        );
      const probes =
        releases.length === 0
          ? []
          : await findProbesOfReleases(database, releases);
      const captures = await findProbeCaptures(
        database,
        probes.flatMap((probe) => probe.capture_ids ?? []),
      );
      return {
        unclaimed,
        unended: probes
          .filter((probe) => probe.state !== 'ended')
          .map((probe) => probe.id),
        documents: captures.map((capture) => ({
          source: 'public' as const,
          url: capture.url,
          finalUrl: capture.final_url,
          kind: 'cli_help',
          status: 'read' as const,
          sha256: capture.sha256,
          captureId: capture.id,
        })),
      };
    },

    async discover(scope, input) {
      const read = input.documents.filter(
        (document) => document.status === 'read',
      );
      const texts = await Promise.all(
        read.map((document) => text(document, scope.workspaceId)),
      );
      const documents = read.map((document, index) =>
        readDocumentOf(document, texts[index] ?? ''),
      );
      const readerOutputs: ReaderOutput[] = documents.flatMap((document) =>
        readDocument(document, input.company, input.unparsable).map(
          ({ output }) => output,
        ),
      );
      return nextRoundUrls({
        documents,
        readerOutputs,
        domain: input.company.domain,
        alreadyAsked: new Set(input.alreadyAsked),
        // No registry search by the company's name or domain (decided
        // 2026-11-07): Buildrunner's fetched 77 strangers' packages. Packages
        // come from the company's own pages, its llms.txt and its GitHub org.
        extra: [...input.extra],
      });
    },

    async dnsHostUrls(input) {
      const { domain } = input.company;
      const missing = surfacesWithoutHost(input.named, domain);
      if (missing.length === 0) return { kind: 'resolved', urls: [] };
      // A domain with a wildcard record (`*.acme.com`) resolves every name
      // under it, so `app.example.com` resolving would say nothing about
      // whether the company runs a web app there. A name no one would ever
      // create (a fresh UUID) is asked first: if even that resolves, no hit
      // on this domain can be told from the wildcard, and none is added.
      // Comparing addresses instead would miss a wildcard behind a CDN that
      // answers each name from a different address.
      const probe = `${randomUUID()}.${domain}`;
      if ((await deps.addresses.addressesOf(probe)).length > 0)
        return { kind: 'wildcard', probe };
      // A name that resolves only says a server is there: its root page is
      // captured like a link the site named, and the capture decides
      // whether a page is.
      const found = await Promise.all(
        missing.map(async (label) => {
          const host = `${label}.${domain}`;
          const addresses = await deps.addresses.addressesOf(host);
          return addresses.length > 0 ? [host] : [];
        }),
      );
      return {
        kind: 'resolved',
        urls: found
          .flat()
          .sort()
          .map((host) => ({ url: `https://${host}/`, kind: 'page' })),
      };
    },

    async read(scope, input) {
      const read = input.documents.filter(
        (document) => document.status === 'read',
      );
      const texts = await Promise.all(
        read.map((document) => text(document, scope.workspaceId)),
      );
      const candidates: Candidate[] = [];
      const packages: PackageRecord[] = [];
      const urls: CaptureRequestUrl[] = [];
      const extractions: ExtractionJob[] = [];
      const checked: string[] = [];
      const ownTexts: string[] = [];
      read.forEach((document, index) => {
        const body = texts[index] ?? '';
        const readable = readDocumentOf(document, body);
        if (
          registrableDomain(document.finalUrl, { privateSuffixes: true }) ===
          input.company.domain
        )
          ownTexts.push(body);
        for (const { reader, output } of readDocument(
          readable,
          input.company,
          input.unparsable,
        )) {
          const source = sourceFor(document, reader.origin, null);
          if (source !== null) {
            const url = sourceUrl(source);
            // The reader ran on this document: whatever it no longer finds
            // there, it was asked.
            if (url !== null)
              checked.push(codeChecked(sourceOrigin(source), url));
            candidates.push(
              ...output.findings.map((finding) => ({ ...finding, source })),
            );
          }
          packages.push(...output.packages);
          urls.push(...output.urls);
        }
        if (document.sha256 !== null && isExtractable(document))
          for (const entry of EXTRACTION_QUESTIONS)
            if (entry.kinds.has(document.kind))
              extractions.push({
                point: entry.id,
                sha256: document.sha256,
                document,
              });
      });
      // The registry documents of the packages the company's own pages
      // install or run, read in round 2: a CLI's binary and install command
      // come from its registry (parcelbox-sh.example's `npm install -g parcelbox`).
      // Those packages are named in the company's own docs: the decide step
      // links them back with this round's names, though their registry
      // documents are read in the next round.
      const installed = installedPackages(ownTexts);
      urls.push(...registryUrls(installed));
      const linked = installedOrLinkedPackages(
        ownTexts,
        candidates.flatMap((candidate) =>
          candidate.attribute === 'registry_package' &&
          typeof candidate.value.package === 'string'
            ? [
                {
                  registry: String(candidate.value.registry),
                  name: candidate.value.package,
                },
              ]
            : [],
        ),
      );
      const namedInOwnDocs = [
        ...new Set([
          ...linked,
          ...installed.map(({ registry, name }) => ownDocsName(registry, name)),
        ]),
      ];
      return {
        candidates,
        packages,
        urls,
        namedInOwnDocs,
        extractions: importanceOrder(extractions),
        checked,
      };
    },

    async pageText(document, workspaceId) {
      return pageTextOf(await text(document, workspaceId));
    },

    extractionCandidates(input) {
      return answerFindings({
        point: input.job.point,
        answer: input.answer,
        pageText: input.pageText,
        context: { company: input.company, pageUrl: input.job.document.url },
      }).flatMap(({ finding, excerpt }) => {
        const source = sourceFor(input.job.document, 'model', excerpt);
        return source === null ? [] : [{ ...finding, source }];
      });
    },

    async readWordingCopies({ urls }) {
      const pageCopies = deps.pageCopies;
      if (pageCopies === undefined || urls.length === 0) return [];
      const copies = new Map<string, string>();
      for (const page of await pageCopies.read(urls))
        if ('text' in page) copies.set(page.url, page.text);
      // Each copy's bytes stored, then every capture row in one insert.
      const stored = await Promise.all(
        [...copies].map(async ([url, copy]) => {
          const body = Buffer.from(copy, 'utf8');
          const sha256 = createHash('sha256').update(body).digest('hex');
          await writeBlobOnce(store, {
            key: captureKey(sha256),
            body,
            mediaType: 'text/plain',
          });
          return { url, sha256 };
        }),
      );
      const rows = await insertCaptures(
        database,
        stored.map(({ url, sha256 }) => ({
          url,
          finalUrl: url,
          sha256,
          fetchedAt: now(),
          readBy: 'exa' as const,
        })),
      );
      if (rows.length !== stored.length)
        throw new InvariantViolationError(
          'Storing page copies failed: the capture insert returned fewer rows',
        );
      // Beside our own read of each page, never in its place: the checker
      // reads both, and evidence names whichever holds the wording.
      return rows.map((row): RoundDocument => ({
        source: 'public',
        url: row.url,
        finalUrl: row.url,
        kind: WORDING_COPY_KIND,
        status: 'read',
        sha256: row.sha256,
        captureId: row.id,
      }));
    },

    async outsidePages({ urls, documents }) {
      const wanted = new Set(urls);
      const read = new Map<
        string,
        { url: string; finalUrl: string; sha256: string; captureId: string }
      >();
      for (const document of documents)
        if (
          wanted.has(document.url) &&
          !read.has(document.url) &&
          document.source === 'public' &&
          document.status === 'read' &&
          document.sha256 !== null &&
          document.captureId !== null
        )
          read.set(document.url, {
            url: document.url,
            finalUrl: document.finalUrl,
            sha256: document.sha256,
            captureId: document.captureId,
          });
      const pages = await Promise.all(
        [...read.values()].map(async (page): Promise<ReadPage> => {
          const raw = await readBlobText(store, captureKey(page.sha256));
          return {
            url: page.url,
            finalUrl: page.finalUrl,
            captureId: page.captureId,
            raw,
            // The text an own-site quote is found in: an HTML page as
            // Markdown, its title first.
            text: pageTextOf(textWithoutMarkers(raw)),
            body: pageBodyOf(textWithoutMarkers(raw)),
          };
        }),
      );
      return new Map(pages.map((page) => [page.url, page]));
    },

    async verifyCompetitors(input) {
      const names = new Map<string, string[]>();
      for (const candidate of input.candidates)
        if (
          candidate.entity.kind === 'competitor' &&
          candidate.attribute === 'name' &&
          typeof candidate.value.text === 'string'
        )
          names.set(candidate.entity.key, [
            ...(names.get(candidate.entity.key) ?? []),
            candidate.value.text,
          ]);
      const sites = new Map(
        (input.sites ?? []).map((site) => [site.key, site]),
      );
      /**
       * A product on a bigger company's sub-domain: that host's own
       * homepage, read, names it (firebase.google.com names Firebase,
       * google.com does not).
       */
      const byHost = async (
        host: string,
        competitorNames: readonly string[],
      ) => {
        const homepage = input.documents.find(
          (document) =>
            document.url === `https://${host}/` && document.status === 'read',
        );
        // Still that host after any redirect: copilot.github.com ends on
        // github.com/features/copilot, a page of its maker's site, which
        // the maker's own checks read.
        if (
          homepage?.source !== 'public' ||
          homepage.captureId === null ||
          siteHost(homepage.finalUrl) !== host
        )
          return undefined;
        const text = await naming(homepage, competitorNames);
        return text === undefined
          ? undefined
          : [...new Set(competitorNames)].filter((name) =>
              text.includes(normaliseQuote(name)),
            );
      };
      /** The page as read, if it names the competitor by one of its names. */
      const naming = async (
        document: RoundDocument,
        competitorNames: readonly string[],
      ): Promise<string | undefined> => {
        const page = normaliseQuote(await text(document, ''));
        const body = page.toLowerCase();
        return competitorNames.some((name) =>
          body.includes(normaliseQuote(name).toLowerCase()),
        )
          ? page
          : undefined;
      };
      /**
       * Its own homepage, asked for at its domain, read, names it: the
       * company's own domain is verified the same way, by being the site it
       * names itself on. Where the homepage redirected, the page it ended on
       * is the one that has to name it, and becomes its website surface,
       * path-scoped. A provider that cited the homepage itself had it
       * captured first, as cited, and the homepage capture then skipped the
       * URL: it is the same page.
       */
      const byHomepage = async (
        domain: string,
        competitorNames: readonly string[],
        /** Only for an alternative that claims a site of its own. */
        firstWord: boolean,
      ) => {
        // Its homepage only: the root of its domain or www, never a
        // sub-domain's (firebase.google.com's is not google.com's) nor
        // another page of its site (a maker page, a cited page).
        const homepage = input.documents.find(
          (document) =>
            siteHost(document.url) === domain &&
            new URL(document.url).pathname === '/' &&
            document.status === 'read',
        );
        if (homepage?.source !== 'public' || homepage.captureId === null)
          return undefined;
        // A name given as a product line ("Namespace GitHub Actions runners")
        // counts as named by its first word when that word is the domain's
        // label (namespace.so names "Namespace"), only for an alternative
        // given by its own domain: one given with a sub-domain host or a
        // maker page ("GitHub hosted runners", "Google Firebase") is a
        // product apart from its maker, and its maker's name is not its own.
        const label = (domain.split('.')[0] ?? '').replace(
          /[^\p{L}\p{N}]+/gu,
          '',
        );
        const firstWords = (firstWord ? competitorNames : []).flatMap(
          (name) => {
            const [word = ''] = name.trim().split(/\s+/u);
            return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') ===
              label && word !== name.trim()
              ? [word]
              : [];
          },
        );
        const homepageText = await naming(homepage, [
          ...competitorNames,
          ...firstWords,
        ]);
        if (homepageText === undefined) return undefined;
        return {
          // Its names in the homepage's own spelling, which wins its name.
          names: [...new Set(competitorNames)].filter((name) =>
            homepageText.includes(normaliseQuote(name)),
          ),
          surfaces:
            registrableDomain(homepage.finalUrl, { privateSuffixes: true }) ===
            domain
              ? []
              : redirectHostCandidates(domain, homepage, homepage.captureId),
        };
      };
      /**
       * A competitor verified by its maker's page: named by that page's host
       * and path, never its maker's whole domain, with the page as its
       * website surface, as a redirected homepage's is.
       */
      const byMakerPage = async (
        maker: { readonly domain: string; readonly page: string },
        competitorNames: readonly string[],
      ) => {
        // Captured as a maker page, or first as a page a provider cited:
        // the same page either way, as for a homepage.
        const page = input.documents.find(
          (document) =>
            document.url === maker.page && document.status === 'read',
        );
        if (page?.source !== 'public' || page.captureId === null)
          return undefined;
        // Where it ended is what it is keyed by: still the maker's, and
        // still a page, never the maker's whole site.
        if (
          registrableDomain(page.finalUrl, { privateSuffixes: true }) !==
          maker.domain
        )
          return undefined;
        const pageText = await naming(page, competitorNames);
        if (pageText === undefined) return undefined;
        const surfaces = redirectHostCandidates(
          maker.domain,
          page,
          page.captureId,
        );
        const [surface] = surfaces;
        if (surface === undefined)
          throw new InvariantViolationError(
            'A maker page gave no website surface',
          );
        const key = surface.entity.key;
        if (!key.includes('/')) return undefined;
        return {
          key,
          names: [...new Set(competitorNames)].filter((name) =>
            pageText.includes(normaliseQuote(name)),
          ),
          surfaces: surfaces.map((candidate) =>
            candidate.link?.kind === 'competitor'
              ? { ...candidate, link: { kind: 'competitor' as const, key } }
              : candidate,
          ),
        };
      };
      const domains: string[] = [];
      const homepageNames: VerifiedCompetitors['homepageNames'] = [];
      const redirectHosts: Candidate[] = [];
      const rekeyed: [string, string][] = [];
      /**
       * Where one competitor is verified, and the key it is named by: an
       * alternative given with its own sub-domain host or maker page is
       * checked on its own names, in order: that host's homepage, its
       * maker's homepage (nothing changes), its maker's page (edge case
       * 10). Every other competitor is its domain's, as before.
       */
      const verifyOne = async (
        key: string,
        competitorNames: readonly string[],
      ): Promise<
        { key: string; names: string[]; surfaces: Candidate[] } | undefined
      > => {
        const site = sites.get(key);
        const onHost =
          site?.host === null || site?.host === undefined
            ? undefined
            : await byHost(site.host, competitorNames);
        if (onHost !== undefined && site?.host)
          return { key: site.host, names: onHost, surfaces: [] };
        const domain = site?.domain ?? key;
        const onHomepage = await byHomepage(
          domain,
          competitorNames,
          site === undefined,
        );
        if (onHomepage !== undefined) return { key: domain, ...onHomepage };
        if (site?.page === null || site?.page === undefined) return undefined;
        return byMakerPage(
          { domain: site.domain, page: site.page },
          competitorNames,
        );
      };
      for (const [key, competitorNames] of names) {
        // eslint-disable-next-line no-await-in-loop -- one page at a time, each read from storage
        const verified = await verifyOne(key, competitorNames);
        if (verified === undefined) continue;
        if (verified.key !== key) rekeyed.push([key, verified.key]);
        domains.push(verified.key);
        homepageNames.push({ domain: verified.key, names: verified.names });
        redirectHosts.push(...verified.surfaces);
      }
      return { domains, homepageNames, redirectHosts, rekeyed };
    },

    async listSources(scope, picked) {
      const read = picked.filter(
        ({ document }) =>
          document.status === 'read' && document.sha256 !== null,
      );
      const bodies = await Promise.all(
        read.map(({ document }) => text(document, scope.workspaceId)),
      );
      return read.flatMap(({ document, label }, index) => {
        const source = sourceFor(document, 'model', null);
        if (source === null) return [];
        const body = bodies[index] ?? '';
        return [
          {
            url: document.url,
            finalUrl: document.finalUrl,
            label,
            text:
              document.kind === 'sitemap'
                ? inventoryMarkdown(
                    inventory(
                      [readDocumentOf(document, body)],
                      registrableDomain(document.finalUrl, {
                        privateSuffixes: true,
                      }) ?? '',
                    ),
                  )
                : pageTextOf(body),
            source,
          },
        ];
      });
    },

    async readGithub(scope) {
      const installationId = await deps.findGithubInstallation(scope);
      if (deps.github === undefined || installationId === undefined) return [];
      const installation = await deps.github.openInstallation(installationId);
      const repositories: GithubRepository[] =
        await installation.listRepositories();
      const documents: RoundDocument[] = [];
      for (const repository of repositories) {
        for (const path of REPOSITORY_FILES) {
          // Sequential: GitHub's rate limit is per installation.
          // eslint-disable-next-line no-await-in-loop
          const file = await installation.readFile({
            owner: repository.owner,
            repo: repository.name,
            path,
          });
          const url = `${repository.htmlUrl}/blob/${repository.defaultBranch}/${path}`;
          const fetchedAt = now().toISOString();
          if (file.kind === 'not_found') continue;
          const body = Buffer.from(file.text, 'utf8');
          const sha256 = createHash('sha256').update(body).digest('hex');
          // eslint-disable-next-line no-await-in-loop
          await writeBlobOnce(store, {
            key: privateCaptureKey(scope.workspaceId, sha256),
            body,
            mediaType: 'text/plain',
          });
          documents.push({
            source: 'private',
            url,
            finalUrl: url,
            kind: path === 'openapi.json' ? 'openapi' : 'repository_file',
            status: 'read',
            sha256,
            fetchedAt,
          });
        }
      }
      return documents;
    },

    async readWikidata(scope, { company, homepage }) {
      const named =
        homepage?.status === 'read'
          ? wikidataItemsNamed(
              {
                finalUrl: homepage.finalUrl,
                text: await text(homepage, scope.workspaceId),
              },
              company.domain,
            )
          : [];
      const found = await deps.wikidata.companyItems(company.domain, named);
      if (found === null) return [];
      const fetchedAt = now().toISOString();
      const body = Buffer.from(found.text, 'utf8');
      const sha256 = createHash('sha256').update(body).digest('hex');
      await writeBlobOnce(store, {
        key: privateCaptureKey(scope.workspaceId, sha256),
        body,
        mediaType: 'application/json',
      });
      return [
        {
          source: 'private',
          url: found.url,
          finalUrl: found.url,
          kind: 'wikidata',
          status: 'read',
          sha256,
          fetchedAt,
        },
      ];
    },

    async hasPublishedVersion(scope) {
      return (await findCurrentVersionId(database, scope)) !== undefined;
    },

    async storedProducts(scope) {
      const live = (await listCurrentFacts(database, scope)).filter(
        ({ status }) => status === 'live',
      );
      return storedProductsOf(live);
    },

    answeredQuestions(scope, questions) {
      return findNewestAnswers(database, { ...scope, questions });
    },

    listedJobPages(scope, jobKeys) {
      return findNewestJobPages(database, { ...scope, jobKeys });
    },

    answeredSources(scope, urls) {
      return findAnsweredSources(database, { ...scope, urls });
    },

    async unchangedPages(scope, pages) {
      const unchanged = await Promise.all(
        pages.map(async ({ document, storedSha256 }) => {
          // Only a public page passes the edge: a GitHub file or a Wikidata
          // item whose bytes moved has changed.
          if (document.source !== 'public' || document.sha256 === null)
            return [];
          const stored = { ...document, sha256: storedSha256 };
          let before: string;
          try {
            before = await text(stored, scope.workspaceId);
          } catch (error) {
            // The stored read is no public capture: a list question's
            // recorded page carries no source, and one at a GitHub address
            // may have been read through the connection. Another page.
            if (error instanceof BlobNotFoundError) return [];
            throw error;
          }
          return before === (await text(document, scope.workspaceId))
            ? [document.url]
            : [];
        }),
      );
      return unchanged.flat();
    },

    async storedJobs(scope, productKey) {
      const live = (await listCurrentFacts(database, scope)).filter(
        ({ status }) => status === 'live',
      );
      return storedJobsOf(live).filter((job) => job.productKey === productKey);
    },

    async ownDomains(scope, { company, candidates }) {
      const live = (await listCurrentFacts(database, scope)).filter(
        ({ status }) => status === 'live',
      );
      return [...ownDomainsOf([...live, ...candidates], company)];
    },

    async storedLines(scope) {
      const facts = await listCurrentFacts(database, scope);
      const live = facts.filter(({ status }) => status === 'live');
      return storedProductsOf(live)
        .slice(0, TOP_PRODUCTS)
        .map((product) => ({
          product,
          understanding: storedUnderstandingOf(live, product.key),
        }));
    },

    async storedUnderstanding(scope, productKey) {
      const live = (await listCurrentFacts(database, scope)).filter(
        ({ status }) => status === 'live',
      );
      return storedUnderstandingOf(live, productKey);
    },

    async menuPages(scope, input) {
      const body = await text(input.homepage, scope.workspaceId);
      return navLinks(
        readDocumentOf(input.homepage, body),
        input.company.domain,
      );
    },

    async storedJob(scope, capabilityKey) {
      const live = (await listCurrentFacts(database, scope)).filter(
        ({ status }) => status === 'live',
      );
      const job = storedJobsOf(live).find(({ key }) => key === capabilityKey);
      const product = storedProductsOf(live).find(
        ({ key }) => key === job?.productKey,
      );
      return job === undefined || product === undefined
        ? null
        : { job, product };
    },

    async sectionFiles(scope, input) {
      const sources = await this.listSources(scope, input.index);
      return input.products.map((product) => {
        for (const source of sources) {
          const url = sectionFile({
            section: productSection({
              product,
              products: input.products,
              company: input.company,
              index: source.text,
            }),
            product,
            company: input.company,
          });
          if (url !== null) return { key: product.key, url };
        }
        return { key: product.key, url: null };
      });
    },

    async needsRendering(scope, input) {
      const body = await text(input.homepage, scope.workspaceId);
      return hasNoLinks(
        readDocumentOf(input.homepage, body),
        input.company.domain,
      );
    },

    async resolveQuestions(scope, input) {
      const [current, credentialSurfaces] = await Promise.all([
        listCurrentFacts(database, scope),
        listCredentialSurfaces(database, scope),
      ]);
      return resolveByCode({
        candidates: input.candidates,
        current,
        company: input.company,
        pass: input.pass,
        credentialSurfaces,
      });
    },

    async decide(scope, input) {
      // The company is one entity whose key is the site's registrable domain
      // now: when that changed (a site on a hosting platform's shared domain
      // was keyed `vercel.app` until 2026-11-20, and is
      // `portfolio.example.com` now), its stored facts move onto the new key
      // before this run is weighed against them, so the run finds them there
      // and the old key holds none. Its own transaction, before the read:
      // the decision below is made on the facts as they are after the move.
      await database.transaction().execute(async (tx) => {
        await requireLiveWorkspace(tx, scope, 'Deciding the brand vault');
        await requireUnendedRun(
          tx,
          { ...scope, runId: input.researchRunId },
          'Deciding the brand vault',
        );
        const moved = await moveCompanyFacts(tx, {
          ...scope,
          companyKey: input.company.domain,
          now: now(),
        });
        await audits.appendMany(
          tx,
          moved.map((factId) => ({
            orgId: scope.orgId,
            attribution: SYSTEM_ATTRIBUTION,
            action: 'brand_fact.status_changed',
            resourceType: 'brand_fact',
            resourceId: factId,
            metadata: { workspaceId: scope.workspaceId, status: 'deleted' },
            correlationId: null,
          })),
        );
      });
      const [current, workflowProductKeys] = await Promise.all([
        listCurrentFacts(database, scope),
        listWorkflowProductKeys(database, scope),
      ]);
      // A fresh product resolved to a stored one is the stored one
      // everywhere: in the candidates and the top product, so no link still
      // points at the fresh key.
      const sameAs = new Map(input.sameAs);
      const candidates = withOwnPackageOwners(
        withStepSurfaces(
          withNamedJobProducts(
            applyResolution(input.candidates, sameAs),
            current,
            input.topProduct === null
              ? null
              : resolvedEntity(input.topProduct, sameAs),
          ),
          current,
        ),
        current,
        input.namedInOwnDocs,
        input.company,
      );
      const context: VerifierContext = {
        company: input.company,
        githubOrgs: githubOrgs(current, candidates),
        namedInOwnDocs: new Set(input.namedInOwnDocs),
        packages: new Map(input.packages.map((record) => [record.key, record])),
        verifiedCompetitorDomains: new Set(input.verifiedCompetitorDomains),
        surfaceOwners: surfaceOwners(current, candidates),
        companyNames: companyNames(input.company, [
          ...current.filter(({ status }) => status === 'live'),
          ...candidates,
        ]),
        soleProductKey: soleProductKey([
          ...current.filter(({ status }) => status === 'live'),
          ...candidates,
        ]),
      };
      // A full run checks every live research fact again against what it
      // read, and a package its registry read rejects takes every research
      // fact of its entity down, found this run or stored.
      const rejected =
        input.reads === null || input.ownPageUnread
          ? new Set<string>()
          : rejectedPackages({ candidates, current }, context);
      const failing =
        input.reads === null
          ? new Set<string>()
          : new Set(
              current.flatMap((fact) =>
                fact.status === 'live' &&
                !isPersonFact(fact) &&
                (rejected.has(entityIdentity(fact.entity)) ||
                  storedRejection(fact, context, !input.ownPageUnread) !== null)
                  ? [fact.id]
                  : [],
              ),
            );
      const writes = decideWrites({
        candidates: candidates.map((candidate) => ({
          candidate,
          rejection: rejected.has(entityIdentity(candidate.entity))
            ? 'no_link_back'
            : verifyCandidate(candidate, context),
        })),
        current,
        checked: new Set(resolvedChecked(input.checked, sameAs)),
        reads:
          input.reads === null
            ? null
            : new Set(resolvedReads(input.reads, sameAs)),
        failing,
        ownSiteNames: ownSiteNames(candidates, input),
        workflowProductKeys,
      });
      // Every value research writes keeps its attribute's contract.
      // The readers, extraction and providers' mapping built them, so one
      // that doesn't is our own bug.
      for (const { finding } of writes.inserts) {
        const parsed = attributeValueSchemas[finding.attribute].safeParse(
          finding.value,
        );
        if (!parsed.success)
          throw new InvariantViolationError(
            `Deciding the brand vault failed: a ${finding.entity.kind} ${finding.attribute} value breaks its attribute's contract`,
            { cause: parsed.error },
          );
      }
      const at = now();
      await database.transaction().execute(async (tx) => {
        await requireLiveWorkspace(tx, scope, 'Deciding the brand vault');
        await requireUnendedRun(
          tx,
          { ...scope, runId: input.researchRunId },
          'Deciding the brand vault',
        );
        const ids = await ensureEntities(tx, {
          ...scope,
          entities: [companyRef(input.company), ...writes.entities],
          now: at,
        });
        const idOf = (entity: EntityRef) => {
          const id = ids.get(entityIdentity(entity));
          if (id === undefined)
            throw new BrandVaultWorkspaceMissingError(
              `Deciding the brand vault failed: entity ${entity.kind} was not stored`,
            );
          return id;
        };
        const factIds = await insertFacts(tx, {
          ...scope,
          facts: writes.inserts.map((insert) => ({
            finding: insert.finding,
            entityId: idOf(insert.finding.entity),
            linkEntityId: insert.finding.link
              ? idOf(insert.finding.link)
              : null,
          })),
          now: at,
        });
        await insertResearchAnswers(tx, {
          ...scope,
          researchRunId: input.researchRunId,
          // Under the stored product's or job's key, as the candidates are:
          // the next refresh asks by the stored key.
          answers: input.answered.map((answer) => ({
            ...answer,
            question: resolvedQuestion(answer.question, sameAs),
          })),
        });
        await insertListedJobPages(tx, {
          ...scope,
          researchRunId: input.researchRunId,
          // Under the stored job's key, as its steps question's answer is.
          jobs: input.listedJobs.map((job) => ({
            ...job,
            jobKey: resolvedEntity(
              { kind: 'capability', key: job.jobKey },
              sameAs,
            ).key,
          })),
        });
        await markAttemptsWeighed(tx, {
          ...scope,
          researchRunId: input.researchRunId,
          attemptIds: input.weighedAttemptIds ?? [],
        });
        await insertEvidence(tx, {
          ...scope,
          evidence: [
            ...writes.inserts.flatMap((insert, index) => {
              const factId = factIds[index];
              return factId === undefined
                ? []
                : insert.sources.map((source) => ({ factId, source }));
            }),
            ...writes.evidence,
          ],
          now: at,
        });
        const changed: { factId: string; status: FactMove['to'] }[] = [];
        // One statement per direction (performance.md).
        for (const to of ['deleted', 'live'] as const) {
          // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
          const moved = await moveFactStatuses(tx, {
            ...scope,
            factIds: writes.moves
              .filter((move) => move.to === to)
              .map(({ factId }) => factId),
            to,
            now: at,
          });
          changed.push(...moved.map((factId) => ({ factId, status: to })));
        }
        await audits.appendMany(
          tx,
          changed.map((change) => ({
            orgId: scope.orgId,
            attribution: SYSTEM_ATTRIBUTION,
            action: 'brand_fact.status_changed',
            resourceType: 'brand_fact',
            resourceId: change.factId,
            metadata: { workspaceId: scope.workspaceId, status: change.status },
            correlationId: null,
          })),
        );
      });
      if (writes.moves.length > 0) await deps.wakeRunner?.();
    },

    publish,

    async publishPersonEdit(scope) {
      // A person's edit has no row of its own: any row in progress counts.
      if (
        await hasOtherResearchRunInProgress(database, { ...scope, runId: null })
      )
        return { kind: 'waiting' };
      return publish(scope, null);
    },

    async endRun(scope, documents) {
      // A run already ended (failed while its function went on) stays as it
      // ended.
      await endResearchRun(database, {
        ...scope,
        sources: privateSources(documents),
        failureCause: null,
        now: now(),
      });
    },

    workspacesWithVersion(page) {
      return pageWorkspacesWithVersion(database, page);
    },

    ownedUnendedRuns: (startedBefore) =>
      findOwnedUnendedResearchRuns(database, startedBefore),

    async failRun(scope, cause) {
      // A run that failed before its row was inserted (while it waited, or
      // in begin) has none: both writes then match nothing.
      const at = now();
      return database.transaction().execute(async (tx) => {
        // The row first: its update waits for a capture request a write
        // still holds the row for (`requireUnendedRun`), so the request is
        // committed, and ended below, before this run ends.
        const ended = await endResearchRun(tx, {
          ...scope,
          runId: scope.runId,
          sources: [],
          failureCause: cause,
          now: at,
        });
        await endRunCaptureRequests(tx, {
          ...scope,
          researchRunId: scope.runId,
          cause,
          now: at,
        });
        return ended;
      });
    },

    async failRuns(runs, cause) {
      if (runs.length === 0) return [];
      const at = now();
      return database.transaction().execute(async (tx) => {
        // The rows first, as `failRun` does: each waits for a capture
        // request a write still holds its run for.
        const endedIds = new Set(
          await failResearchRuns(tx, { runs, failureCause: cause, now: at }),
        );
        await endRunsCaptureRequests(tx, { runs, cause, now: at });
        return runs.filter(({ runId }) => endedIds.has(runId));
      });
    },
  };
}

/**
 * The names each named thing's own site uses (decided 2026-11-07): a company
 * or product name read from the company's homepage, and each name a
 * competitor's homepage contains. Its key is `ownSiteName`'s.
 */
export function ownSiteNames(
  candidates: readonly Candidate[],
  input: {
    readonly homepageUrls: readonly string[];
    readonly competitorHomepageNames: VerifiedCompetitors['homepageNames'];
  },
): Set<string> {
  const homepage = new Set(input.homepageUrls);
  const names = new Set<string>();
  for (const candidate of candidates) {
    const url = sourceUrl(candidate.source);
    if (
      candidate.attribute === 'name' &&
      (candidate.entity.kind === 'company' ||
        candidate.entity.kind === 'product') &&
      typeof candidate.value.text === 'string' &&
      url !== null &&
      homepage.has(url)
    )
      names.add(ownSiteName(candidate.entity, candidate.value.text));
  }
  for (const { domain, names: onHomepage } of input.competitorHomepageNames)
    for (const name of onHomepage)
      names.add(ownSiteName({ kind: 'competitor', key: domain }, name));
  return names;
}

/** The private documents a run read, as its `sources` records them. */
export function privateSources(
  documents: readonly RoundDocument[],
): ResearchRunSource[] {
  return documents.flatMap((document): ResearchRunSource[] => {
    if (document.source !== 'private') return [];
    return document.status === 'read' && document.sha256 !== null
      ? [
          {
            url: document.url,
            kind: document.kind,
            status: 'read',
            sha256: document.sha256,
          },
        ]
      : [{ url: document.url, kind: document.kind, status: 'not_found' }];
  });
}

/** The company's GitHub organisations, from live facts and candidates. */
function githubOrgs(
  current: readonly CurrentFact[],
  candidates: readonly Candidate[],
): Set<string> {
  const orgs = new Set<string>();
  for (const fact of [
    ...current.filter(({ status }) => status === 'live'),
    ...candidates,
  ])
    if (
      fact.attribute === 'github_org' &&
      fact.entity.kind === 'company' &&
      typeof fact.value.org === 'string'
    )
      orgs.add(fact.value.org.toLowerCase());
  return orgs;
}

/** Each surface's owner by its live or candidate belongs_to link. */
function surfaceOwners(
  current: readonly CurrentFact[],
  candidates: readonly Candidate[],
): Map<string, EntityRef> {
  const owners = new Map<string, EntityRef>();
  for (const fact of [
    ...current.filter(({ status }) => status === 'live'),
    ...candidates,
  ])
    if (fact.attribute === 'belongs_to' && fact.link !== null)
      owners.set(entityIdentity(fact.entity), fact.link);
  return owners;
}

/**
 * A competitor's homepage that ended on another company's domain, as a
 * website surface of the competitor whose host is that page, path-scoped. The collector asks for a page's Markdown copy first
 * (`/index.md`, `/page.md`), so a copy's suffix is taken off the path: the
 * scope is the page, which covers its copy too.
 */
function redirectHostCandidates(
  competitor: string,
  homepage: RoundDocument,
  captureId: string,
): Candidate[] {
  const final = new URL(homepage.finalUrl);
  const path = final.pathname
    .replace(/\/index\.md$/u, '')
    .replace(/\.md$/u, '')
    .replace(/\/+$/u, '');
  const host = final.hostname.toLowerCase();
  const surface = { kind: 'website', key: `${host}${path}` } as const;
  const source = {
    kind: 'capture',
    captureId,
    url: homepage.url,
    origin: 'page',
    excerpt: null,
  } as const;
  return [
    {
      entity: surface,
      attribute: 'belongs_to',
      value: {},
      link: { kind: 'competitor', key: competitor },
      source,
    },
    {
      entity: surface,
      attribute: 'host',
      value: path === '' ? { host } : { host, path },
      link: null,
      source,
    },
  ];
}

/**
 * Extraction jobs in the order of importance (decided 2026-11-04, card 11):
 * the homepage first, then pages in the order they were found, which is
 * each `llms.txt`'s and the navigation's own order, and blog posts last.
 * An order only, never a limit: every job is still asked, the more
 * important ones first.
 */
export function importanceOrder(
  jobs: readonly ExtractionJob[],
): ExtractionJob[] {
  const rank = ({ document }: ExtractionJob) => {
    if (document.kind === 'homepage') return 0;
    const [first] = new URL(document.url).pathname.split('/').filter(Boolean);
    return first === 'blog' ? 2 : 1;
  };
  return jobs
    .map((job, index) => ({ job, index, rank: rank(job) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ job }) => job);
}

/** A body that is an HTML document (the capture stores no media type). */
const HTML_DOCUMENT = /^\s*(?:<!doctype html|<html[\s>])/iu;

/**
 * What the model reads of a page, and what its quotes are found in: an HTML
 * page as Markdown (node-html-markdown: headings, lists, tables and links
 * kept; scripts, styles and Next.js payloads dropped), any other body as it
 * is (decided 2026-11-04, card 10). Mailer's /features/broadcasts is 274,457
 * bytes of HTML and 6,429 characters of Markdown. The readers still read the
 * stored bytes: JSON-LD lives in the HTML's script tags. The page's
 * `<title>` comes first, on its own line: Markdown drops it, and a homepage
 * may name the company nowhere else (Parcelbox's reads "* English" without
 * it, 2026-11-08).
 */
export function pageTextOf(body: string): string {
  if (!HTML_DOCUMENT.test(body)) return body;
  const markdown = NodeHtmlMarkdown.translate(body);
  const title = HTML_TITLE.exec(body)?.[1];
  const titleText =
    title === undefined ? '' : NodeHtmlMarkdown.translate(title).trim();
  return titleText === '' ? markdown : `${titleText}\n\n${markdown}`;
}

/**
 * What the page itself says: its text as `pageTextOf` gives it, without the
 * `<title>` line, which a page's own words need not repeat.
 */
export function pageBodyOf(body: string): string {
  return pageTextOf(body.replace(HTML_TITLE, ''));
}

/** The document's title element: the first `<title>`, the one its head holds. */
const HTML_TITLE = /<title[^>]*>([\s\S]*?)<\/title>/iu;

/** A live fact's text value, when it has one. */
function textValue(fact: CurrentFact): string | undefined {
  return typeof fact.value.text === 'string' ? fact.value.text : undefined;
}

/** The highest importance level an entity's live facts give, or 0. */
function storedImportance(
  live: readonly CurrentFact[],
  entity: EntityRef,
): number {
  return Math.max(
    0,
    ...live
      .filter(
        (fact) =>
          fact.attribute === 'importance' &&
          entityIdentity(fact.entity) === entityIdentity(entity),
      )
      .map(({ value }) => Number(value.level)),
  );
}

/** The stored products, most important first, then by key (as `topProducts`). */
export function storedProductsOf(
  live: readonly CurrentFact[],
): ProfileProduct[] {
  const products = new Map<string, ProfileProduct>();
  for (const fact of live) {
    const name = textValue(fact);
    if (
      fact.entity.kind !== 'product' ||
      fact.attribute !== 'name' ||
      name === undefined
    )
      continue;
    // The line the profile quoted for the name, as `profileCandidates` gives it.
    const line =
      fact.evidence
        .map(({ excerpt }) => excerpt?.trim() ?? '')
        .find((text) => text !== '') ?? null;
    if (!products.has(fact.entity.key))
      products.set(fact.entity.key, {
        key: fact.entity.key,
        name,
        line,
        surfaces: [],
      });
  }
  return [...products.values()]
    .map((product) => ({
      ...product,
      surfaces: live.flatMap((fact) => {
        if (
          fact.attribute !== 'belongs_to' ||
          fact.link?.kind !== 'product' ||
          fact.link.key !== product.key ||
          !BRAND_SURFACE_KINDS.some((kind) => kind === fact.entity.kind)
        )
          return [];
        const kind = BRAND_SURFACE_KINDS.find(
          (known) => known === fact.entity.kind,
        );
        return kind === undefined
          ? []
          : [{ kind, url: `https://${fact.entity.key}` }];
      }),
    }))
    .sort(
      (a, b) =>
        storedImportance(live, { kind: 'product', key: b.key }) -
          storedImportance(live, { kind: 'product', key: a.key }) ||
        a.key.localeCompare(b.key),
    );
}

/** A stored line's category, audiences and situations, from its live facts. */
export function storedUnderstandingOf(
  live: readonly CurrentFact[],
  productKey: string,
): LineUnderstanding {
  const own = live.filter(
    ({ entity }) => entity.kind === 'product' && entity.key === productKey,
  );
  const category = own.find(({ attribute }) => attribute === 'category');
  const situations = live.flatMap((fact) => {
    const { text: sentence, wants } = fact.value;
    if (
      fact.entity.kind !== 'situation' ||
      fact.attribute !== 'situation' ||
      typeof sentence !== 'string' ||
      typeof wants !== 'string' ||
      !live.some(
        (other) =>
          other.attribute === 'belongs_to' &&
          entityIdentity(other.entity) === entityIdentity(fact.entity) &&
          other.link?.kind === 'product' &&
          other.link.key === productKey,
      )
    )
      return [];
    return [{ key: fact.entity.key, text: sentence, wants }];
  });
  return {
    category:
      category !== undefined &&
      typeof category.value.category === 'string' &&
      typeof category.value.need === 'string'
        ? { category: category.value.category, need: category.value.need }
        : null,
    audiences: own.flatMap((fact) => {
      const audience = textValue(fact);
      return fact.attribute === 'audience' && audience !== undefined
        ? [audience]
        : [];
    }),
    situations,
  };
}

/** The stored jobs, each with the pages its stored documented steps cite. */
export function storedJobsOf(live: readonly CurrentFact[]): FoundJob[] {
  return live.flatMap((fact) => {
    const name = textValue(fact);
    if (
      fact.entity.kind !== 'capability' ||
      fact.attribute !== 'job' ||
      name === undefined
    )
      return [];
    const owner = live.find(
      (other) =>
        other.attribute === 'belongs_to' &&
        entityIdentity(other.entity) === entityIdentity(fact.entity) &&
        other.link?.kind === 'product',
    )?.link;
    if (owner === undefined || owner === null) return [];
    const pages = [
      ...new Set(
        live.flatMap((other) =>
          other.attribute === 'documented_step' &&
          entityIdentity(other.entity) === entityIdentity(fact.entity)
            ? // A step stored before research took markers off may cite a
              // marked address; the run reads the page itself.
              other.evidence.flatMap(({ url }) =>
                url === null ? [] : [withoutMarker(url)],
              )
            : [],
        ),
      ),
    ];
    return [
      {
        key: fact.entity.key,
        name,
        importance: storedImportance(live, fact.entity),
        productKey: owner.key,
        pages,
      },
    ];
  });
}

/** A document a list question reads, and what the question is told it is. */
export interface PickedDocument {
  readonly document: RoundDocument;
  readonly label: string;
}

/**
 * The company's own lists, in the agreed read order:
 * its `llms.txt` files (any host of its domain, the docs host's too) first,
 * its sitemaps' page titles only when it has no `llms.txt`, and the
 * homepage -- read rendered when its HTML named no link -- and pricing page
 * for the profile. The index is what a product's jobs are read from.
 */
export function listDocuments(
  documents: readonly RoundDocument[],
  company: CompanyContext,
): { profile: PickedDocument[]; index: PickedDocument[] } {
  const own = documents.filter(
    (document) =>
      document.status === 'read' &&
      document.sha256 !== null &&
      registrableDomain(document.finalUrl, { privateSuffixes: true }) ===
        company.domain,
  );
  const path = (document: RoundDocument) =>
    URL.canParse(document.finalUrl) ? new URL(document.finalUrl).pathname : '';
  const once = (picked: PickedDocument[]) => {
    const seen = new Set<string>();
    return picked.filter(({ document }) => {
      const key = document.sha256 ?? document.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const llms = own
    .filter((document) => /\/llms\.txt$/u.test(path(document)))
    .map((document) => ({ document, label: 'docs_index' }));
  const skills = own
    .filter((document) => /\/skill\.md$/iu.test(path(document)))
    .map((document) => ({ document, label: 'agent_skill_doc' }));
  const sitemaps = own
    .filter(({ kind }) => kind === 'sitemap')
    .map((document) => ({
      document,
      label: 'sitemap (titles derived from the URL)',
    }));
  const index = once(
    llms.length > 0 || skills.length > 0 ? [...llms, ...skills] : sitemaps,
  );
  const homepage = own.find(({ kind }) => kind === 'homepage');
  const pricing =
    own.find((document) => /^\/pricing\.md$/u.test(path(document))) ??
    own.find((document) => /^\/pricing\/?$/u.test(path(document)));
  return {
    profile: once([
      ...(homepage === undefined
        ? []
        : [{ document: homepage, label: 'homepage' }]),
      ...(pricing === undefined
        ? []
        : [{ document: pricing, label: 'pricing' }]),
      ...index,
    ]),
    index,
  };
}

/**
 * The pages the understanding reads, in the order the site reader is given
 * them: the homepage, the pricing page, the docs indexes, the homepage's
 * menu pages, then each line's own pages (its website and its section of
 * the docs). Each line's job lister reads its own pages, the docs indexes
 * and the homepage. A page is given once, by its bytes; a page not read is
 * left out.
 */
export function understandingDocuments(input: {
  readonly documents: readonly RoundDocument[];
  readonly company: CompanyContext;
  /** The lines asked about. */
  readonly products: readonly ProfileProduct[];
  /** The homepage's `<nav>` links (`menuPages`). */
  readonly menu: readonly string[];
  /** Each line's section file of the docs index, where it has one. */
  readonly files: readonly {
    readonly key: string;
    readonly url: string | null;
  }[];
}): {
  siteReader: PickedDocument[];
  lines: { key: string; pages: PickedDocument[] }[];
} {
  const picked = listDocuments(input.documents, input.company);
  const readPage = (url: string) =>
    input.documents.find(
      (document) =>
        (document.url === url || document.finalUrl === url) &&
        document.status === 'read' &&
        document.sha256 !== null,
    );
  const once = (pages: readonly PickedDocument[]) => {
    const seen = new Set<string>();
    return pages.filter(({ document }) => {
      const key = document.sha256 ?? document.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const pagesOf = (urls: readonly string[], label: string) =>
    urls.flatMap((url) => {
      const document = readPage(url);
      return document === undefined ? [] : [{ document, label }];
    });
  const homepage = picked.profile.filter(({ label }) => label === 'homepage');
  const lines = input.products.map((product) => ({
    key: product.key,
    own: pagesOf(
      [
        ...product.surfaces
          .filter(({ kind }) => kind === 'website')
          .map(({ url }) => url),
        ...input.files.flatMap(({ key, url }) =>
          key === product.key && url !== null ? [url] : [],
        ),
      ],
      `page of ${product.name}`,
    ),
  }));
  return {
    siteReader: once([
      ...picked.profile,
      ...pagesOf(input.menu, 'menu page'),
      ...lines.flatMap(({ own }) => own),
    ]),
    lines: lines.map(({ key, own }) => ({
      key,
      pages: once([...own, ...picked.index, ...homepage]),
    })),
  };
}

/**
 * A job is done with a product the vault names:
 * one with a name or alias in this run's candidates or already stored. A
 * job's link to any other product -- or to the company's name as a product,
 * which an OpenAPI or MCP reader or a provider answer still gives
 * (`mainProductRef`) -- moves to the run's top product, so a job's answer
 * never makes a product of its own and the company is never one.
 * Mailer's live re-run had 282 such products, "announcing-the-java-sdk"
 * among them, none with a name. With no product at all, the link stays and
 * the verifier rejects a product named as the company.
 */
export function withNamedJobProducts(
  candidates: readonly Candidate[],
  current: readonly CurrentFact[],
  topProduct: EntityRef | null,
): Candidate[] {
  const named = new Set<string>();
  for (const fact of [
    ...current.filter(({ status }) => status === 'live'),
    ...candidates,
  ])
    if (
      fact.entity.kind === 'product' &&
      (fact.attribute === 'name' || fact.attribute === 'alias')
    )
      named.add(entityIdentity(fact.entity));
  if (topProduct === null) return [...candidates];
  return candidates.map((candidate) =>
    (candidate.attribute === 'belongs_to' ||
      candidate.attribute === 'competes_with') &&
    candidate.link?.kind === 'product' &&
    !named.has(entityIdentity(candidate.link))
      ? { ...candidate, link: topProduct }
      : candidate,
  );
}

/**
 * Each CLI release the candidates name: a `cli` entity's install command,
 * with its binary and its latest version, all from the registry reader.
 * A package with several binaries is probed through its first.
 */
function probeReleases(candidates: readonly Candidate[]): ProbeRelease[] {
  const byEntity = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    if (candidate.entity.kind !== 'cli') continue;
    const held = byEntity.get(candidate.entity.key) ?? [];
    held.push(candidate);
    byEntity.set(candidate.entity.key, held);
  }
  const releases = new Map<string, ProbeRelease>();
  for (const held of byEntity.values()) {
    const value = (attribute: string, field: string) => {
      const found = held.find((candidate) => candidate.attribute === attribute)
        ?.value[field];
      return typeof found === 'string' ? found : undefined;
    };
    const installCommand = value('install_command', 'command');
    const cli = value('binary', 'name');
    const version = value('package_version', 'version');
    if (
      installCommand === undefined ||
      cli === undefined ||
      version === undefined
    )
      continue;
    releases.set(`${installCommand} ${version}`, {
      cli,
      version,
      installCommand,
    });
  }
  return [...releases.values()];
}
