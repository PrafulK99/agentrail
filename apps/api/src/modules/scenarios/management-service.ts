import {
  canonicalUuidSchema,
  type BrandVaultSnapshot,
  type CustomerScenarioUpdateRequest,
  type PaginationQuery,
  type Scenario,
  type ScenarioBulkAgentModelsRequest,
  type ScenarioDetail,
  type ScenarioKind,
  type ScenarioListQuery,
  type ScenarioPauseRequest,
  type ScenarioStarterMode,
  type ScenarioUpdateRequest,
  type ScenarioWriteRequest,
  type SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
  type WorkspaceReader,
  type WorkspaceWriter,
} from '../../access/access-context-service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import {
  decodeOrderedKeysCursor,
  decodeTextIdCursor,
  encodeOrderedKeysCursor,
  encodeTextIdCursor,
  invalidCursor,
} from '../../domain/keyset-cursor.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import {
  ConflictError,
  InvariantViolationError,
  ValidationError,
  recordNotFound,
} from '../../errors/index.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { selectedWorkflowIds } from '../workflows/management-repository.js';
import { PAGE_SIZE } from '../workflows/repository.js';
import * as bulk from './bulk-repository.js';
import { sameScenarioState } from './edit-state.js';
import * as repository from './management-repository.js';
import { isGettingStartedKey } from './mix-order.js';
import type { Scope } from './repository.js';

const SCENARIO_CREATED = 'scenario.created';
const SCENARIO_UPDATED = 'scenario.updated';
const SCENARIO_PAUSED = 'scenario.paused';
const SCENARIO_RESUMED = 'scenario.resumed';
const SCENARIO_MODELS_SET = 'scenario.agent_models_set';
const SCENARIO_DELETED = 'scenario.deleted';
const SCENARIO_RESOURCE = 'scenario';

type ScenarioRow = Awaited<
  ReturnType<typeof repository.managedScenarios>
>['rows'][number];
type VersionRow = Awaited<
  ReturnType<typeof repository.managedLatestVersions>
>[number];
type ManagedWorkflowRow = NonNullable<
  Awaited<ReturnType<typeof repository.managedWorkflow>>
>;

function versionView(
  row: Pick<
    VersionRow,
    'id' | 'version' | 'ask_text' | 'persona' | 'judge_instructions'
  >,
) {
  return {
    id: row.id,
    version: row.version,
    ask: row.ask_text,
    persona: row.persona,
    judgeInstructions: row.judge_instructions,
  };
}

/** Input for flexible scenario creation (Customer API single or bulk). */
export interface FlexibleScenarioCreateInput {
  readonly productKey?: string;
  readonly topicId?: string;
  readonly workflowId?: string | null;
  readonly kind?: ScenarioKind;
  readonly competitorKey?: string | null;
  readonly ask: string;
  readonly persona?: string | null;
  readonly judgeInstructions?: string | null;
  readonly surface?: SimulationSurface | null;
  readonly starterMode?: ScenarioStarterMode;
  readonly starterRepositoryId?: string | null;
  readonly browser?: boolean;
  readonly heldOut?: boolean;
  readonly tagIds?: readonly string[];
  readonly agentModelIds?: readonly string[];
}

/** What an ask turned on asks discovery to attempt (`brand-vault/attempts.requested`). */
export interface AskTurnedOn {
  /**
   * Inngest's event id on a save that asks again (the scenario and its
   * workflow): a second send within 24 hours is dropped, so a save that
   * sends it again starts nothing twice. None on the save that turns the
   * ask on, which always asks.
   */
  readonly id?: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly scope:
    | { readonly kind: 'everything_due' }
    | {
        readonly kind: 'job';
        readonly productKey: string;
        readonly capabilityKey: string;
        readonly surface: SimulationSurface;
      };
}

/** Asks discovery for an attempt once the change that asks for it commits. */
export interface AskTurnedOnPublisher {
  askTurnedOn(request: AskTurnedOn): Promise<void>;
}

const SCENARIO_CURSOR_KIND = 'scenarios';
/** The one order scenarios are listed in; a cursor from any other is refused. */
const SCENARIO_ORDERING = 'rank.asc';

