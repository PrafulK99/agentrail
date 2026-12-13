import {
  readWorkflowContent,
  type BrandVaultSnapshot,
  type ScenarioKind,
  type SimulationSurface,
  type SnapshotProduct,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter } from '../../audit/audit-writer.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import type { AskWriterInput } from '../../prompts/setup-generation/scenarios.js';
import { shareLiveWorkspaceRow } from '../../access/access-context-repository.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { findDefaultAgentModelIds } from '../simulations/agent-model-lookup-repository.js';
import { lockTopicNames } from '../topics/repository.js';
import {
  isLiveWorkspace,
  listRemovedSurfaces,
  lockWorkflowStore,
} from '../workflows/repository.js';
import { CHOICE_TAG_SLUGS, jobTagSlugs } from './job-tags.js';
import {
  attemptOrder,
  gettingStartedAccounts,
  gettingStartedOwners,
  isGettingStartedKey,
  mixOrder,
  slotKeyOf,
  type GettingStartedWorkflow,
  type MixSlot,
  type PendingJob,
} from './mix-order.js';
import { askNamesOf } from './scenario-validator.js';
import {
  archiveOldGenerated,
  findLiveTagIdsBySlug,
  findTopicsByNames,
  insertGeneratedScenarios,
  insertGeneratedTopics,
  listAccountOrder,
  listLiveScenarioSlots,
  listMixWorkflows,
  lockScenarioStore,
  type LiveScenarioSlot,
  type MixWorkflowRow,
  type NewScenario,
  type Scope,
} from './repository.js';

/**
 * Generation's side of the scenarios tables.
 * The mix (`mix-order.ts`) decides which asks exist and in what order;
 * this service reads what already holds an ask, hands generation the slots
 * left to write, line by line, and stores what was written, every new ask
 * running, however many there are. Only a person holds an ask out. An ask
 * that exists is never re-ranked, held out or rewritten.
 */

const SCENARIO_DELETED = 'scenario.deleted';
const SCENARIO_RESOURCE = 'scenario';
const ARCHIVE_ATTRIBUTION = {
  caller: { type: 'system', ref: 'workflow-generation' },
  authorityUserId: null,
  authenticationMode: 'system',
} as const;

/** What a slot's stored row needs beyond the words. */
export interface SlotRow {
  readonly rank: number;
  readonly productKey: string;
  readonly workflowId: string | null;
  readonly kind: ScenarioKind;
  readonly competitorKey: string | null;
  readonly situationKey: string | null;
}

/** One line's ask writer question, and what its readers need. */
export interface MixLine {
  readonly productKey: string;
  readonly question: Omit<AskWriterInput, 'problems'>;
  readonly slots: readonly {
    readonly id: string;
    readonly slotKey: string;
    readonly kind: ScenarioKind;
    readonly competitorKey: string | null;
    /** The workflow's stored content in use, for the step check; null when none. */
    readonly content: unknown;
  }[];
  /** Each wording id's first http(s) source, or null. */
  readonly wordingSources: readonly (readonly [string, string | null])[];
  /** What the ask check is given about the line. */
  readonly check: {
    readonly productNames: readonly string[];
    readonly need: string | null;
    readonly category: string | null;
  };
}

export interface MixPlan {
  /** Each slot to write, by slot key. */
  readonly rows: Readonly<Record<string, SlotRow>>;
  /** Each line's topic name: its first name, as research files it. */
  readonly topicNames: Readonly<Record<string, string>>;
  readonly lines: readonly MixLine[];
}

export interface WrittenAskToStore {
  readonly slotKey: string;
  readonly text: string;
  readonly sourceUrl: string | null;
}

