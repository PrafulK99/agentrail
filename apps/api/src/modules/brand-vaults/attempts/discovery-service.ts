import type { BlobStore } from '@agentrail/blob-storage';
import {
  attemptReportEnvelope,
  jobReportSchema,
  type AttemptAccess,
  type BrandVaultSnapshot,
  type SimulationSurface,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import type { DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../../errors/index.js';
import type { CompanyContext, EntityRef } from '../research/candidate.js';
import {
  companyJobSurfaces,
  type KeyedSurface,
  type LineUnderstanding,
  type ListSource,
  type ProfileProduct,
} from '../research/lists.js';
import { findWorkspaceSite } from '../repository.js';
import { BrandVaultWorkspaceMissingError } from '../research/research-service.js';
import type { SnapshotReader } from '../snapshot-reader.js';
import {
  attemptCandidates,
  type WeighedAttempt,
} from './attempt-candidates.js';
import { readRecordText } from './attempt-record-store.js';
import type { AttemptScope } from './attempt-repository.js';
import {
  dueExplores,
  duePairs,
  pairKey,
  type DueExplore,
  type DuePair,
  type DueReads,
  type ExploreTarget,
} from './attempts-due.js';
import { insideDocuments, type InsideDocument } from './inside-documents.js';

/**
 * What the discovery function reads and weighs: what is due, what
 * the job lister is given from inside the product, and what the scoped
 * decide weighs. Every query filters on the workspace's org and id; secrets
 * read here (access, logins) are only tested for presence, never returned.
 */

/** One line the job lister is asked about with what was seen inside. */
export interface InsideLine {
  readonly product: ProfileProduct;
  /** The line's stored surfaces and the company's a job can be done on, by key. */
  readonly keyedSurfaces: readonly KeyedSurface[];
  readonly otherLines: readonly string[];
  readonly understanding: LineUnderstanding;
}

/** What one scoped decide weighs. */
export interface Weighing {
  readonly candidates: ReturnType<typeof attemptCandidates>['candidates'];
  readonly checked: readonly string[];
  /** Every row weighed, the ones that added nothing included. */
  readonly attemptIds: readonly string[];
}

export interface DiscoveryService {
  company(scope: AttemptScope): Promise<CompanyContext>;
  dueExplores(
    scope: AttemptScope,
    opened: readonly ExploreTarget[],
  ): Promise<DueExplore[]>;
  duePairs(
    scope: AttemptScope,
    input: Parameters<typeof duePairs>[2],
  ): Promise<DuePair[]>;
  /** Whether a job's surface has access (`attemptAccess` not `none`). */
  hasAccess(
    scope: AttemptScope,
    productKey: string,
    surface: SimulationSurface,
  ): Promise<boolean>;
  /**
   * The lines that explored web apps have documents for, with no document
   * text; `complete` is false when a document's line has no name to ask
   * the lister about, so its jobs cannot be restated this run.
   */
  insideLines(
    scope: AttemptScope,
    exploreIds: readonly string[],
  ): Promise<{ lines: InsideLine[]; complete: boolean }>;
  /**
   * One line's inside documents as the job lister's sources, labelled with
   * their kind; called inside the lister's step so their text never enters
   * run state.
   */
  insideSources(
    scope: AttemptScope,
    exploreIds: readonly string[],
    productKey: string,
  ): Promise<ListSource[]>;
  /** Some ended row with a result is not weighed yet. */
  hasUnweighed(scope: AttemptScope): Promise<boolean>;
  /**
   * `listedExplores`: the web-app explores whose every line the inside job
   * lister answered in this run; only those check their scope.
   */
  weigh(
    scope: AttemptScope,
    company: CompanyContext,
    listedExplores: readonly string[],
  ): Promise<Weighing>;
  /** The pairs among `attemptIds` that ended not made, signed out. */
  signedOut(
    scope: AttemptScope,
    attemptIds: readonly string[],
  ): Promise<string[]>;
}

const jobEnvelope = attemptReportEnvelope(jobReportSchema);

export function createDiscoveryService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** The simulations' record store, where attempt records are. */
  readonly records: BlobStore;
  readonly snapshots: SnapshotReader;
  readonly access: (
    scope: AttemptScope,
    productKey: string | null,
    surface: SimulationSurface,
  ) => Promise<AttemptAccess>;
  /** Our saved login for the line exists (keys' `readHandedLogin`). */
  readonly hasHandedLogin: (
    scope: AttemptScope,
    productKey: string | null,
  ) => Promise<boolean>;
  /** The asks piece's `attemptOrderFor`. */
  readonly attemptOrder: DueReads['attemptOrder'];
  readonly storedUnderstanding: (
    scope: AttemptScope,
    productKey: string,
  ) => Promise<LineUnderstanding>;
  readonly now?: () => Date;
}): DiscoveryService {
  const { database } = deps;
  const now = deps.now ?? (() => new Date());

  const snapshotOf = async (
    scope: AttemptScope,
  ): Promise<BrandVaultSnapshot | undefined> => {
    const versionId = await deps.snapshots.currentVersionId(scope);
    return versionId === undefined
      ? undefined
      : deps.snapshots.readVaultSnapshot(scope, versionId);
  };
  const publishedSnapshot = async (scope: AttemptScope) => {
    const snapshot = await snapshotOf(scope);
    // Discovery starts after research publishes.
    if (snapshot === undefined)
      throw new InvariantViolationError(
        'discovery read the brand record before its first version',
      );
    return snapshot;
  };

  /**
   * The due reads for one call: access is read once per line and surface,
   * since several pairs share a surface, and the record once, since every
   * website pair reads it.
   */
  const dueReads = (): DueReads => {
    const accessSeen = new Map<string, Promise<AttemptAccess>>();
    let snapshotSeen: Promise<BrandVaultSnapshot | undefined> | undefined;
    return {
      database,
      snapshot: (scope) => (snapshotSeen ??= snapshotOf(scope)),
      access: (scope, productKey, surface) => {
        const key = `${productKey ?? '-'}:${surface}`;
        const known = accessSeen.get(key);
        if (known !== undefined) return known;
        const read = deps.access(scope, productKey, surface);
        accessSeen.set(key, read);
        return read;
      },
      hasHandedLogin: deps.hasHandedLogin,
      attemptOrder: deps.attemptOrder,
      now,
    };
  };

  const company = async (scope: AttemptScope): Promise<CompanyContext> => {
    const site = await findWorkspaceSite(database, scope);
    if (site?.website_url == null || site.normalized_domain === null)
      throw new BrandVaultWorkspaceMissingError(
        'Discovery failed: the workspace is deleted, its organization is disabled, or it has no website',
      );
    return {
      name: site.name,
      domain:
        registrableDomain(site.website_url, { privateSuffixes: true }) ??
        site.normalized_domain,
    };
  };

  const documentsOf = (scope: AttemptScope, exploreIds: readonly string[]) =>
    insideDocuments(
      { database, company, snapshot: publishedSnapshot },
      scope,
      exploreIds,
    );

  /** The ended rows with a result that no scoped decide has weighed. */
  const unweighed = (scope: AttemptScope) =>
    database
      .selectFrom('brand_attempts')
      .select([
        'id',
        'kind',
        'product_key',
        'capability_key',
        'surface',
        'result',
        'ended_at',
        'report',
      ])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('ended_at', 'is not', null)
      .where('result', 'is not', null)
      .where('research_run_id', 'is', null)
      .execute();

  /** `POST /emails`: the method and path of the network line a done web-app job's outcome cites. */
  async function outcomeRequest(
    attemptId: string,
    report: unknown,
  ): Promise<string | undefined> {
    const outcome = jobEnvelope.parse(report).agent?.outcome;
    if (outcome?.event.file !== 'network') return undefined;
    const text = await readRecordText(deps.records, attemptId, 'network.jsonl');
    for (const line of (text ?? '').split('\n')) {
      if (line.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        // A torn last line, written as the agent was stopped, holds nothing.
        if (error instanceof SyntaxError) continue;
        throw error;
      }
      const parsed = networkLine(value);
      if (parsed?.seq !== outcome.event.seq) continue;
      return URL.canParse(parsed.url)
        ? `${parsed.method.toUpperCase()} ${new URL(parsed.url).pathname}`
        : undefined;
    }
    return undefined;
  }

  /** The surfaces keys and getting in saved credentials on, by entity id. */
  async function savedSurfaces(
    scope: AttemptScope,
    ids: readonly string[],
  ): Promise<Map<string, EntityRef>> {
    if (ids.length === 0) return new Map();
    const rows = await database
      .selectFrom('brand_entities')
      .select(['id', 'kind', 'key'])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('id', 'in', ids)
      .execute();
    return new Map(
      rows.map((row) => [row.id, { kind: row.kind, key: row.key }]),
    );
  }

  return {
    company,

    dueExplores: (scope, opened) => dueExplores(dueReads(), scope, opened),

    duePairs: (scope, input) => duePairs(dueReads(), scope, input),

    async hasAccess(scope, productKey, surface) {
      // The public website needs none: anyone can open it.
      if (surface === 'website') return true;
      return (await deps.access(scope, productKey, surface)) !== 'none';
    },

    async insideLines(scope, exploreIds) {
      const documents = await documentsOf(scope, exploreIds);
      if (documents.size === 0) return { lines: [], complete: true };
      const snapshot = await publishedSnapshot(scope);
      const named = snapshot.products.flatMap((product) => {
        const name = product.facts.name?.[0]?.value.text;
        return name === undefined ? [] : [{ product, name }];
      });
      const lines = await Promise.all(
        named
          .filter(({ product }) => documents.has(product.key))
          .map(async ({ product, name }) => ({
            product: { key: product.key, name, line: null, surfaces: [] },
            // The line's surfaces and the company's, by the key research
            // stored each under (`npm:mailer` is no address).
            keyedSurfaces: [
              ...product.surfaces.map(({ kind, key }) => ({ kind, key })),
              ...companyJobSurfaces(
                snapshot.company.surfaces.map(({ kind, key }) => ({
                  kind,
                  key,
                })),
              ),
            ],
            otherLines: named
              .filter((other) => other.product.key !== product.key)
              .map((other) => other.name),
            understanding: await deps.storedUnderstanding(scope, product.key),
          })),
      );
      return {
        lines,
        complete: [...documents.keys()].every((key) =>
          lines.some(({ product }) => product.key === key),
        ),
      };
    },

    async insideSources(scope, exploreIds, productKey) {
      const documents = await documentsOf(scope, exploreIds);
      return (documents.get(productKey) ?? []).map((document) =>
        listSourceOf(document),
      );
    },

    async hasUnweighed(scope) {
      const row = await database
        .selectFrom('brand_attempts')
        .select('id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('ended_at', 'is not', null)
        .where('result', 'is not', null)
        .where('research_run_id', 'is', null)
        .limit(1)
        .executeTakeFirst();
      return row !== undefined;
    },

    async weigh(scope, companyContext, listedExplores) {
      const rows = await unweighed(scope);
      if (rows.length === 0)
        return { candidates: [], checked: [], attemptIds: [] };
      const snapshot = await publishedSnapshot(scope);
      const attempts: WeighedAttempt[] = rows.map((row) => {
        // The query keeps only ended rows with a result.
        if (row.result === null || row.ended_at === null)
          throw new InvariantViolationError(
            `attempt ${row.id} was weighed before it ended with a result`,
          );
        return {
          id: row.id,
          kind: row.kind,
          productKey: row.product_key,
          capabilityKey: row.capability_key,
          surface: row.surface,
          result: row.result,
          endedAt: row.ended_at.toISOString(),
          report: row.report,
        };
      });
      const savedIds = attempts.flatMap((attempt) =>
        attempt.kind === 'keys' || attempt.kind === 'getting_in'
          ? savedIdsOf(attempt.report)
          : [],
      );
      const doneOnWeb = attempts.filter(
        (attempt) =>
          attempt.kind === 'job' &&
          attempt.surface === 'web_app' &&
          attempt.result === 'done',
      );
      const [surfaces, requests] = await Promise.all([
        savedSurfaces(scope, savedIds),
        Promise.all(
          doneOnWeb.map(
            async (attempt) =>
              [
                attempt.id,
                await outcomeRequest(attempt.id, attempt.report),
              ] as const,
          ),
        ),
      ]);
      const found = attemptCandidates({
        attempts,
        snapshot,
        company: companyContext,
        savedSurfaces: surfaces,
        listedExplores: new Set(listedExplores),
        outcomeRequests: new Map(
          requests.flatMap(([id, request]) =>
            request === undefined ? [] : [[id, request] as const],
          ),
        ),
      });
      return { ...found, attemptIds: attempts.map(({ id }) => id) };
    },

    async signedOut(scope, attemptIds) {
      if (attemptIds.length === 0) return [];
      const rows = await database
        .selectFrom('brand_attempts')
        .select(['kind', 'product_key', 'capability_key', 'surface', 'report'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('id', 'in', attemptIds)
        .where('kind', '=', 'job')
        .where('result', '=', 'not_made')
        // A website attempt is signed out by design: its signed_out is a job
        // that needs an account, never a login to renew.
        .where('surface', '!=', 'website')
        .execute();
      return rows.flatMap((row) => {
        if (
          row.product_key === null ||
          row.capability_key === null ||
          row.surface === null ||
          jobEnvelope.parse(row.report).agent?.notMadeReason !== 'signed_out'
        )
          return [];
        return [
          pairKey({
            productKey: row.product_key,
            capabilityKey: row.capability_key,
            surface: row.surface,
          }),
        ];
      });
    },
  };
}

/** An inside document as a job-lister source: its kind is its label (PR #814). */
export function listSourceOf(document: InsideDocument): ListSource {
  const url = `https://${document.source}`;
  return {
    url,
    finalUrl: url,
    label: document.kind,
    text: document.text,
    source: { kind: 'attempt', attemptId: document.attemptId, excerpt: null },
  };
}

/** The entity ids a report's recorder part saved credentials for. */
function savedIdsOf(report: unknown): string[] {
  if (typeof report !== 'object' || report === null || !('saved' in report))
    return [];
  const { saved } = report;
  return Array.isArray(saved)
    ? saved.flatMap((entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'surfaceEntityId' in entry &&
        typeof entry.surfaceEntityId === 'string'
          ? [entry.surfaceEntityId]
          : [],
      )
    : [];
}

/** A network line's seq, method and URL, as the recorder writes them. */
function networkLine(
  value: unknown,
): { seq: number; method: string; url: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { seq, event } = value as { seq?: unknown; event?: unknown };
  if (typeof seq !== 'number' || typeof event !== 'object' || event === null)
    return undefined;
  const request = (event as { request?: unknown }).request;
  if (typeof request !== 'object' || request === null) return undefined;
  const { method, url } = request as { method?: unknown; url?: unknown };
  return typeof method === 'string' && typeof url === 'string'
    ? { seq, method, url }
    : undefined;
}