export function createScenarioManagementService(input: {
  database: DatabaseRuntime['db'];
  snapshots: SnapshotReader | undefined;
  askTurnedOn: AskTurnedOnPublisher;
  now?: () => Date;
}) {
  const {
    database,
    snapshots,
    askTurnedOn: requests,
    now = () => new Date(),
  } = input;
  const scopeOf = (context: WorkspaceReader, workspaceId: string) =>
    accessContextService.requireWorkspace(database, context, workspaceId);

  async function lockedMemberScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAccessContext,
    workspaceId: string,
  ) {
    const organization =
      await accessContextService.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      );
    const workspace = await accessContextService.shareLiveWorkspace(tx, {
      orgId: organization.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return {
      orgId: organization.orgId,
      workspaceId: workspace.id,
      organization,
    };
  }

  // An Admin's write, or a Customer API key's where its route allows one.
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: WorkspaceWriter,
    workspaceId: string,
  ) {
    const admin = accessContextService.requireWriter(
      await accessContextService.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      ),
    );
    const workspace = await accessContextService.shareWorkspaceFor(
      tx,
      admin,
      workspaceId,
    );
    if (!workspace) throw recordNotFound('workspace');
    return { orgId: admin.orgId, workspaceId: workspace.id, admin };
  }

  async function views(
    scope: Scope,
    rows: readonly ScenarioRow[],
  ): Promise<Scenario[]> {
    const ids = rows.map((row) => row.id);
    const [versions, links, surfaces] = await Promise.all([
      repository.managedLatestVersions(database, scope, ids),
      repository.managedLinks(database, scope, ids),
      repository.managedWorkflowSurfaces(database, scope, [
        ...new Set(rows.flatMap(({ workflow_id }) => workflow_id ?? [])),
      ]),
    ]);
    return rows.map((row) => {
      const latest = versions.find((v) => v.scenario_id === row.id);
      if (!latest)
        throw new InvariantViolationError('A scenario has no ask version.');
      return {
        id: row.id,
        productKey: row.product_key,
        workflowId: row.workflow_id,
        topicId: row.topic_id,
        kind: row.kind,
        competitorKey: row.competitor_key,
        heldOut: row.held_out,
        paused: row.paused_at !== null,
        surface:
          row.workflow_id === null
            ? (row.surface ?? 'any')
            : (surfaces.get(row.workflow_id) ?? null),
        starterMode: row.starter_mode,
        starterRepositoryId: row.starter_repository_id,
        browser: row.browser_setup !== null,
        currentVersion: versionView(latest),
        tagIds: links.tags
          .filter((t) => t.scenario_id === row.id)
          .map((t) => t.tag_id),
        agentModelIds: links.models
          .filter((m) => m.scenario_id === row.id)
          .map((m) => m.agent_model_id),
      };
    });
  }

  async function detail(scope: Scope, id: string): Promise<ScenarioDetail> {
    const row = await repository.managedScenario(database, scope, id);
    if (!row) throw recordNotFound('scenario');
    const [view] = await views(scope, [row]);
    if (!view) throw new InvariantViolationError('A scenario view is missing.');
    return view;
  }

  async function optionalSnapshotOf(
    scope: Scope,
  ): Promise<BrandVaultSnapshot | undefined> {
    if (!snapshots) return undefined;
    const versionId = await snapshots.currentVersionId(scope);
    if (!versionId) return undefined;
    return snapshots.readVaultSnapshot(scope, versionId);
  }

  /**
   * Resolves known product & competitor keys directly from `brand_entities` in
   * PostgreSQL (zero blob-store I/O on the write path). Falls back to a
   * published snapshot only when `brand_entities` is empty (e.g. legacy test
   * fixtures that stub `snapshots` without seeding `brand_entities`).
   */
  async function loadCatalogKeys(
    tx: DatabaseRuntime['db'],
    scope: Scope,
    fallbackSnapshot: BrandVaultSnapshot | undefined,
  ) {
    const [entities, workspace] = await Promise.all([
      repository.managedBrandEntities(tx, scope),
      repository.managedWorkspaceFallbackProduct(tx, scope),
    ]);
    const GENERIC_DOMAIN_LABELS = new Set(['www', 'app', 'api', 'docs', 'dev']);
    const domainLead = workspace?.normalized_domain
      .trim()
      .toLowerCase()
      .split('.')[0];
    const trimmedWorkspaceName = workspace?.name.trim() ?? '';
    const strippedWorkspaceName = trimmedWorkspaceName
      .replace(/\s+workspace$/i, '')
      .trim();
    const workspaceTerms = [
      trimmedWorkspaceName,
      strippedWorkspaceName,
      workspace?.normalized_domain ?? '',
      domainLead && !GENERIC_DOMAIN_LABELS.has(domainLead) ? domainLead : '',
      ...(fallbackSnapshot?.company.facts.name ?? []).map((f) => f.value.text),
    ]
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value.length >= 2);
    const normalizeKey = (value: string) =>
      value.toLowerCase().replace(/[^a-z0-9]/g, '');

    if (entities.length > 0) {
      const productNames = new Map<string, string[]>();
      const productKeysOrdered: string[] = [];
      const competitorKeys = new Set<string>();
      for (const row of entities) {
        if (row.kind === 'competitor') {
          competitorKeys.add(row.key);
          continue;
        }
        if (!productNames.has(row.key)) {
          productNames.set(row.key, []);
          productKeysOrdered.push(row.key);
        }
        const raw = row.name_value;
        if (
          raw !== null &&
          typeof raw === 'object' &&
          'text' in raw &&
          typeof raw.text === 'string' &&
          raw.text.trim().length > 0
        ) {
          productNames.get(row.key)?.push(raw.text.trim());
        }
      }
      if (fallbackSnapshot !== undefined) {
        for (const product of fallbackSnapshot.products) {
          const list = productNames.get(product.key);
          if (!list) continue;
          for (const fact of product.facts.name ?? []) {
            if (fact.value.text.trim().length > 0) {
              list.push(fact.value.text.trim());
            }
          }
        }
      }
      const companyNormalized = new Set(workspaceTerms.map(normalizeKey));
      const primaryProductKey =
        productKeysOrdered.find((key) =>
          companyNormalized.has(normalizeKey(key)),
        ) ??
        productKeysOrdered[0] ??
        workspace?.normalized_domain;
      return {
        productKeys: new Set(productKeysOrdered),
        competitorKeys,
        primaryProductKey,
        termsForProduct(productKey: string): string[] {
          return [
            productKey,
            ...(productNames.get(productKey) ?? []),
            ...(productKey === primaryProductKey ? workspaceTerms : []),
          ];
        },
      };
    }
    if (fallbackSnapshot !== undefined) {
      const companyNames = new Set(
        (fallbackSnapshot.company.facts.name ?? []).map((fact) =>
          fact.value.text.trim().toLowerCase(),
        ),
      );
      const products = fallbackSnapshot.products.map((p) => p.key);
      const competitors = fallbackSnapshot.competitors.map((c) => c.key);
      const primaryProductKey =
        fallbackSnapshot.products.find((product) =>
          (product.facts.name ?? []).some((fact) =>
            companyNames.has(fact.value.text.trim().toLowerCase()),
          ),
        )?.key ??
        products[0] ??
        workspace?.normalized_domain;
      return {
        productKeys: new Set(products),
        competitorKeys: new Set(competitors),
        primaryProductKey,
        termsForProduct(productKey: string): string[] {
          const match = fallbackSnapshot.products.find(
            (p) => p.key === productKey,
          );
          const names = (match?.facts.name ?? []).map((f) => f.value.text);
          return [
            productKey,
            ...names,
            ...(productKey === primaryProductKey ? workspaceTerms : []),
          ];
        },
      };
    }
    return {
      productKeys: new Set<string>(),
      competitorKeys: new Set<string>(),
      primaryProductKey: workspace?.normalized_domain,
      termsForProduct(productKey: string): string[] {
        return [productKey, ...workspaceTerms];
      },
    };
  }

  async function resolveStarter(
    tx: DatabaseRuntime['db'],
    inputStarter: {
      readonly starterMode?: ScenarioStarterMode;
      readonly starterRepositoryId?: string | null;
    },
    isUpdate: boolean,
  ): Promise<{
    starter_mode?: ScenarioStarterMode;
    starter_repository_id?: string | null;
  }> {
    const { starterMode, starterRepositoryId } = inputStarter;
    if (starterMode === undefined && starterRepositoryId === undefined) {
      return isUpdate
        ? {}
        : { starter_mode: 'auto', starter_repository_id: null };
    }
    if (starterMode !== undefined) {
      if (starterMode === 'selected') {
        if (typeof starterRepositoryId !== 'string')
          throw new ValidationError(
            'Provide starterRepositoryId when starterMode is selected.',
          );
        const starter = await repository.managedStarterRepository(
          tx,
          starterRepositoryId,
        );
        if (!starter) throw recordNotFound('starter repository');
        return {
          starter_mode: 'selected',
          starter_repository_id: starter.id,
        };
      }
      if (starterRepositoryId != null)
        throw new ValidationError(
          'Clear the starter repository unless starterMode is selected.',
        );
      return { starter_mode: starterMode, starter_repository_id: null };
    }
    if (starterRepositoryId === null) {
      return { starter_mode: 'empty', starter_repository_id: null };
    }
    if (starterRepositoryId !== undefined) {
      const starter = await repository.managedStarterRepository(
        tx,
        starterRepositoryId,
      );
      if (!starter) throw recordNotFound('starter repository');
      return { starter_mode: 'selected', starter_repository_id: starter.id };
    }
    return {};
  }

  async function checkBindings(
    tx: DatabaseRuntime['db'],
    scope: Scope,
    catalog: {
      readonly productKeys: ReadonlySet<string>;
      readonly competitorKeys: ReadonlySet<string>;
    },
    request: {
      readonly productKey: string;
      readonly workflowId: string | null;
      readonly topicId: string;
      readonly competitorKey: string | null;
      readonly tagIds: readonly string[];
      readonly agentModelIds: readonly string[];
    },
  ) {
    const topic = await repository.managedTopic(tx, scope, request.topicId);
    if (!topic) throw recordNotFound('topic');
    if (
      catalog.productKeys.size > 0 &&
      !catalog.productKeys.has(request.productKey)
    )
      throw recordNotFound('product');
    const workflow =
      request.workflowId === null
        ? undefined
        : await repository.managedWorkflow(tx, scope, request.workflowId);
    if (request.workflowId !== null && !workflow)
      throw recordNotFound('workflow');
    if (workflow && workflow.product_key !== request.productKey)
      throw new ValidationError('Choose a workflow belonging to this product.');
    if (
      request.competitorKey !== null &&
      catalog.competitorKeys.size > 0 &&
      !catalog.competitorKeys.has(request.competitorKey)
    )
      throw recordNotFound('competitor');
    const tags = await repository.managedTags(tx, scope, request.tagIds);
    if (tags.length !== new Set(request.tagIds).size)
      throw recordNotFound('tag');
    const models = await repository.managedRequestedAgentModels(
      tx,
      request.agentModelIds,
    );
    if (models.length !== new Set(request.agentModelIds).size)
      throw recordNotFound('agent model');
    return workflow;
  }

  async function storeAsk(
    tx: DatabaseRuntime['db'],
    scope: Scope & { admin: WorkspaceWriter },
    id: string,
    ask: string,
    persona: string | null,
    judgeInstructions: string | null,
    latest: VersionRow | undefined,
  ) {
    if (
      !latest ||
      latest.ask_text !== ask ||
      latest.persona !== persona ||
      latest.judge_instructions !== judgeInstructions
    )
      await repository.insertManagedVersion(tx, {
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        scenario_id: id,
        version: (latest?.version ?? 0) + 1,
        ask_text: ask,
        persona,
        judge_instructions: judgeInstructions,
        created_by: scope.admin.userId,
        model: null,
        source_url: null,
      });
  }

  async function checkEditState(
    tx: DatabaseRuntime['db'],
    scope: Scope,
    existing: ScenarioRow,
    latest: VersionRow | undefined,
    expected: ScenarioWriteRequest,
  ) {
    if (!latest)
      throw new InvariantViolationError('A scenario has no ask version.');
    const tags = await repository.managedTagLinks(tx, scope, [existing.id]);
    const models = await repository.managedModelLinks(tx, scope, [existing.id]);
    const current: ScenarioWriteRequest = {
      productKey: existing.product_key,
      workflowId: existing.workflow_id,
      topicId: existing.topic_id,
      kind: existing.kind,
      competitorKey: existing.competitor_key,
      ask: latest.ask_text,
      persona: latest.persona,
      judgeInstructions: latest.judge_instructions,
      heldOut: existing.held_out,
      surface: existing.surface,
      starterMode: existing.starter_mode,
      starterRepositoryId: existing.starter_repository_id,
      browser: existing.browser_setup !== null,
      tagIds: tags.map((link) => link.tag_id),
      agentModelIds: models.map((link) => link.agent_model_id),
    };
    if (!sameScenarioState(expected, current))
      throw new ConflictError(
        'This scenario changed. Open it again before saving your changes.',
      );
  }

  /** Whether the attempt an ask on this workflow asks for has ended with a result. */
  async function askAttemptEndedFor(
    scope: Scope,
    workflow: {
      readonly product_key: string;
      readonly capability_key: string | null;
      readonly surface: SimulationSurface | null;
    },
  ): Promise<boolean> {
    if (workflow.capability_key === null || workflow.surface === null)
      throw new InvariantViolationError(
        'An ask that asks for an attempt names no job on a surface.',
      );
    return repository.askAttemptEnded(database, scope, {
      kind: isGettingStartedKey(workflow.capability_key) ? 'getting_in' : 'job',
      productKey: workflow.product_key,
      capabilityKey: workflow.capability_key,
      surface: workflow.surface,
    });
  }

  async function notifyAskTurnedOn(
    scope: Scope,
    item: {
      readonly id: string;
      readonly on: ManagedWorkflowRow | undefined;
      readonly turnedOnNow: boolean;
      readonly workflowId: string | null;
    },
  ) {
    const turnedOn = askTurnedOn(scope, item.on);
    if (turnedOn === undefined || item.on === undefined) return;
    if (item.turnedOnNow) await requests.askTurnedOn(turnedOn);
    else if (!(await askAttemptEndedFor(scope, item.on)))
      await requests.askTurnedOn({
        ...turnedOn,
        id: `ask-asked-again-${item.id}-${String(item.workflowId)}`,
      });
  }

  async function write(
    context: WorkspaceWriter,
    workspaceId: string,
    request: ScenarioWriteRequest,
    editing?: { id: string } & Pick<
      ScenarioUpdateRequest,
      'baseVersionId' | 'baseState'
    >,
  ) {
    const initialScope = await scopeOf(context, workspaceId);
    const hasEntities =
      (await repository.managedBrandEntities(database, initialScope)).length >
      0;
    // Only read the blob snapshot if brand_entities has no rows (legacy tests).
    const fallbackSnapshot = hasEntities
      ? undefined
      : await optionalSnapshotOf(initialScope);

    const result = await database.transaction().execute(async (tx) => {
      const scope = await lockedScope(tx, context, workspaceId);
      const catalog = await loadCatalogKeys(tx, scope, fallbackSnapshot);
      const workflow = await checkBindings(tx, scope, catalog, request);
      const starterFields = await resolveStarter(
        tx,
        {
          ...(request.starterMode === undefined
            ? {}
            : { starterMode: request.starterMode }),
          ...(request.starterRepositoryId === undefined
            ? {}
            : { starterRepositoryId: request.starterRepositoryId }),
        },
        editing !== undefined,
      );
      const existing = editing
        ? await repository.managedScenario(tx, scope, editing.id)
        : undefined;
      if (editing && !existing) throw recordNotFound('scenario');
      const latest = existing
        ? (await repository.managedLatestVersions(tx, scope, [existing.id]))[0]
        : undefined;
      if (editing && latest?.id !== editing.baseVersionId)
        throw new ConflictError(
          'This scenario has a newer version. Open it again before saving your changes.',
        );
      if (editing && existing)
        await checkEditState(tx, scope, existing, latest, editing.baseState);
      const surfaceField =
        request.workflowId !== null
          ? { surface: null }
          : request.surface === undefined
            ? {}
            : { surface: request.surface };
      const fields = {
        product_key: request.productKey,
        workflow_id: request.workflowId,
        topic_id: request.topicId,
        kind: request.kind,
        competitor_key: request.competitorKey,
        held_out: request.heldOut,
        ...surfaceField,
        ...starterFields,
        ...(request.browser === undefined
          ? {}
          : {
              browser_setup: request.browser
                ? ('playwright_mcp' as const)
                : null,
            }),
        updated_at: now(),
      };
      const row =
        existing ??
        (await repository.insertManagedScenario(tx, {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          ...fields,
          created_by: scope.admin.userId,
        }));
      if (existing)
        await repository.updateManagedScenario(tx, scope, row.id, fields);
      const judgeInstructions =
        request.judgeInstructions === undefined
          ? (latest?.judge_instructions ?? null)
          : request.judgeInstructions;
      await storeAsk(
        tx,
        scope,
        row.id,
        request.ask,
        request.persona,
        judgeInstructions,
        latest,
      );
      await repository.replaceManagedLinks(
        tx,
        scope,
        row.id,
        [...new Set(request.tagIds)],
        [...new Set(request.agentModelIds)],
        scope.admin.userId,
      );
      await auditWriter.append(tx, {
        orgId: scope.orgId,
        attribution: scope.admin.attribution,
        action: existing ? SCENARIO_UPDATED : SCENARIO_CREATED,
        resourceType: SCENARIO_RESOURCE,
        resourceId: row.id,
        metadata: { workspaceId },
        correlationId: null,
      });
      return {
        scope,
        id: row.id,
        on: request.heldOut ? undefined : workflow,
        turnedOnNow:
          existing !== undefined && existing.held_out && !request.heldOut,
        workflowId: request.workflowId,
      };
    });
    await notifyAskTurnedOn(result.scope, result);
    return detail(result.scope, result.id);
  }

  /** Resolves smart defaults (productKey, topicId, kind) and creates 1..100 scenarios atomically. */
  async function createFlexibleMany(
    context: WorkspaceWriter,
    workspaceId: string,
    items: readonly FlexibleScenarioCreateInput[],
  ): Promise<Scenario[]> {
    const initialScope = await scopeOf(context, workspaceId);
    const hasEntities =
      (await repository.managedBrandEntities(database, initialScope)).length >
      0;
    const fallbackSnapshot = hasEntities
      ? undefined
      : await optionalSnapshotOf(initialScope);

    const committed = await database.transaction().execute(async (tx) => {
      const scope = await lockedScope(tx, context, workspaceId);
      const catalog = await loadCatalogKeys(tx, scope, fallbackSnapshot);
      let cachedDefaultTopicId: string | undefined;

      async function resolveDefaultTopicId(): Promise<string> {
        if (cachedDefaultTopicId !== undefined) return cachedDefaultTopicId;
        const found = await repository.managedDefaultTopic(tx, scope);
        if (found !== undefined) {
          cachedDefaultTopicId = found.id;
          return found.id;
        }
        const created = await repository.insertManagedDefaultTopic(
          tx,
          scope,
          scope.admin.userId,
        );
        cachedDefaultTopicId = created.id;
        return created.id;
      }

      const createdItems: {
        readonly id: string;
        readonly on: ManagedWorkflowRow | undefined;
        readonly turnedOnNow: boolean;
        readonly workflowId: string | null;
      }[] = [];

      for (const item of items) {
        const workflowId = item.workflowId ?? null;
        if (workflowId !== null && item.surface != null) {
          throw new ValidationError(
            'Surface can only be set on standalone scenarios without a workflow.',
          );
        }
        if (
          workflowId !== null &&
          (item.starterMode !== undefined ||
            item.starterRepositoryId !== undefined)
        ) {
          throw new ValidationError(
            'Starter repository is owned by the workflow on workflow-linked scenarios.',
          );
        }
        const workflow =
          workflowId === null
            ? undefined
            : await repository.managedWorkflow(tx, scope, workflowId);
        if (workflowId !== null && !workflow) throw recordNotFound('workflow');

        const productKey =
          item.productKey ?? workflow?.product_key ?? catalog.primaryProductKey;
        if (!productKey)
          throw new ConflictError(
            'No product exists in this workspace yet. Provide productKey explicitly.',
          );

        const competitorKey = item.competitorKey ?? null;
        const kind: ScenarioKind =
          item.kind ??
          inferScenarioKind(
            item.ask,
            competitorKey,
            workflowId,
            catalog.termsForProduct(productKey),
          );
        if ((kind === 'head_to_head') !== (competitorKey !== null)) {
          throw new ValidationError(
            'Provide competitorKey for a head-to-head scenario only.',
          );
        }

        const topicId = item.topicId ?? (await resolveDefaultTopicId());
        const tagIds = [...new Set(item.tagIds ?? [])];
        const agentModelIds = [...new Set(item.agentModelIds ?? [])];
        const checkedWorkflow = await checkBindings(tx, scope, catalog, {
          productKey,
          workflowId,
          topicId,
          competitorKey,
          tagIds,
          agentModelIds,
        });
        const starterFields = await resolveStarter(
          tx,
          {
            ...(item.starterMode === undefined
              ? {}
              : { starterMode: item.starterMode }),
            ...(item.starterRepositoryId === undefined
              ? {}
              : { starterRepositoryId: item.starterRepositoryId }),
          },
          false,
        );
        const heldOut = item.heldOut ?? false;
        const row = await repository.insertManagedScenario(tx, {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: productKey,
          workflow_id: workflowId,
          topic_id: topicId,
          kind,
          competitor_key: competitorKey,
          held_out: heldOut,
          surface: workflowId === null ? (item.surface ?? null) : null,
          starter_mode: starterFields.starter_mode ?? 'auto',
          starter_repository_id: starterFields.starter_repository_id ?? null,
          browser_setup:
            item.browser === false ? null : ('playwright_mcp' as const),
          created_by: scope.admin.userId,
          updated_at: now(),
        });
        await storeAsk(
          tx,
          scope,
          row.id,
          item.ask,
          item.persona ?? null,
          item.judgeInstructions ?? null,
          undefined,
        );
        await repository.replaceManagedLinks(
          tx,
          scope,
          row.id,
          tagIds,
          agentModelIds,
          scope.admin.userId,
        );
        createdItems.push({
          id: row.id,
          on: heldOut ? undefined : checkedWorkflow,
          turnedOnNow: false,
          workflowId,
        });
      }

      await auditWriter.appendMany(
        tx,
        createdItems.map((created) => ({
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SCENARIO_CREATED,
          resourceType: SCENARIO_RESOURCE,
          resourceId: created.id,
          metadata: { workspaceId },
          correlationId: null,
        })),
      );
      return { scope, createdItems };
    });

    for (const item of committed.createdItems) {
      // eslint-disable-next-line no-await-in-loop -- post-commit Inngest notifications
      await notifyAskTurnedOn(committed.scope, item);
    }
    const rows = await Promise.all(
      committed.createdItems.map(async ({ id }) => {
        const row = await repository.managedScenario(
          database,
          committed.scope,
          id,
        );
        if (!row)
          throw new InvariantViolationError('A created scenario is missing.');
        return row;
      }),
    );
    return views(committed.scope, rows);
  }

  return {
    /**
     * `narrowing` is the Customer API's: one workflow's asks, and none held
     * out, applied in the query so pages stay whole.
     */
    async list(
      context: WorkspaceReader,
      workspaceId: string,
      query: ScenarioListQuery,
      narrowing: { workflowId?: string; heldOut?: false } = {},
    ) {
      const scope = await scopeOf(context, workspaceId);
      const cursor = scenarioCursorOf(query.cursor);
      const { rows, counts } = await repository.managedScenarios(
        database,
        scope,
        {
          limit: query.limit + 1,
          ...(cursor ? { cursor } : {}),
          q: query.q,
          unassigned: query.unassigned === 'true',
          surface: query.surface,
          status: query.status,
          workflowId: query.workflowId,
          ...narrowing,
        },
      );
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: await views(scope, page),
        counts,
        nextCursor:
          rows.length > query.limit && last
            ? encodeOrderedKeysCursor(SCENARIO_CURSOR_KIND, {
                ordering: SCENARIO_ORDERING,
                value: last.rank ?? repository.UNRANKED,
                keys: [last.id],
              })
            : null,
      };
    },

    async get(context: WorkspaceReader, workspaceId: string, id: string) {
      return detail(await scopeOf(context, workspaceId), id);
    },

    async versions(
      context: OrganizationAccessContext,
      workspaceId: string,
      id: string,
      query: PaginationQuery,
    ) {
      const scope = await scopeOf(context, workspaceId);
      if (!(await repository.managedScenario(database, scope, id)))
        throw recordNotFound('scenario');
      const cursor = decodeTextIdCursor('scenario_versions', query.cursor);
      if (cursor !== undefined && cursor.key !== id) invalidCursor();
      const rows = await repository.managedVersions(database, scope, {
        scenarioId: id,
        limit: query.limit + 1,
        ...(cursor === undefined ? {} : { beforeId: cursor.id }),
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(versionView),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTextIdCursor('scenario_versions', {
                key: id,
                id: last.id,
              })
            : null,
      };
    },

    async options(context: OrganizationAccessContext, workspaceId: string) {
      const scope = await scopeOf(context, workspaceId);
      const [snapshot, entities, workflows, agentModels, starterRepos] =
        await Promise.all([
          optionalSnapshotOf(scope),
          repository.managedBrandEntities(database, scope),
          repository.managedWorkflows(database, scope),
          repository.managedAgentModels(database),
          repository.managedStarterRepositories(database),
        ]);
      const products =
        snapshot !== undefined
          ? snapshot.products.map((p) => ({
              key: p.key,
              name: p.facts.name?.[0]?.value.text ?? p.key,
            }))
          : entities
              .filter((e) => e.kind === 'product')
              .map((e) => ({ key: e.key, name: e.key }));
      const competitors =
        snapshot !== undefined
          ? snapshot.competitors.map((c) => ({
              key: c.key,
              name: c.facts.name?.[0]?.value.text ?? c.key,
            }))
          : entities
              .filter((e) => e.kind === 'competitor')
              .map((e) => ({ key: e.key, name: e.key }));
      return {
        products,
        competitors,
        workflows: workflows.map((w) => ({
          id: w.id,
          title: w.title,
          productKey: w.product_key,
          surface: w.surface,
        })),
        agentModels,
        starterRepositories: starterRepos.map((s) => ({
          id: s.id,
          displayName: s.display_name,
          frameworks: s.frameworks,
          isDefault: s.is_default,
        })),
      };
    },

    /** By an Admin, or by a Customer API key with `scenarios:write`. */
    create(
      context: WorkspaceWriter,
      workspaceId: string,
      request: ScenarioWriteRequest,
    ) {
      return write(context, workspaceId, request);
    },

    /** Flexible creation with smart defaults for Customer API single create. */
    async createFlexible(
      context: WorkspaceWriter,
      workspaceId: string,
      request: FlexibleScenarioCreateInput,
    ): Promise<Scenario> {
      const [created] = await createFlexibleMany(context, workspaceId, [
        request,
      ]);
      if (!created)
        throw new InvariantViolationError('A created scenario is missing.');
      return created;
    },

    /** Atomic bulk creation (1..100 scenarios) with smart defaults. */
    createBulk(
      context: WorkspaceWriter,
      workspaceId: string,
      requestsList: readonly FlexibleScenarioCreateInput[],
    ): Promise<Scenario[]> {
      return createFlexibleMany(context, workspaceId, requestsList);
    },

    update(
      context: OrganizationAdminContext,
      workspaceId: string,
      id: string,
      request: ScenarioUpdateRequest,
    ) {
      return write(context, workspaceId, request, {
        id,
        baseVersionId: request.baseVersionId,
        baseState: request.baseState,
      });
    },

    /** Partial update without optimistic-state ceremony (Customer API). */
    async updateSimple(
      context: WorkspaceWriter,
      workspaceId: string,
      id: string,
      patch: CustomerScenarioUpdateRequest,
    ): Promise<ScenarioDetail> {
      const initialScope = await scopeOf(context, workspaceId);
      const hasEntities =
        (await repository.managedBrandEntities(database, initialScope)).length >
        0;
      const fallbackSnapshot = hasEntities
        ? undefined
        : await optionalSnapshotOf(initialScope);

      const result = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const existing = await repository.managedScenario(tx, scope, id);
        if (!existing) throw recordNotFound('scenario');
        const [latest] = await repository.managedLatestVersions(tx, scope, [
          existing.id,
        ]);
        if (!latest)
          throw new InvariantViolationError('A scenario has no ask version.');

        const catalog = await loadCatalogKeys(tx, scope, fallbackSnapshot);
        const nextWorkflowId =
          patch.workflowId === undefined
            ? existing.workflow_id
            : patch.workflowId;
        const nextProductKey = patch.productKey ?? existing.product_key;
        const nextTopicId = patch.topicId ?? existing.topic_id;
        const nextCompetitorKey =
          patch.competitorKey === undefined
            ? existing.competitor_key
            : patch.competitorKey;
        const nextKind =
          patch.kind ??
          (patch.competitorKey !== undefined
            ? nextCompetitorKey !== null
              ? 'head_to_head'
              : existing.kind === 'head_to_head'
                ? 'named'
                : existing.kind
            : existing.kind);
        if ((nextKind === 'head_to_head') !== (nextCompetitorKey !== null)) {
          throw new ValidationError(
            'Provide competitorKey for a head-to-head scenario only.',
          );
        }
        if (nextWorkflowId !== null && patch.surface != null) {
          throw new ValidationError(
            'Surface can only be set on standalone scenarios without a workflow.',
          );
        }
        if (nextWorkflowId !== null && patch.starterRepository !== undefined) {
          throw new ValidationError(
            'Starter repository is owned by the workflow on workflow-linked scenarios.',
          );
        }

        const existingLinks = await repository.managedLinks(tx, scope, [
          existing.id,
        ]);
        const nextTagIds = existingLinks.tags.map((t) => t.tag_id);
        const nextModelIds =
          patch.agentModelIds === undefined
            ? existingLinks.models.map((m) => m.agent_model_id)
            : [...new Set(patch.agentModelIds)];

        const workflow = await checkBindings(tx, scope, catalog, {
          productKey: nextProductKey,
          workflowId: nextWorkflowId,
          topicId: nextTopicId,
          competitorKey: nextCompetitorKey,
          tagIds: nextTagIds,
          agentModelIds: nextModelIds,
        });
        const starterFields = await resolveStarter(
          tx,
          patch.starterRepository === undefined
            ? {}
            : patch.starterRepository === 'auto' ||
                patch.starterRepository === 'empty'
              ? {
                  starterMode: patch.starterRepository,
                  starterRepositoryId: null,
                }
              : {
                  starterMode: 'selected',
                  starterRepositoryId: patch.starterRepository,
                },
          true,
        );
        const at = now();
        await repository.updateManagedScenario(tx, scope, existing.id, {
          product_key: nextProductKey,
          workflow_id: nextWorkflowId,
          topic_id: nextTopicId,
          kind: nextKind,
          competitor_key: nextCompetitorKey,
          surface:
            nextWorkflowId !== null
              ? null
              : patch.surface === undefined
                ? existing.surface
                : patch.surface,
          ...starterFields,
          ...(patch.browser === undefined
            ? {}
            : {
                browser_setup: patch.browser
                  ? ('playwright_mcp' as const)
                  : null,
              }),
          ...(patch.paused === undefined
            ? {}
            : { paused_at: patch.paused ? at : null }),
          updated_at: at,
        });
        const nextAsk = patch.ask ?? latest.ask_text;
        const nextPersona =
          patch.persona === undefined ? latest.persona : patch.persona;
        const nextJudge =
          patch.judgeInstructions === undefined
            ? latest.judge_instructions
            : patch.judgeInstructions;
        await storeAsk(
          tx,
          scope,
          existing.id,
          nextAsk,
          nextPersona,
          nextJudge,
          latest,
        );
        if (patch.agentModelIds !== undefined) {
          await repository.replaceManagedLinks(
            tx,
            scope,
            existing.id,
            nextTagIds,
            nextModelIds,
            scope.admin.userId,
          );
        }
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SCENARIO_UPDATED,
          resourceType: SCENARIO_RESOURCE,
          resourceId: existing.id,
          metadata: { workspaceId },
          correlationId: null,
        });
        return {
          scope,
          id: existing.id,
          on: existing.held_out ? undefined : workflow,
          turnedOnNow: false,
          workflowId: nextWorkflowId,
        };
      });
      await notifyAskTurnedOn(result.scope, result);
      return detail(result.scope, result.id);
    },

    async pause(
      context: OrganizationAccessContext,
      workspaceId: string,
      inputPause: ScenarioPauseRequest,
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedMemberScope(tx, context, workspaceId);
        const { scenarioIds, paused } = inputPause;
        const selected = await bulk.selectedScenarioIds(tx, scope, scenarioIds);
        if (selected.length !== scenarioIds.length)
          throw recordNotFound('scenario');
        const changed = await bulk.updateScenarioPause(
          tx,
          scope,
          scenarioIds,
          paused,
          now(),
        );
        const updated = new Set(changed.map(({ id }) => id));
        await auditWriter.appendMany(
          tx,
          changed.map(({ id }) => ({
            orgId: scope.orgId,
            attribution: scope.organization.attribution,
            action: paused ? SCENARIO_PAUSED : SCENARIO_RESUMED,
            resourceType: SCENARIO_RESOURCE,
            resourceId: id,
            metadata: { workspaceId },
            correlationId: null,
          })),
        );
        return {
          paused,
          updatedScenarioIds: scenarioIds.filter((id) => updated.has(id)),
          unchangedScenarioIds: scenarioIds.filter((id) => !updated.has(id)),
        };
      });
    },

    async setAgentModels(
      context: OrganizationAccessContext,
      workspaceId: string,
      inputModels: ScenarioBulkAgentModelsRequest,
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedMemberScope(tx, context, workspaceId);
        if (inputModels.workflowIds !== undefined) {
          const selected = await selectedWorkflowIds(
            tx,
            scope,
            inputModels.workflowIds,
          );
          if (selected.length !== inputModels.workflowIds.length)
            throw recordNotFound('workflow');
        } else if (inputModels.scenarioIds !== undefined) {
          const selected = await bulk.selectedScenarioIds(
            tx,
            scope,
            inputModels.scenarioIds,
          );
          if (selected.length !== inputModels.scenarioIds.length)
            throw recordNotFound('scenario');
        }
        const models = await repository.managedRequestedAgentModels(
          tx,
          inputModels.agentModelIds,
        );
        if (models.length !== inputModels.agentModelIds.length)
          throw recordNotFound('agent model');
        const scenarios = await bulk.visibleBulkScenarios(
          tx,
          scope,
          inputModels,
        );
        const updatedScenarioIds = scenarios.map(({ id }) => id);
        await bulk.setBulkScenarioModels(
          tx,
          scope,
          updatedScenarioIds,
          inputModels.agentModelIds,
          scope.organization.userId,
        );
        for (
          let from = 0;
          from < updatedScenarioIds.length;
          from += PAGE_SIZE
        ) {
          // A workflow selection can expand to many scenarios. Batch the
          // audit inserts under PostgreSQL's statement parameter limit.
          // eslint-disable-next-line no-await-in-loop -- one transaction connection
          await auditWriter.appendMany(
            tx,
            updatedScenarioIds.slice(from, from + PAGE_SIZE).map((id) => ({
              orgId: scope.orgId,
              attribution: scope.organization.attribution,
              action: SCENARIO_MODELS_SET,
              resourceType: SCENARIO_RESOURCE,
              resourceId: id,
              metadata: {
                workspaceId,
                agentModelCount: inputModels.agentModelIds.length,
              },
              correlationId: null,
            })),
          );
        }
        return { updatedScenarioIds };
      });
    },

    async delete(
      context: OrganizationAccessContext,
      workspaceId: string,
      id: string,
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedMemberScope(tx, context, workspaceId);
        const scenario = await repository.managedScenario(tx, scope, id);
        if (!scenario) throw recordNotFound('scenario');
        if (
          scenario.workflow_id !== null &&
          scope.organization.role !== 'admin'
        )
          return { kind: 'forbidden' } as const;
        await repository.clearManagedLinks(tx, scope, id);
        await repository.deleteManagedScenario(
          tx,
          scope,
          id,
          buildSoftDelete({
            deletedBy: scope.organization.userId,
            now: now(),
          }),
        );
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.organization.attribution,
          action: SCENARIO_DELETED,
          resourceType: SCENARIO_RESOURCE,
          resourceId: id,
          metadata: { workspaceId },
          correlationId: null,
        });
        return { kind: 'deleted', value: { deletedScenarioId: id } } as const;
      });
    },

    /** Soft-delete by a WorkspaceWriter (Customer API key or Admin). */
    async deleteForWriter(
      context: WorkspaceWriter,
      workspaceId: string,
      id: string,
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const scenario = await repository.managedScenario(tx, scope, id);
        if (!scenario) throw recordNotFound('scenario');
        await repository.clearManagedLinks(tx, scope, id);
        await repository.deleteManagedScenario(
          tx,
          scope,
          id,
          buildSoftDelete({ deletedBy: scope.admin.userId, now: now() }),
        );
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SCENARIO_DELETED,
          resourceType: SCENARIO_RESOURCE,
          resourceId: id,
          metadata: { workspaceId },
          correlationId: null,
        });
        return { deletedScenarioId: id };
      });
    },

    /** Bulk soft-delete (archive) for web UI members/admins. */
    async archiveBulk(
      context: OrganizationAccessContext,
      workspaceId: string,
      ids: readonly string[],
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedMemberScope(tx, context, workspaceId);
        const uniqueIds = [...new Set(ids)];
        const rows = await repository.managedScenariosForUpdate(
          tx,
          scope,
          uniqueIds,
        );
        if (rows.length !== uniqueIds.length) throw recordNotFound('scenario');
        if (
          scope.organization.role !== 'admin' &&
          rows.some((r) => r.workflow_id !== null)
        )
          return { kind: 'forbidden' } as const;
        const archived = await repository.archiveManagedScenarios(
          tx,
          scope,
          uniqueIds,
          buildSoftDelete({
            deletedBy: scope.organization.userId,
            now: now(),
          }),
        );
        const archivedIds = archived.map((r) => r.id);
        await auditWriter.appendMany(
          tx,
          archivedIds.map((id) => ({
            orgId: scope.orgId,
            attribution: scope.organization.attribution,
            action: SCENARIO_DELETED,
            resourceType: SCENARIO_RESOURCE,
            resourceId: id,
            metadata: { workspaceId },
            correlationId: null,
          })),
        );
        return {
          kind: 'archived' as const,
          value: { archivedScenarioIds: archivedIds },
        };
      });
    },

    /** Bulk soft-delete (archive) for WorkspaceWriter (Customer API). */
    async archiveBulkForWriter(
      context: WorkspaceWriter,
      workspaceId: string,
      ids: readonly string[],
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const uniqueIds = [...new Set(ids)];
        const rows = await repository.managedScenariosForUpdate(
          tx,
          scope,
          uniqueIds,
        );
        if (rows.length !== uniqueIds.length) throw recordNotFound('scenario');
        const archived = await repository.archiveManagedScenarios(
          tx,
          scope,
          uniqueIds,
          buildSoftDelete({ deletedBy: scope.admin.userId, now: now() }),
        );
        const archivedIds = archived.map((r) => r.id);
        await auditWriter.appendMany(
          tx,
          archivedIds.map((id) => ({
            orgId: scope.orgId,
            attribution: scope.admin.attribution,
            action: SCENARIO_DELETED,
            resourceType: SCENARIO_RESOURCE,
            resourceId: id,
            metadata: { workspaceId },
            correlationId: null,
          })),
        );
        return { archivedScenarioIds: archivedIds };
      });
    },
  };
}
export type ScenarioManagementService = ReturnType<
  typeof createScenarioManagementService