export interface ScenarioGenerationService {
  /**
   * The slots left to write. `workflowAsks` false (the first publish, with
   * discovery registered) writes only asks that need no account.
   */
  plan(
    scope: Scope,
    snapshot: BrandVaultSnapshot,
    options: { readonly workflowAsks: boolean },
  ): Promise<MixPlan>;
  store(
    scope: Scope,
    input: {
      readonly snapshot: BrandVaultSnapshot;
      readonly model: string;
      readonly plan: Pick<MixPlan, 'rows' | 'topicNames'>;
      readonly asks: readonly WrittenAskToStore[];
    },
  ): Promise<{ stored: number; archived: number }>;
  /** What discovery attempts, in the mix's order (`attemptOrder`). */
  attemptOrderFor(
    scope: Scope,
    pendingJobs: readonly PendingJob[],
  ): Promise<ReturnType<typeof attemptOrder>>;
}

/** A surface in a person's words, for the slot's "way"; any other surface has none. */
const WAY_OF: Partial<Record<SimulationSurface, string>> = {
  api: 'the API',
  cli: 'the command line',
  mcp_server: 'the MCP server',
  web_app: 'the dashboard',
  website: 'the website',
  sdk: 'the SDK',
  api_via_sdk: 'the SDK',
};

export function createScenarioGenerationService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: Pick<
    SnapshotReader,
    'currentVersionId' | 'readVaultSnapshot'
  >;
  readonly now?: () => Date;
}): ScenarioGenerationService {
  const { database, snapshots, now = () => new Date() } = input;

  async function mixState(
    executor: DatabaseRuntime['db'],
    scope: Scope,
    snapshot: BrandVaultSnapshot,
    pendingJobs: readonly PendingJob[],
  ) {
    const [workflows, scenarios, accountOrder, removed] = await Promise.all([
      listMixWorkflows(executor, scope),
      listLiveScenarioSlots(executor, scope),
      listAccountOrder(executor, scope),
      listRemovedSurfaces(executor, scope),
    ]);
    // Oldest first (ids are UUIDv7), so the newest comes last in the mix.
    const personWorkflows = workflows.flatMap((workflow) =>
      workflow.byPerson
        ? [
            {
              workflowId: workflow.id,
              productKey: workflow.productKey,
              capabilityKey: workflow.capabilityKey,
              surface: workflow.surface,
            },
          ]
        : [],
    );
    const gettingStartedWorkflows = gettingStartedWorkflowsOf(workflows);
    const order = mixOrder({
      snapshot,
      pendingJobs,
      personWorkflows,
      accountOrder,
      removed,
      gettingStartedWorkflows,
    });
    const keys = slotKeys(
      snapshot,
      workflows,
      accountOrder,
      gettingStartedWorkflows,
    );
    const covered = scenarios.flatMap((row) => {
      const slotKey = keys.ofScenario(row);
      return slotKey === undefined ? [] : [{ slotKey, heldOut: row.heldOut }];
    });
    return {
      workflows,
      order,
      covered,
      keys,
      personWorkflows,
      accountOrder,
      removed,
      gettingStartedWorkflows,
    };
  }

  return {
    async plan(scope, snapshot, { workflowAsks }) {
      // A workspace deleted, or an organization suspended, since the event
      // was sent gets no model calls.
      if (!(await isLiveWorkspace(database, scope)))
        return { rows: {}, topicNames: {}, lines: [] };
      const { order, covered, keys, workflows } = await mixState(
        database,
        scope,
        snapshot,
        [],
      );
      const coveredKeys = new Set(covered.map(({ slotKey }) => slotKey));
      const contentOf = new Map(workflows.map((each) => [each.id, each]));
      const surfacesOfJob = new Map<string, Set<SimulationSurface>>();
      // Every surface a job is done on, a person's workflow of it included.
      for (const slot of order)
        if (
          (slot.kind === 'workflow' || slot.kind === 'person_workflow') &&
          slot.capabilityKey !== null &&
          slot.surface !== null
        ) {
          const job = `${slot.productKey}:${slot.capabilityKey}`;
          surfacesOfJob.set(
            job,
            (surfacesOfJob.get(job) ?? new Set()).add(slot.surface),
          );
        }
      const rows: Record<string, SlotRow> = {};
      const toWrite: {
        slot: MixSlot;
        key: string;
        workflowId: string | null;
      }[] = [];
      order.forEach((slot, index) => {
        const key = slotKeyOf(slot);
        if (coveredKeys.has(key) || key in rows) return;
        const needsAccount =
          slot.kind === 'workflow' ||
          slot.kind === 'person_workflow' ||
          slot.kind === 'getting_started';
        if (needsAccount && !workflowAsks) return;
        const workflowId = needsAccount ? keys.workflowOf(slot) : null;
        // A workflow slot whose workflow is not written yet waits for it.
        if (needsAccount && workflowId === undefined) return;
        rows[key] = {
          rank: index + 1,
          productKey: slot.productKey,
          workflowId: workflowId ?? null,
          kind: scenarioKindOf(slot),
          competitorKey:
            slot.kind === 'head_to_head' ? slot.competitorKey : null,
          situationKey: situationKeyOf(snapshot, slot),
        };
        toWrite.push({ slot, key, workflowId: workflowId ?? null });
      });
      const lines = [
        ...Map.groupBy(toWrite, ({ slot }) => slot.productKey),
      ].flatMap(([productKey, slots]) => {
        const line = snapshot.products.find(({ key }) => key === productKey);
        return line === undefined
          ? []
          : [
              lineQuestion(snapshot, line, slots, {
                surfacesOfJob,
                contentOf: (id) => contentOf.get(id)?.content,
                titleOf: (id) => contentOf.get(id)?.title,
                starterOf: (id) => contentOf.get(id)?.starter ?? null,
              }),
            ];
      });
      const topicNames = Object.fromEntries(
        snapshot.products.map(({ key, facts }) => [
          key,
          facts.name?.[0]?.value.text ?? key,
        ]),
      );
      return { rows, topicNames, lines };
    },

    async store(scope, { snapshot, model, plan, asks }) {
      return database.transaction().execute(async (tx) => {
        if (!(await shareLiveWorkspaceRow(tx, scope)))
          return { stored: 0, archived: 0 };
        await lockScenarioStore(tx, scope);
        await lockTopicNames(tx, scope);
        // The old pipeline's untouched generated scenarios are archived, so
        // only the new mix's asks run. Later stores find none.
        const at = now();
        const archived = await archiveOldGenerated(
          tx,
          scope,
          buildSoftDelete({ deletedBy: null, now: at }),
        );
        await auditWriter.appendMany(
          tx,
          archived.map((id) => ({
            orgId: scope.orgId,
            attribution: ARCHIVE_ATTRIBUTION,
            action: SCENARIO_DELETED,
            resourceType: SCENARIO_RESOURCE,
            resourceId: id,
            metadata: { workspaceId: scope.workspaceId, archived: true },
            correlationId: null,
          })),
        );
        // A move or an archive takes the workflow store's lock: taken here
        // too, so neither commits between this read and the insert.
        await lockWorkflowStore(tx, scope);
        // Read again inside the transaction, after any other store has
        // committed: a replayed step stores nothing twice.
        const workflows = await listMixWorkflows(tx, scope);
        const keys = slotKeys(
          snapshot,
          workflows,
          await listAccountOrder(tx, scope),
          gettingStartedWorkflowsOf(workflows),
        );
        const coveredKeys = new Set(
          (await listLiveScenarioSlots(tx, scope)).flatMap((row) => {
            const key = keys.ofScenario(row);
            return key === undefined ? [] : [key];
          }),
        );
        // An ask is stored only where its workflow still is what the plan
        // saw: a workflow moved since (a person's now, on another surface,
        // its asks deleted) gets its asks from the move's own generation,
        // worded for its new surface, not this run's.
        const fresh = asks.filter(
          ({ slotKey }) =>
            !coveredKeys.has(slotKey) &&
            slotKey in plan.rows &&
            keys.ofScenario({ ...rowOf(plan, slotKey), heldOut: false }) ===
              slotKey,
        );

        // Every ask takes its line's topic, the one research files per
        // line; generation files it again when an Admin deleted it.
        const lineName = new Map(
          fresh.map(({ slotKey }) => {
            const { productKey } = rowOf(plan, slotKey);
            return [
              productKey,
              plan.topicNames[productKey] ?? productKey,
            ] as const;
          }),
        );
        const names = [...new Set(lineName.values())];
        const existing = await findTopicsByNames(tx, scope, names);
        const created = await insertGeneratedTopics(
          tx,
          scope,
          names
            .filter((name) => !existing.has(name.toLowerCase()))
            .map((name) => ({ name, description: '' })),
        );
        const topicOf = (productKey: string) => {
          const name = (lineName.get(productKey) ?? '').toLowerCase();
          const id = existing.get(name) ?? created.get(name);
          if (id === undefined)
            throw new InvariantViolationError(
              "A line's topic was neither found nor created.",
            );
          return id;
        };

        // A job ask gets Intent: Implement and its workflow's Stage, a choice
        // ask Intent: Research, each only while the workspace has that seeded
        // tag live: none is ever created.
        const contentOf = new Map(
          workflows.flatMap(({ id, content }) =>
            content === undefined ? [] : [[id, readWorkflowContent(content)]],
          ),
        );
        const jobSlugs = (workflowId: string | null) => {
          const content =
            workflowId === null ? undefined : contentOf.get(workflowId);
          return content === undefined ? [] : jobTagSlugs(content);
        };
        const tagIdOf = await findLiveTagIdsBySlug(tx, scope, [
          ...new Set([
            ...fresh.flatMap(({ slotKey }) =>
              jobSlugs(rowOf(plan, slotKey).workflowId),
            ),
            ...CHOICE_TAG_SLUGS,
          ]),
        ]);
        const liveTagIds = (slugs: readonly string[]) =>
          slugs.flatMap((slug) => {
            const id = tagIdOf.get(slug);
            return id === undefined ? [] : [id];
          });
        const rows: NewScenario[] = fresh.map(
          ({ slotKey, text, sourceUrl }) => {
            const row = rowOf(plan, slotKey);
            return {
              productKey: row.productKey,
              workflowId: row.workflowId,
              topicId: topicOf(row.productKey),
              kind: row.kind,
              competitorKey: row.competitorKey,
              askText: text,
              model,
              rank: row.rank,
              heldOut: false,
              situationKey: row.situationKey,
              sourceUrl,
              tagIds: liveTagIds(
                row.workflowId === null
                  ? CHOICE_TAG_SLUGS
                  : jobSlugs(row.workflowId),
              ),
            };
          },
        );
        // Linked as a new prompt is: nobody chose them, so created_by is null.
        await insertGeneratedScenarios(
          tx,
          scope,
          rows,
          await findDefaultAgentModelIds(tx),
        );
        return { stored: rows.length, archived: archived.length };
      });
    },

    async attemptOrderFor(scope, pendingJobs) {
      const versionId = await snapshots.currentVersionId(scope);
      if (versionId === undefined) return [];
      const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
      const {
        covered,
        personWorkflows,
        accountOrder,
        removed,
        gettingStartedWorkflows,
      } = await mixState(database, scope, snapshot, pendingJobs);
      return attemptOrder({
        snapshot,
        pendingJobs,
        personWorkflows,
        accountOrder,
        removed,
        gettingStartedWorkflows,
        covered,
      });
    },
  };
}

