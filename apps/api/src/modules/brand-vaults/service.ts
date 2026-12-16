import {
  BRAND_SURFACE_KINDS,
  attributeValueSchemas,
  brandAttributeSchema,
  brandVaultFactSchema,
  captureResultsSchema,
  researchRunSourcesSchema,
  type BrandEntityKind,
  type BrandVaultCompetitorCreateRequest,
  type BrandVaultCompetitorCreateResponse,
  type BrandVaultFact,
  type BrandAttribute,
  type BrandVaultFactCreateRequest,
  type BrandVaultFactEditRequest,
  type BrandVaultFactSourcesResponse,
  type BrandVaultResearchResponse,
  type BrandVaultResponse,
  type BrandVaultVersionResponse,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
  OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  ConflictError,
  InvariantViolationError,
  isPostgreSqlError,
  recordNotFound,
  ValidationError,
} from '../../errors/index.js';
import {
  countResearchRequestsThisMonth,
  deleteFactByPerson,
  ensureEntities,
  findCurrentVersionId,
  findDefaultCompanyEntity,
  findDeletedFact,
  findVersion,
  findEntity,
  findFact,
  findFactSourceUrls,
  findNewestFullRunDocuments,
  findNewestRun,
  findPlanTier,
  hasLiveCompetesWithFact,
  hasLiveFact,
  hasLiveValue,
  insertPersonFact,
  lockFreeResearchAllowance,
  listFactSources,
  listPageEntities,
  listCompetitorFacts,
  listPageFacts,
  lockEntity,
  lockLiveFact,
  lockLiveFactsTouchingEntity,
  restoreDeletedFact,
  type PageFactRow,
  type Scope,
  type ResearchRunRow,
} from './repository.js';
import { entityIdentity } from './research/candidate.js';
import { unreadableSources } from './source-report.js';
import { competitorsGivingWay } from './snapshot.js';
import type { SnapshotReader } from './snapshot-reader.js';
import { UNSHOWN_ATTRIBUTES, versionView } from './version-view.js';
import {
  RESEARCH_REQUESTED,
  type ResearchRequestedPublisher,
} from './version-events.js';

/**
 * The Brand Vault page: what a
 * member reads, and an Admin's added, edited and deleted facts. Facts are
 * live or deleted (decided 2026-11-07). Every status change goes through
 * `buildStatusChange` with an audit event; every fact change commits, then
 * asks for a `person` research run, which publishes a version when the vault
 * changed.
 */

/**
 * A research request that could not be sent after a change committed. The
 * change stands; the next run publishes it.
 */
export class ResearchRequestNotSentError extends Error {
  override readonly name = 'ResearchRequestNotSentError';
}

const FACT_RESOURCE = 'brand_fact';
const FACT_ADDED = 'brand_fact.added';
const FACT_DELETED = 'brand_fact.deleted';
const RESEARCH_RESOURCE = 'brand_vault_research';
const RESEARCH_REQUESTED_BY_ADMIN = 'brand_vault_research.requested';

/** Admin research runs a Free organization may ask for each calendar month (UTC), across its workspaces. */
export const FREE_MONTHLY_RESEARCH_REQUESTS = 1;

/** An Admin's research request: sent, unavailable, or over the Free allowance. */
export type ResearchRequestOutcome =
  | { readonly kind: 'requested' }
  | { readonly kind: 'unavailable' }
  | {
      readonly kind: 'free_allowance_exhausted';
      readonly limit: number;
      /** When the next calendar month starts, ISO 8601 UTC. */
      readonly resetsAt: string;
    };

function factView(row: PageFactRow): BrandVaultFact {
  return brandVaultFactSchema.parse({
    id: row.id,
    entityId: row.entity_id,
    attribute: row.attribute,
    value: row.value,
    linkedEntityId: row.value_entity_id,
  });
}

/**
 * A value as its attribute's contract accepts it.
 */
