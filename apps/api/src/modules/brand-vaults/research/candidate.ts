import type {
  BrandAttemptKind,
  BrandAttribute,
  BrandEntityKind,
  BrandFactOrigin,
  BrandFactStatus,
  BrandResearchConfidence,
  CaptureRequestUrl,
  SimulationSurface,
} from '@agentrail/contracts';

import type { ResearchProviderName } from '../../../ports/brand-research.js';

/**
 * The shapes every research stage passes to the next: a reader or a model finds a
 * value about an entity, the run attaches the document it came from, the
 * verifier checks it and the decider turns it into writes. Nothing here does
 * I/O.
 */

/** Largest title or passage retained as a single wording, in UTF-16 units. */
export const MAX_WORDING_LENGTH = 1000;

/** An entity named the way the database stores it: a kind and a stable key. */
export interface EntityRef {
  readonly kind: BrandEntityKind;
  readonly key: string;
}

/**
 * One value a reader or a model found in one document: what it is about,
 * which attribute, the value (checked by the attribute's contract on write),
 * and for a link the entity it points at (`value_entity_id`).
 */
export interface Finding {
  readonly entity: EntityRef;
  readonly attribute: BrandAttribute;
  readonly value: Readonly<Record<string, unknown>>;
  readonly link: EntityRef | null;
}

/** A model's quote and whether code found it in the document. */
export interface Excerpt {
  readonly text: string;
  readonly located: boolean;
}

/**
 * Where a candidate came from: exactly one source, as one evidence row holds
 * (database design §5.6). A provider's value is evidence only through a page
 * it cited that was captured and read, so it carries that capture.
 */
export type CandidateSource =
  | {
      readonly kind: 'capture';
      readonly captureId: string;
      readonly url: string;
      readonly origin: Extract<
        BrandFactOrigin,
        'file' | 'registry' | 'page' | 'model'
      >;
      readonly excerpt: Excerpt | null;
    }
  | {
      readonly kind: 'private';
      readonly url: string;
      readonly sha256: string;
      readonly fetchedAt: string;
      readonly origin: Extract<BrandFactOrigin, 'file' | 'model'>;
      readonly excerpt: Excerpt | null;
    }
  | {
      readonly kind: 'research';
      readonly captureId: string;
      readonly url: string;
      readonly provider: ResearchProviderName;
      readonly confidence: BrandResearchConfidence | null;
      /** The sentence the checker found in the page. */
      readonly excerpt: Excerpt;
    }
  | { readonly kind: 'run'; readonly simulationRunId: string }
  /**
   * What an attempt reported: its id, and the
   * line of its report the value rests on, when the value quotes one.
   */
  | {
      readonly kind: 'attempt';
      readonly attemptId: string;
      readonly excerpt: Excerpt | null;
    };

/**
 * What an attempt was about: its kind, line, job and surface. A later
 * attempt of the same scope that had the chance to see a value and did not
 * state it retires the value.
 */
export interface AttemptCheckScope {
  readonly kind: BrandAttemptKind;
  readonly productKey: string | null;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
}

export interface Candidate extends Finding {
  readonly source: CandidateSource;
}

/** The URL a source was read from; a run and an attempt have none. */
export function sourceUrl(source: CandidateSource): string | null {
  return source.kind === 'run' || source.kind === 'attempt' ? null : source.url;
}

/** The origin an evidence row records for a source. */
export function sourceOrigin(source: CandidateSource): BrandFactOrigin {
  if (source.kind === 'research') return 'research';
  if (source.kind === 'run') return 'run';
  if (source.kind === 'attempt') return 'attempt';
  return source.origin;
}

/**
 * What a registry said about one package, from its registry JSON: the
 * verifier's link-back check reads the repository, never the homepage.
 */
export type PackageRecord =
  | {
      readonly key: string;
      readonly status: 'found';
      /** The package's `repository` URL, or null when it names none. */
      readonly repository: string | null;
      /** An MCP registry server name such as `example.mailer/mcp`, when listed. */
      readonly registryName: string | null;
    }
  | { readonly key: string; readonly status: 'not_found' }
  /** The registry couldn't be read: verification pending, never rejected. */
  | { readonly key: string; readonly status: 'unread' };

/** What an exact reader got from one document. */
export interface ReaderOutput {
  readonly findings: readonly Finding[];
  /** Documents this one points at, for the next capture round. */
  readonly urls: readonly CaptureRequestUrl[];
  readonly packages: readonly PackageRecord[];
  /**
   * MCP server URLs a card says are not the product (agentrail.co's
   * newsletter server): their tools are never read as its capabilities.
   */
  readonly notProductServers?: readonly string[];
}