function rowOf(plan: Pick<MixPlan, 'rows'>, slotKey: string): SlotRow {
  const row = plan.rows[slotKey];
  if (row === undefined)
    throw new InvariantViolationError('A written ask has no slot in the plan.');
  return row;
}

function scenarioKindOf(slot: MixSlot): ScenarioKind {
  switch (slot.kind) {
    case 'standalone':
      return 'not_named';
    case 'head_to_head':
      return 'head_to_head';
    case 'workflow':
    case 'person_workflow':
    case 'getting_started':
      return slot.ask;
  }
}

/** The situation an ask is written for: its own, or the one its job serves. */
function situationKeyOf(
  snapshot: BrandVaultSnapshot,
  slot: MixSlot,
): string | null {
  if (slot.kind === 'standalone') return slot.situationKey;
  if (slot.kind !== 'workflow') return null;
  const job = snapshot.products
    .find(({ key }) => key === slot.productKey)
    ?.capabilities.find(({ key }) => key === slot.capabilityKey);
  const served = (job?.facts.serves ?? []).find(
    ({ entity }) => entity?.kind === 'situation',
  );
  return served?.entity?.key ?? null;
}

/** The live getting-started workflows, each with whether a person edited it. */
function gettingStartedWorkflowsOf(
  workflows: readonly MixWorkflowRow[],
): (GettingStartedWorkflow & { readonly workflowId: string })[] {
  return workflows.flatMap(
    ({ id, productKey, capabilityKey, surface, personEdited }) =>
      capabilityKey !== null &&
      surface !== null &&
      isGettingStartedKey(capabilityKey)
        ? [{ workflowId: id, productKey, capabilityKey, surface, personEdited }]
        : [],
  );
}