function checkedValue(
  attribute: BrandAttribute,
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const parsed = attributeValueSchemas[attribute].safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(`This value is not a valid ${attribute}.`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> {
  if (isPlainRecord(value)) return value;
  throw new InvariantViolationError(
    'A Brand Vault fact value is not an object.',
  );
}

function isPlainRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFactValueConflict(error: unknown): boolean {
  return (
    isPostgreSqlError(error) &&
    error.code === '23505' &&
    error.constraint === 'brand_facts_value_unique'
  );
}

/**
 * One live fact follows a competitor onto its corrected domain. A row the
 * destination already holds as deleted is restored: the unique index keeps
 * that row, and inserting a second one would be refused.
 */
async function moveFactOnto(
  tx: DatabaseExecutor,
  audits: AuditWriter,
  input: {
    scope: Scope;
    admin: OrganizationAdminContext;
    fact: PageFactRow;
    fromId: string;
    toId: string;
    now: Date;
  },
): Promise<void> {
  const { scope, admin, fact, fromId, toId, now } = input;
  const entityId = fact.entity_id === fromId ? toId : fact.entity_id;
  const linkedEntityId =
    fact.value_entity_id === fromId ? toId : fact.value_entity_id;
  if (linkedEntityId === entityId)
    throw new InvariantViolationError(
      'A Brand Vault fact cannot link its own entity.',
    );
  const attribute = brandAttributeSchema.parse(fact.attribute);
  const value = checkedValue(attribute, recordValue(fact.value));
  const write = { ...scope, entityId, attribute, value, linkedEntityId };
  const deleted = await findDeletedFact(tx, write);
  let added: { id: string } | undefined;
  if (deleted)
    added = await restoreDeletedFact(tx, {
      ...scope,
      factId: deleted.id,
      userId: admin.userId,
      now,
    });
  else
    try {
      added = await insertPersonFact(tx, {
        ...write,
        userId: admin.userId,
        now,
      });
    } catch (error: unknown) {
      if (!isFactValueConflict(error)) throw error;
    }
  if (!added)
    throw new ConflictError('The Brand Vault already has this value.');
  if (
    !(await deleteFactByPerson(tx, {
      ...scope,
      factId: fact.id,
      userId: admin.userId,
      now,
    }))
  )
    throw recordNotFound('fact');
  for (const [action, resourceId] of [
    [FACT_DELETED, fact.id],
    [FACT_ADDED, added.id],
  ] as const)
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    await audits.append(tx, {
      orgId: scope.orgId,
      attribution: admin.attribution,
      action,
      resourceType: FACT_RESOURCE,
      resourceId,
      metadata: { workspaceId: scope.workspaceId },
      correlationId: null,
    });
}

/** Where a research run is: still running, finished, or failed with its cause. */
export function researchRunStatus(
  run: Pick<ResearchRunRow, 'ended_at' | 'failure_cause'>,
): 'running' | 'finished' | 'failed' {
  if (run.ended_at === null) return 'running';
  return run.failure_cause === null ? 'finished' : 'failed';
}

/**
 * What the newest full run could not read, as the page and Recommendations
 * say it: fixed sentences, one per reason.
 */
export async function readUnreadableSources(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<string[]> {
  const documents = await findNewestFullRunDocuments(executor, scope);
  if (!documents) return [];
  return unreadableSources({
    results: captureResultsSchema.parse(documents.results),
    sources: researchRunSourcesSchema.parse(documents.sources),
  });
}

/**
 * Each fact's source document addresses, for Recommendations' truth check. A fact with no document (a
 * person's fact, a run) has no address.
 */
export async function readFactSourceUrls(
  executor: DatabaseExecutor,
  scope: Scope,
  factIds: readonly string[],
): Promise<Map<string, string[]>> {
  const rows = await findFactSourceUrls(executor, scope, factIds);
  const urls = new Map<string, string[]>();
  for (const row of rows) {
    if (row.url === null) continue;
    urls.set(row.fact_id, [...(urls.get(row.fact_id) ?? []), row.url]);
  }
  return urls;
}

/**
 * Each fact's sources with the excerpt research located there: what an
 * edit's checks look for a cited value in.
 */
export async function readFactEvidence(
  executor: DatabaseExecutor,
  scope: Scope,
  factIds: readonly string[],
): Promise<Map<string, { url: string; excerpt: string | null }[]>> {
  const rows = await findFactSourceUrls(executor, scope, factIds);
  const evidence = new Map<string, { url: string; excerpt: string | null }[]>();
  for (const row of rows) {
    if (row.url === null) continue;
    evidence.set(row.fact_id, [
      ...(evidence.get(row.fact_id) ?? []),
      { url: row.url, excerpt: row.excerpt },
    ]);
  }
  return evidence;
}

export interface BrandVaultService {
  get(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<BrandVaultResponse>;
  sources(
    context: OrganizationAccessContext,
    params: { workspaceId: string; factId: string },
  ): Promise<BrandVaultFactSourcesResponse>;
  /** A published version, for the agent tool; the page has no versions. */
  version(
    context: OrganizationAccessContext,
    params: { workspaceId: string; versionId: string },
  ): Promise<BrandVaultVersionResponse>;
  research(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<BrandVaultResearchResponse>;
  addFact(
    context: OrganizationAdminContext,
    workspaceId: string,
    input: BrandVaultFactCreateRequest,
  ): Promise<BrandVaultFact>;
  /** The new value replaces the fact: a new live fact, the old one deleted. */
  editFact(
    context: OrganizationAdminContext,
    params: { workspaceId: string; factId: string },
    input: BrandVaultFactEditRequest,
  ): Promise<BrandVaultFact>;
  deleteFact(
    context: OrganizationAdminContext,
    params: { workspaceId: string; factId: string },
  ): Promise<void>;
  /**
   * Adds a competitor by name and website, linked to the company or a product
   * line. Publishes a new snapshot without running background research.
   */
  addCompetitor(
    context: OrganizationAdminContext,
    workspaceId: string,
    input: BrandVaultCompetitorCreateRequest,
  ): Promise<BrandVaultCompetitorCreateResponse>;
  /**
   * A competitor's website. The entity key is never rewritten: the facts move
   * onto the competitor for the corrected domain.
   */
  changeCompetitorDomain(
    context: OrganizationAdminContext,
    params: { workspaceId: string; entityId: string },
    input: { domain: string },
  ): Promise<{ id: string; domain: string }>;
  /**
   * Asks for a full research run. A Free organization has a monthly
   * allowance, counted and recorded while its allowance's advisory lock is
   * held; past it, nothing is sent.
   */
  requestResearch(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<ResearchRequestOutcome>;
}

export function createBrandVaultService(input: {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  database: DatabaseRuntime['db'];
  snapshots: SnapshotReader | undefined;
  /** Asks for research after a change commits, and for an Admin's re-run. */
  research: ResearchRequestedPublisher | undefined;
  /** Logs and reports a failure without changing the request's outcome. */
  reportFailure: (error: Error) => void;
  accessContext?: AccessContextService;
  audits?: AuditWriter;
  now?: () => Date;
}): BrandVaultService {
  const {
    database,
    research,
    reportFailure,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  async function scopeOf(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<Scope> {
    const workspace = await accessContext.requireWorkspace(
      database,
      context,
      workspaceId,
    );
    return { orgId: workspace.orgId, workspaceId: workspace.workspaceId };
  }

  // Access is re-resolved inside the transaction: a membership revoked after
  // the route guard ran must not still carry write authority.
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const freshOrganization =
      await accessContext.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      );
    const admin = accessContext.requireAdmin(freshOrganization);
    const workspace = await accessContext.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { admin, scope: { orgId: admin.orgId, workspaceId: workspace.id } };
  }

  /** After the commit, never inside it; a send that fails leaves the change standing. */
  async function requestPersonRun(scope: Scope): Promise<void> {
    if (!research) return;
    try {
      await research.publish({
        name: RESEARCH_REQUESTED,
        data: { schemaVersion: 1, ...scope, trigger: 'person' },
      });
    } catch (error: unknown) {
      reportFailure(
        new ResearchRequestNotSentError(
          'a Brand Vault change could not ask for a research run',
          { cause: error },
        ),
      );
    }
  }

  const SURFACE_KINDS: ReadonlySet<string> = new Set(BRAND_SURFACE_KINDS);
  const BELONGS_TO_OWNERS: ReadonlySet<BrandEntityKind> = new Set([
    'company',
    'product',
    'competitor',
  ]);

  /**
   * The linked entity, which must be the workspace's own, not the fact's
   * own entity (the database refuses a fact linking its own entity), and
   * valid for the attribute so snapshot placement does not drop the entity.
   */
  async function requireLinkedEntity(
    tx: DatabaseExecutor,
    scope: Scope,
    link: {
      entity: { readonly id: string; readonly kind: BrandEntityKind };
      attribute: BrandAttribute;
      linkedEntityId: string | undefined;
    },
  ): Promise<string | null> {
    const { entity, attribute, linkedEntityId } = link;
    if (linkedEntityId === undefined) {
      if (attribute === 'belongs_to' || attribute === 'competes_with')
        throw new ValidationError(
          `A ${attribute} fact must name a linked entity.`,
        );
      return null;
    }
    if (linkedEntityId === entity.id)
      throw new ValidationError('A fact cannot link its own entity.');
    const target = await findEntity(tx, { ...scope, entityId: linkedEntityId });
    if (!target) throw recordNotFound('linked entity');
    if (attribute === 'belongs_to') {
      if (!BELONGS_TO_OWNERS.has(target.kind))
        throw new ValidationError(
          'A belongs_to fact must link a company, product, or competitor.',
        );
      if (target.kind === 'competitor') {
        if (!SURFACE_KINDS.has(entity.kind))
          throw new ValidationError(
            'Only surfaces can belong to a competitor.',
          );
        if (
          !(await hasLiveCompetesWithFact(tx, {
            ...scope,
            entityId: target.id,
          }))
        )
          throw new ValidationError(
            'A surface can only belong to an active competitor.',
          );
      }
    }
    if (attribute === 'competes_with' && !BELONGS_TO_OWNERS.has(target.kind))
      throw new ValidationError(
        'A competes_with fact must link a company, product, or competitor.',
      );
    return target.id;
  }

  return {
    async get(context, workspaceId) {
      const scope = await scopeOf(context, workspaceId);
      const [entities, facts, versionId, competitors] = await Promise.all([
        listPageEntities(database, scope),
        listPageFacts(database, scope),
        findCurrentVersionId(database, scope),
        listCompetitorFacts(database, scope),
      ]);
      // One competitor per site, as the snapshot shows them: a competitor
      // that gives way is left out with what belongs only to it.
      const givingWay = competitorsGivingWay(competitors);
      const hidden = new Set(
        entities
          .filter(
            ({ kind, key }) => kind === 'competitor' && givingWay.has(key),
          )
          .map(({ id }) => id),
      );
      const owners = new Map<string, string[]>();
      for (const row of facts) {
        if (row.attribute !== 'belongs_to' || row.value_entity_id === null)
          continue;
        const list = owners.get(row.entity_id) ?? [];
        list.push(row.value_entity_id);
        owners.set(row.entity_id, list);
      }
      const shown = (id: string) => {
        const linked = owners.get(id) ?? [];
        return (
          !hidden.has(id) &&
          (linked.length === 0 || linked.some((owner) => !hidden.has(owner)))
        );
      };
      const byEntity = new Map<string, BrandVaultFact[]>();
      // Situations, the job links and wordings stay off the page until a
      // screen decides how they look.
      for (const row of facts) {
        if (UNSHOWN_ATTRIBUTES.has(row.attribute)) continue;
        const list = byEntity.get(row.entity_id) ?? [];
        list.push(factView(row));
        byEntity.set(row.entity_id, list);
      }
      return {
        versionId: versionId ?? null,
        entities: entities
          .filter(({ id, kind }) => kind !== 'situation' && shown(id))
          .map((entity) => ({
            id: entity.id,
            kind: entity.kind,
            domain: entity.kind === 'competitor' ? entity.key : null,
            facts: byEntity.get(entity.id) ?? [],
          })),
      };
    },

    async sources(context, params) {
      const scope = await scopeOf(context, params.workspaceId);
      if (!(await findFact(database, { ...scope, factId: params.factId })))
        throw recordNotFound('fact');
      const rows = await listFactSources(database, {
        ...scope,
        factId: params.factId,
      });
      return {
        items: rows.map((row) => {
          const readAt = row.capture_fetched_at ?? row.private_fetched_at;
          return {
            origin: row.origin,
            url: row.capture_url ?? row.private_url,
            readAt: readAt?.toISOString() ?? null,
            excerpt: row.excerpt,
            simulationRunId: row.simulation_run_id,
          };
        }),
      };
    },

    async version(context, params) {
      const scope = await scopeOf(context, params.workspaceId);
      const version = await findVersion(database, scope, params.versionId);
      if (!version) throw recordNotFound('Brand Vault version');
      if (!input.snapshots) {
        throw new InvariantViolationError(
          'Reading a Brand Vault version requires its snapshot store.',
        );
      }
      const snapshot = await input.snapshots.readVaultSnapshot(
        scope,
        version.id,
      );
      return versionView(snapshot);
    },

    async research(context, workspaceId) {
      const scope = await scopeOf(context, workspaceId);
      const [run, couldNotRead] = await Promise.all([
        findNewestRun(database, scope),
        readUnreadableSources(database, scope),
      ]);
      return {
        newestRun: run
          ? {
              id: run.id,
              status: researchRunStatus(run),
              failureCause: run.failure_cause,
            }
          : null,
        couldNotRead,
      };
    },

    async addFact(context, workspaceId, request) {
      const value = checkedValue(request.attribute, request.value);
      const changedAt = now();
      const { fact, scope } = await database
        .transaction()
        .execute(async (tx) => {
          const { admin, scope } = await lockedScope(tx, context, workspaceId);
          const entity = await findEntity(tx, {
            ...scope,
            entityId: request.entityId,
          });
          if (!entity) throw recordNotFound('entity');
          const linkedEntityId = await requireLinkedEntity(tx, scope, {
            entity,
            attribute: request.attribute,
            linkedEntityId: request.linkedEntityId,
          });
          const write = {
            ...scope,
            entityId: request.entityId,
            attribute: request.attribute,
            value,
            linkedEntityId,
          };
          if (await hasLiveValue(tx, write))
            throw new ConflictError('The Brand Vault already has this value.');
          const row = await insertPersonFact(tx, {
            ...write,
            userId: admin.userId,
            now: changedAt,
          });
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: admin.attribution,
            action: FACT_ADDED,
            resourceType: FACT_RESOURCE,
            resourceId: row.id,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          });
          return { fact: row, scope };
        });
      if (fact.attribute === 'belongs_to') await input.wakeRunner?.();
      await requestPersonRun(scope);
      return factView(fact);
    },

    async editFact(context, params, request) {
      const changedAt = now();
      const { fact, scope } = await database
        .transaction()
        .execute(async (tx) => {
          const { admin, scope } = await lockedScope(
            tx,
            context,
            params.workspaceId,
          );
          const current = await lockLiveFact(tx, {
            ...scope,
            factId: params.factId,
          });
          if (!current) throw recordNotFound('fact');
          const value = checkedValue(current.attribute, request.value);
          const entity = await findEntity(tx, {
            ...scope,
            entityId: current.entity_id,
          });
          if (!entity) throw recordNotFound('entity');
          const linkedEntityId = await requireLinkedEntity(tx, scope, {
            entity,
            attribute: current.attribute,
            linkedEntityId: request.linkedEntityId,
          });
          const write = {
            ...scope,
            entityId: current.entity_id,
            attribute: current.attribute,
            value,
            linkedEntityId,
          };
          if (await hasLiveValue(tx, write))
            throw new ConflictError('The Brand Vault already has this value.');
          // The row is locked and was read live.
          if (
            !(await deleteFactByPerson(tx, {
              ...scope,
              factId: current.id,
              userId: admin.userId,
              now: changedAt,
            }))
          )
            throw recordNotFound('fact');
          const added = await insertPersonFact(tx, {
            ...write,
            userId: admin.userId,
            now: changedAt,
          });
          for (const [action, resourceId] of [
            [FACT_DELETED, current.id],
            [FACT_ADDED, added.id],
          ] as const)
            // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
            await audits.append(tx, {
              orgId: scope.orgId,
              attribution: admin.attribution,
              action,
              resourceType: FACT_RESOURCE,
              resourceId,
              metadata: { workspaceId: scope.workspaceId },
              correlationId: null,
            });
          return { fact: added, scope };
        });
      if (fact.attribute === 'belongs_to') await input.wakeRunner?.();
      await requestPersonRun(scope);
      return factView(fact);
    },

    async deleteFact(context, params) {
      const changedAt = now();
      const { scope, attribute } = await database
        .transaction()
        .execute(async (tx) => {
          const { admin, scope } = await lockedScope(
            tx,
            context,
            params.workspaceId,
          );
          const deleted = await deleteFactByPerson(tx, {
            ...scope,
            factId: params.factId,
            userId: admin.userId,
            now: changedAt,
          });
          if (!deleted) throw recordNotFound('fact');
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: admin.attribution,
            action: FACT_DELETED,
            resourceType: FACT_RESOURCE,
            resourceId: deleted.id,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          });
          return { scope, attribute: deleted.attribute };
        });
      if (attribute === 'belongs_to') await input.wakeRunner?.();
      await requestPersonRun(scope);
    },

    async addCompetitor(context, workspaceId, request) {
      const domain = registrableDomain(request.domain, {
        privateSuffixes: true,
      });
      if (domain === null)
        throw new ValidationError(
          "Enter the competitor's website, such as dockyard.example.",
        );
      const nameValue = checkedValue('name', { text: request.name });
      const competesValue = checkedValue('competes_with', {
        why: request.why ?? '',
      });
      const changedAt = now();
      const { result, scope } = await database
        .transaction()
        .execute(async (tx) => {
          const { admin, scope } = await lockedScope(tx, context, workspaceId);
          const target =
            request.competesWithEntityId !== undefined
              ? await findEntity(tx, {
                  ...scope,
                  entityId: request.competesWithEntityId,
                })
              : await findDefaultCompanyEntity(tx, scope);
          if (!target) {
            if (request.competesWithEntityId !== undefined)
              throw recordNotFound('linked entity');
            throw new ValidationError(
              'Add a company or product to the Brand Vault before adding a competitor.',
            );
          }
          if (target.kind !== 'company' && target.kind !== 'product')
            throw new ValidationError(
              'A competitor must compete with the company or a product.',
            );
          const entities = await ensureEntities(tx, {
            ...scope,
            entities: [{ kind: 'competitor', key: domain }],
            now: changedAt,
          });
          const competitorId = entities.get(
            entityIdentity({ kind: 'competitor', key: domain }),
          );
          if (competitorId === undefined)
            throw new InvariantViolationError('The competitor was not stored.');
          await lockEntity(tx, { ...scope, entityId: competitorId });
          if (await hasLiveFact(tx, { ...scope, entityId: competitorId }))
            throw new ConflictError('A competitor already uses this website.');
          const writes = [
            {
              ...scope,
              entityId: competitorId,
              attribute: 'name' as const,
              value: nameValue,
              linkedEntityId: null,
            },
            {
              ...scope,
              entityId: competitorId,
              attribute: 'competes_with' as const,
              value: competesValue,
              linkedEntityId: target.id,
            },
          ];
          for (const write of writes) {
            // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
            const deleted = await findDeletedFact(tx, write);
            let added: { id: string } | undefined;
            if (deleted)
              // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
              added = await restoreDeletedFact(tx, {
                ...scope,
                factId: deleted.id,
                userId: admin.userId,
                now: changedAt,
              });
            else
              try {
                // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
                added = await insertPersonFact(tx, {
                  ...write,
                  userId: admin.userId,
                  now: changedAt,
                });
              } catch (error: unknown) {
                if (!isFactValueConflict(error)) throw error;
              }
            if (!added)
              throw new ConflictError(
                'The Brand Vault already has this value.',
              );
            // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
            await audits.append(tx, {
              orgId: scope.orgId,
              attribution: admin.attribution,
              action: FACT_ADDED,
              resourceType: FACT_RESOURCE,
              resourceId: added.id,
              metadata: { workspaceId: scope.workspaceId },
              correlationId: null,
            });
          }
          return {
            result: {
              id: competitorId,
              name: request.name,
              domain,
              competesWithEntityId: target.id,
            },
            scope,
          };
        });
      await requestPersonRun(scope);
      return result;
    },

    async changeCompetitorDomain(context, params, request) {
      const changedAt = now();
      const { result, scope, changed } = await database
        .transaction()
        .execute(async (tx) => {
          const { admin, scope } = await lockedScope(
            tx,
            context,
            params.workspaceId,
          );
          const current = await lockEntity(tx, {
            ...scope,
            entityId: params.entityId,
          });
          if (!current) throw recordNotFound('entity');
          if (current.kind !== 'competitor')
            throw new ValidationError(
              "Only a competitor's website can be changed.",
            );
          const domain = registrableDomain(request.domain, {
            privateSuffixes: true,
          });
          if (domain === null)
            throw new ValidationError(
              "Enter the competitor's website, such as dockyard.example.",
            );
          if (domain === current.key)
            return {
              result: { id: current.id, domain },
              scope,
              changed: false,
            };
          const entities = await ensureEntities(tx, {
            ...scope,
            entities: [{ kind: 'competitor', key: domain }],
            now: changedAt,
          });
          const destinationId = entities.get(
            entityIdentity({ kind: 'competitor', key: domain }),
          );
          if (destinationId === undefined)
            throw new InvariantViolationError(
              'The competitor for the corrected website was not stored.',
            );
          if (
            destinationId !== current.id &&
            (await hasLiveFact(tx, { ...scope, entityId: destinationId }))
          )
            throw new ConflictError('A competitor already uses this website.');
          const facts = await lockLiveFactsTouchingEntity(tx, {
            ...scope,
            entityId: current.id,
          });
          for (const fact of facts)
            // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
            await moveFactOnto(tx, audits, {
              scope,
              admin,
              fact,
              fromId: current.id,
              toId: destinationId,
              now: changedAt,
            });
          return {
            result: { id: destinationId, domain },
            scope,
            changed: true,
          };
        });
      if (changed) await requestPersonRun(scope);
      return result;
    },

    async requestResearch(context, workspaceId) {
      const decided = await database.transaction().execute(async (tx) => {
        const { admin, scope } = await lockedScope(tx, context, workspaceId);
        if (!research) return { kind: 'unavailable' } as const;
        if ((await findPlanTier(tx, scope.orgId)) === 'free') {
          // lockedScope takes only share locks, so without this two requests
          // at once would both count none used and both be sent. The lock is
          // held until commit, after this request's audit event is written.
          await lockFreeResearchAllowance(tx, scope.orgId);
          const month = await countResearchRequestsThisMonth(tx, {
            orgId: scope.orgId,
            action: RESEARCH_REQUESTED_BY_ADMIN,
          });
          if (month.used >= FREE_MONTHLY_RESEARCH_REQUESTS)
            return {
              kind: 'free_allowance_exhausted',
              limit: FREE_MONTHLY_RESEARCH_REQUESTS,
              resetsAt: month.nextMonthStartsAt.toISOString(),
            } as const;
        }
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: admin.attribution,
          action: RESEARCH_REQUESTED_BY_ADMIN,
          resourceType: RESEARCH_RESOURCE,
          resourceId: scope.workspaceId,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return { kind: 'requested', scope, research } as const;
      });
      if (decided.kind !== 'requested') return decided;
      await decided.research.publish({
        name: RESEARCH_REQUESTED,
        data: { schemaVersion: 1, ...decided.scope, trigger: 'admin' },
      });
      return { kind: 'requested' };
    },
  };
}