/** A read document: its bytes as text, the URL asked for and where it ended. */
export interface ReadDocument {
  readonly url: string;
  readonly finalUrl: string;
  /** The kind discovery asked for it as (`homepage`, `openapi`, …). */
  readonly kind: string;
  readonly text: string;
  /** A public capture, or a file read through the workspace's GitHub connection. */
  readonly source: 'public' | 'private';
}

export interface CompanyContext {
  readonly name: string;
  /** The workspace's own registrable domain, `ledger.example.com`. */
  readonly domain: string;
}

/** A fact as the database holds it now, with its sources. */
export interface CurrentFact {
  readonly id: string;
  readonly entity: EntityRef;
  readonly attribute: BrandAttribute;
  readonly value: Readonly<Record<string, unknown>>;
  readonly link: EntityRef | null;
  readonly status: BrandFactStatus;
  /**
   * Set when a person added, edited or deleted it; research never changes
   * such a fact.
   */
  readonly statusChangedBy: string | null;
  readonly evidence: readonly CurrentEvidence[];
}

export interface CurrentEvidence {
  readonly origin: BrandFactOrigin;
  /** The public or private document's URL; null for a run, an attempt or a person. */
  readonly url: string | null;
  readonly captureId: string | null;
  readonly privateUrl: string | null;
  readonly privateSha256: string | null;
  readonly simulationRunId: string | null;
  /** The attempt the value was reported by, and what it was about. */
  readonly attemptId: string | null;
  readonly attemptScope: AttemptCheckScope | null;
  readonly provider: string | null;
  readonly confidence: BrandResearchConfidence | null;
  /** The line quoted from the document; null where none was. */
  readonly excerpt: string | null;
}

/**
 * One row per value (database design §2.3): the same entity, attribute,
 * value and link is the same fact. jsonb compares keys in any order, so the
 * value's keys are sorted here.
 */
export function factIdentity(finding: {
  readonly entity: EntityRef;
  readonly attribute: BrandAttribute;
  readonly value: Readonly<Record<string, unknown>>;
  readonly link: EntityRef | null;
}): string {
  return JSON.stringify([
    finding.entity.kind,
    finding.entity.key,
    finding.attribute,
    canonicalJson(finding.value),
    finding.link ? [finding.link.kind, finding.link.key] : null,
  ]);
}

/** The value with every object's keys sorted, as jsonb's text form is. */
export function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonicalJson((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

export function entityIdentity(entity: EntityRef): string {
  return `${entity.kind}:${entity.key}`;
}

// The key rule is shared with judging's main product (@agentrail/contracts).
export { slugKey } from '@agentrail/contracts';

/**
 * A surface's key from a URL: its host, and its path when the path scopes it
 * (`docs.github.com/copilot`). No scheme, no trailing slash. It writes stored
 * keys, so it keeps the rule they were written by: a `www.` stays (dropping
 * it would key a stored surface a second time; `siteKey` is for comparing
 * keys), and the host is the URL's own, so a templated OpenAPI server
 * (`https://{subdomain}.zendesk.com/api/v2`), which no DNS name check
 * passes, still keys its API.
 */
export function hostPathKey(url: string): string | null {
  const parsed = URL.parse(url);
  if (parsed === null) return null;
  const path = parsed.pathname.replace(/\/+$/u, '');
  return `${parsed.hostname.toLowerCase()}${path}`;
}

/**
 * Whether a package's name carries the company's own: its registrable
 * domain's first label (`mailer` in `mailer-cli`, `shopco` in `@shopco-sh/sdk`).
 * The company's pages install other companies' tools too: Buildrunner's Nx
 * caching guide runs `npx nx` and Mailer's docs `npx skills`, which made
 * `npm:nx` Buildrunner's CLI and `npm:skills` Mailer's (checkpoint 3).
 */
export function carriesCompanyName(
  name: string,
  company: CompanyContext,
): boolean {
  const label = company.domain.split('.')[0]?.toLowerCase();
  return label !== undefined && name.toLowerCase().includes(label);
}

/**
 * A package's name as `namedInOwnDocs` holds it, by its registry's own rule:
 * an npm name exactly (npm's names are case-sensitive: `Buildrunner` is not
 * `buildrunner`), any other registry's in lower case (PyPI's are not).
 */
export function ownDocsName(registry: string, name: string): string {
  return registry === 'npm' ? name : name.toLowerCase();
}