/**
 * Each live getting-started workflow's sign-up: the key of the account (a web
 * app or sign-up surface, such as `jobboard.example/api/members`) that
 * `gettingStartedOwners` gives it, by workflow id. The Workflows list shows
 * it, so a brand's two "Get started" rows read apart.
 */
export async function gettingStartedSignUps(
  executor: DatabaseRuntime['db'],
  scope: Scope,
  snapshot: BrandVaultSnapshot,
): Promise<ReadonlyMap<string, string>> {
  const [workflows, accountOrder] = await Promise.all([
    listMixWorkflows(executor, scope),
    listAccountOrder(executor, scope),
  ]);
  const live = gettingStartedWorkflowsOf(workflows);
  const accounts = gettingStartedAccounts(snapshot, accountOrder, live);
  return new Map(
    [...gettingStartedOwners(accounts, live)].map(([workflow, account]) => [
      workflow.workflowId,
      account.accountKey,
    ]),
  );
}

/**
 * How stored rows map to the mix's slot keys: a scenario with a workflow by
 * that workflow's place (line, job, surface) and its kind; one without by
 * its situation or its alternative.
 */
function slotKeys(
  snapshot: BrandVaultSnapshot,
  workflows: readonly MixWorkflowRow[],
  accountOrder: readonly string[],
  gettingStartedWorkflows: readonly GettingStartedWorkflow[],
) {
  const accounts = gettingStartedAccounts(
    snapshot,
    accountOrder,
    gettingStartedWorkflows,
  );
  const workflowById = new Map(workflows.map((each) => [each.id, each]));
  const workflowSlotOf = (
    workflow: MixWorkflowRow,
    ask: 'named' | 'not_named',
  ): MixSlot | undefined => {
    if (workflow.byPerson)
      return {
        kind: 'person_workflow',
        productKey: workflow.productKey,
        workflowId: workflow.id,
        capabilityKey: workflow.capabilityKey,
        surface: workflow.surface,
        ask,
      };
    if (workflow.capabilityKey === null || workflow.surface === null)
      return undefined;
    const account = accounts.find(
      (each) =>
        each.productKey === workflow.productKey &&
        each.surface === workflow.surface &&
        each.capabilityKey === workflow.capabilityKey,
    );
    if (account !== undefined)
      return {
        kind: 'getting_started',
        productKey: account.productKey,
        accountKey: account.accountKey,
        surface: account.surface,
        ask,
      };
    return {
      kind: 'workflow',
      productKey: workflow.productKey,
      capabilityKey: workflow.capabilityKey,
      surface: workflow.surface,
      ask,
    };
  };
  return {
    ofScenario(row: LiveScenarioSlot): string | undefined {
      return scenarioSlotKey(row, (workflowId, ask) => {
        const workflow = workflowById.get(workflowId);
        const slot =
          workflow === undefined ? undefined : workflowSlotOf(workflow, ask);
        return slot === undefined ? undefined : slotKeyOf(slot);
      });
    },
    /** The oldest live workflow at a workflow or getting-started slot's place. */
    workflowOf(slot: MixSlot): string | undefined {
      if (slot.kind === 'person_workflow') return slot.workflowId;
      const key = slotKeyOf(slot);
      return workflows.find((workflow) => {
        const own = workflowSlotOf(
          workflow,
          slot.kind === 'standalone' || slot.kind === 'head_to_head'
            ? 'named'
            : slot.ask,
        );
        return own !== undefined && slotKeyOf(own) === key;
      })?.id;
    },
  };
}