>;

function inferScenarioKind(
  ask: string,
  competitorKey: string | null,
  workflowId: string | null,
  productTerms: readonly string[],
): ScenarioKind {
  if (competitorKey !== null) return 'head_to_head';
  if (workflowId !== null) return 'named';
  const lowered = ask.toLowerCase();
  const mentionsProduct = productTerms.some((term) => {
    const trimmed = term.trim().toLowerCase();
    if (trimmed.length < 2) return false;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(lowered);
  });
  return mentionsProduct ? 'named' : 'not_named';
}

/** Where a page of scenarios starts, from the cursor the last page issued. */
function scenarioCursorOf(
  encoded: string | undefined,
): { rank: number; id: string } | undefined {
  const cursor = decodeOrderedKeysCursor(
    SCENARIO_CURSOR_KIND,
    { ordering: SCENARIO_ORDERING, value: 'number', keys: 1 },
    encoded,
  );
  if (cursor === undefined) return undefined;
  const [id] = cursor.keys;
  const rank = cursor.value;
  if (
    typeof rank !== 'number' ||
    !Number.isSafeInteger(rank) ||
    // The rank column is an integer: a value outside it is a link we never issued.
    rank < 1 ||
    rank > repository.UNRANKED ||
    !canonicalUuidSchema.safeParse(id).success ||
    id === undefined
  )
    return invalidCursor();
  return { rank, id };
}

/**
 * The attempt an ask turned on asks for: its job on its workflow's surface,
 * or everything due for a getting-started ask (getting started is getting
 * in, not a job attempt). An ask with no workflow, or whose workflow was
 * written before workflows had a surface, has no attempt to ask for.
 */
function askTurnedOn(
  scope: Scope,
  workflow:
    | {
        readonly product_key: string;
        readonly capability_key: string | null;
        readonly surface: SimulationSurface | null;
      }
    | undefined,
): AskTurnedOn | undefined {
  if (
    workflow === undefined ||
    workflow.capability_key === null ||
    workflow.surface === null
  )
    return undefined;
  return {
    orgId: scope.orgId,
    workspaceId: scope.workspaceId,
    scope: isGettingStartedKey(workflow.capability_key)
      ? { kind: 'everything_due' }
      : {
          kind: 'job',
          productKey: workflow.product_key,
          capabilityKey: workflow.capability_key,
          surface: workflow.surface,
        },
  };
}