function scenarioSlotKey(
  row: LiveScenarioSlot,
  workflowSlot: (
    workflowId: string,
    ask: 'named' | 'not_named',
  ) => string | undefined,
): string | undefined {
  if (row.workflowId !== null)
    return row.kind === 'head_to_head'
      ? undefined
      : workflowSlot(row.workflowId, row.kind);
  if (row.kind === 'not_named' && row.situationKey !== null)
    return slotKeyOf({
      kind: 'standalone',
      productKey: row.productKey,
      situationKey: row.situationKey,
    });
  if (row.kind === 'head_to_head' && row.competitorKey !== null)
    return slotKeyOf({
      kind: 'head_to_head',
      productKey: row.productKey,
      competitorKey: row.competitorKey,
    });
  return undefined;
}

/** One line's writer question: only the situations, jobs and alternatives its slots name. */
function lineQuestion(
  snapshot: BrandVaultSnapshot,
  line: SnapshotProduct,
  slots: readonly { slot: MixSlot; key: string; workflowId: string | null }[],
  context: {
    readonly surfacesOfJob: ReadonlyMap<string, ReadonlySet<SimulationSurface>>;
    readonly contentOf: (workflowId: string) => unknown;
    readonly titleOf: (workflowId: string) => string | undefined;
    readonly starterOf: (workflowId: string) => MixWorkflowRow['starter'];
  },
): MixLine {
  const situationIds = new Map<string, string>();
  const jobIds = new Map<string, string>();
  const alternativeIds = new Map<string, string>();
  const idIn = (ids: Map<string, string>, prefix: string, key: string) => {
    const known = ids.get(key);
    if (known !== undefined) return known;
    const id = `${prefix}${ids.size + 1}`;
    ids.set(key, id);
    return id;
  };
  // The code a run of the slot's workflow starts in, in words: what an ask
  // about code may refer to, and all it may refer to.
  const projectOf = (workflowId: string | null): string => {
    const starter = workflowId === null ? null : context.starterOf(workflowId);
    return starter === null
      ? 'none'
      : [starter.description, ...starter.frameworks].join(', ');
  };
  const promptSlots: AskWriterInput['slots'][number][] = [];
  const writerSlots: MixLine['slots'][number][] = [];
  slots.forEach(({ slot, key, workflowId }, index) => {
    const id = `a${index + 1}`;
    const situationKey = situationKeyOf(snapshot, slot);
    const situation =
      situationKey === null
        ? {}
        : { situation: idIn(situationIds, 's', situationKey) };
    switch (slot.kind) {
      case 'standalone':
        promptSlots.push({ id, kind: 'standalone', ...situation });
        break;
      case 'head_to_head':
        promptSlots.push({
          id,
          kind: 'head_to_head',
          alternative: idIn(alternativeIds, 'c', slot.competitorKey),
        });
        break;
      case 'getting_started':
        promptSlots.push({
          id,
          kind: `getting_started_${slot.ask}`,
          project: projectOf(workflowId),
        });
        break;
      case 'workflow': {
        const way = WAY_OF[slot.surface];
        const surfaces =
          context.surfacesOfJob.get(`${slot.productKey}:${slot.capabilityKey}`)
            ?.size ?? 0;
        promptSlots.push({
          id,
          kind: `workflow_${slot.ask}`,
          ...situation,
          job: idIn(jobIds, 'j', slot.capabilityKey),
          project: projectOf(workflowId),
          ...(way === undefined ? {} : { way, other_ways: surfaces > 1 }),
        });
        break;
      }
      case 'person_workflow': {
        // A person's workflow may name no job: its title is the job's words.
        const way = slot.surface === null ? undefined : WAY_OF[slot.surface];
        const surfaces =
          slot.capabilityKey === null
            ? 0
            : (context.surfacesOfJob.get(
                `${slot.productKey}:${slot.capabilityKey}`,
              )?.size ?? 0);
        promptSlots.push({
          id,
          kind: `workflow_${slot.ask}`,
          job: idIn(jobIds, 'j', `workflow:${slot.workflowId}`),
          project: projectOf(workflowId),
          ...(way === undefined ? {} : { way, other_ways: surfaces > 1 }),
        });
        break;
      }
    }
    writerSlots.push({
      id,
      slotKey: key,
      kind: scenarioKindOf(slot),
      competitorKey: slot.kind === 'head_to_head' ? slot.competitorKey : null,
      content:
        workflowId === null ? null : (context.contentOf(workflowId) ?? null),
    });
  });

  const wordingSources: (readonly [string, string | null])[] = [];
  const situations = [...situationIds].flatMap(([key, id]) => {
    const entity = line.situations.find((each) => each.key === key);
    const fact = entity?.facts.situation?.[0];
    if (entity === undefined || fact === undefined) return [];
    const wordings = (entity.facts.wording ?? []).map((wording, index) => {
      const wordingId = `${id}w${index + 1}`;
      wordingSources.push([
        wordingId,
        (wording.sources ?? []).find((url) => /^https?:\/\//.test(url)) ?? null,
      ]);
      return { id: wordingId, text: wording.value.text };
    });
    return [{ id, text: fact.value.text, wants: fact.value.wants, wordings }];
  });
  const jobs = [...jobIds].flatMap(([key, id]) => {
    if (key.startsWith('workflow:')) {
      const title = context.titleOf(key.slice('workflow:'.length));
      return title === undefined ? [] : [{ id, text: title, needs_first: [] }];
    }
    const job = line.capabilities.find((each) => each.key === key);
    const text = job?.facts.job?.[0]?.value.text;
    return text === undefined
      ? []
      : [
          {
            id,
            text,
            needs_first: (job?.facts.needs_first ?? []).map(
              ({ value }) => value.text,
            ),
          },
        ];
  });
  const alternatives = [...alternativeIds].map(([key, id]) => {
    const competitor = snapshot.competitors.find((each) => each.key === key);
    return {
      id,
      names: [
        ...(competitor?.facts.name ?? []).map(({ value }) => value.text),
        ...(competitor?.facts.alias ?? []).map(({ value }) => value.text),
      ],
      // A competitor is keyed by its own domain (outside research).
      website: key,
    };
  });
  const category = line.facts.category?.[0]?.value;
  const names = askNamesOf(snapshot, line.key);
  return {
    productKey: line.key,
    question: {
      line: {
        company: snapshot.company.facts.name?.[0]?.value.text ?? null,
        names,
        website: websiteOf(snapshot, line),
        need: category?.need ?? null,
        category: category?.category ?? null,
        audience: line.facts.audience?.[0]?.value.text ?? null,
      },
      situations,
      jobs,
      alternatives,
      slots: promptSlots,
    },
    slots: writerSlots,
    wordingSources,
    check: {
      productNames: names,
      need: category?.need ?? null,
      category: category?.category ?? null,
    },
  };
}

/**
 * The website a named ask writes beside a line's name: the line's own
 * website surface (its host), else the company's domain, which keys it.
 */
function websiteOf(
  snapshot: BrandVaultSnapshot,
  line: SnapshotProduct,
): string {
  const own = line.surfaces.find(({ kind }) => kind === 'website');
  return own === undefined
    ? snapshot.company.key
    : own.key.replace(/\/.*$/, '');
}
