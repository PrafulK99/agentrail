import type { BlobStore } from '@agentrail/blob-storage';
import {
  draftableCapabilities,
  readWorkflowContent,
  type BrandVaultSnapshot,
  type WorkflowContent,
  type WorkflowContentV1,
  type WorkflowProductStart,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { shareLiveWorkspaceRow } from '../../access/access-context-repository.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { endGenerating } from '../onboarding/index.js';
import type { WorkflowDraft } from '../../prompts/setup-generation/workflows.js';
import {
  findWorkflowsForCapabilities,
  insertWorkflowVersions,
  insertWorkflows,
  isLiveWorkspace,
  listGatingVersionIds,
  listStarters,
  listWorkflowVersions,
  lockWorkflowStore,
  readVersionState,
  readIntendedVersions,
  takeWorkflowVersionIds,
  type NewWorkflowVersion,
  type Scope,
  type StarterRow,
} from './repository.js';
import {
  overlayKey,
  starterNamed,
  writeOverlay,
  writeOverlayOnce,
} from './starting-state.js';
import { versionInUse } from './version-in-use.js';
import { inChunks } from './workflow-drafting.js';
import {
  diffVault,
  type CapabilityToDraft,
  type UndraftedCapability,
} from './vault-diff.js';

/**
 * Generation's side of the workflows tables: which capabilities a
 * vault version drafts for, and storing the drafts that passed the validator
 * as new versions in one transaction. Every version generation stores is
 * `gating` and goes live once its gate passes, except beside a person's
 * version, which stays in use until a person edits again: there its verdict
 * supersedes it (`recordVerdict`).
 */

export interface AcceptedWorkflow {
  readonly target: CapabilityToDraft;
  readonly draft: WorkflowDraft;
  /**
   * Version 1 as drafted, or, on the attempts path, version 2 (the
   * workflow's job and `writtenFrom: docs`), stored grounded.
   */
  readonly content: WorkflowContentV1 | WorkflowContent;
  readonly productStart: WorkflowProductStart;
  readonly browserSetup: 'playwright_mcp' | null;
}

export interface StoredWorkflowVersion {
  readonly workflowId: string;
  readonly workflowVersionId: string;
}

export interface WorkflowGenerationService {
  /** Whether the workspace is undeleted and its organization is active. */
  isLive(scope: Scope): Promise<boolean>;
  /** The workspace's newest vault version; undefined before the first. */
  currentVersionId(scope: Scope): Promise<string | undefined>;
  /**
   * What the vault version drafts for; nothing for a workspace deleted, or
   * an organization suspended, since the event was sent.
   */
  plan(
    scope: Scope,
    versionId: string,
    workflowId?: string,
    workflowVersionId?: string,
  ): Promise<{
    readonly toDraft: readonly CapabilityToDraft[];
    readonly undrafted: readonly UndraftedCapability[];
  }>;
  /**
   * The live workflows' versions from this vault version still waiting for a
   * gate: the ones just stored, and any whose gate request an earlier run
   * failed to send.
   */
  awaitingGates(scope: Scope, versionId: string): Promise<readonly string[]>;
  starters(): Promise<readonly StarterRow[]>;
  snapshot(scope: Scope, versionId: string): Promise<BrandVaultSnapshot>;
  store(
    scope: Scope,
    input: {
      readonly versionId: string;
      readonly model: string;
      readonly accepted: readonly AcceptedWorkflow[];
    },
  ): Promise<readonly StoredWorkflowVersion[]>;
  /**
   * Ends onboarding's generating step: this generation has stored its
   * workflows and scenarios. Gates still running, or a failure an earlier
   * generation recorded, do not hold it.
   */
  endOnboarding(
    scope: Scope,
  ): Promise<{ kind: 'ended' } | { kind: 'unchanged' }>;
}

export function createWorkflowGenerationService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
  /** The record bucket, where overlay files go. */
  readonly overlays: BlobStore;
  readonly now?: () => Date;
}): WorkflowGenerationService {
  const { database, snapshots, overlays, now = () => new Date() } = input;

  return {
    isLive(scope) {
      return isLiveWorkspace(database, scope);
    },

    currentVersionId(scope) {
      return snapshots.currentVersionId(scope);
    },

    endOnboarding(scope) {
      return database
        .transaction()
        .execute((tx) => endGenerating(tx, scope, { now: now() }));
    },

    awaitingGates(scope, versionId) {
      return listGatingVersionIds(database, scope, versionId);
    },

    async plan(scope, versionId, workflowId, workflowVersionId) {
      if (!(await isLiveWorkspace(database, scope)))
        return { toDraft: [], undrafted: [] };
      const [snapshot, rows] = await Promise.all([
        snapshots.readVaultSnapshot(scope, versionId),
        listWorkflowVersions(database, scope),
      ]);
      const byWorkflow = Map.groupBy(rows, (row) => row.workflowId);
      const picked = [...byWorkflow.values()].map((versions) => {
        const [first] = versions;
        if (first === undefined)
          throw new InvariantViolationError(
            'A workflow was grouped with no version.',
          );
        return { first, basis: versionInUse(versions) };
      });
      // Each vault version a basis was generated from is read once, a few at
      // a time.
      const versionIds = [
        ...new Set(
          picked.flatMap(({ basis }) =>
            basis === undefined ? [] : [basis.brandVaultVersionId],
          ),
        ),
      ];
      const read = await inChunks(versionIds, async (id) => ({
        id,
        snapshot: await snapshots.readVaultSnapshot(scope, id),
      }));
      const snapshotsById = new Map(
        read.map((each) => [each.id, each.snapshot]),
      );
      const bases = picked.map(({ first, basis }) => ({
        workflowId: first.workflowId,
        productKey: first.productKey,
        capabilityKey: first.capabilityKey,
        archived: first.archived,
        basis:
          basis === undefined
            ? undefined
            : {
                content: readWorkflowContent(basis.content),
                snapshot: snapshotOf(snapshotsById, basis.brandVaultVersionId),
              },
      }));
      if (workflowId !== undefined) {
        const workflow = picked.find(
          ({ first }) => first.workflowId === workflowId,
        );
        if (
          workflow === undefined ||
          workflow.first.archived ||
          workflow.first.capabilityKey === null
        )
          return { toDraft: [], undrafted: [] };
        const product = snapshot.products.find(
          (product) => product.key === workflow.first.productKey,
        );
        const capability = product?.capabilities.find(
          (capability) => capability.key === workflow.first.capabilityKey,
        );
        // A capability generation can draft from: one with an operation
        // or with a documented step the agent can take.
        if (
          capability === undefined ||
          product === undefined ||
          !draftableCapabilities(product).some(
            ({ key }) => key === capability.key,
          )
        )
          return { toDraft: [], undrafted: [] };
        return {
          toDraft: [
            {
              productKey: workflow.first.productKey,
              capabilityKey: workflow.first.capabilityKey,
              workflowId,
              changedFacts: [],
              ...(workflowVersionId === undefined
                ? {}
                : { intendedVersionId: workflowVersionId }),
            },
          ],
          undrafted: [],
        };
      }
      const { toDraft, undrafted } = diffVault({ snapshot, workflows: bases });
      return { toDraft, undrafted };
    },

    starters() {
      return listStarters(database);
    },

    snapshot(scope, versionId) {
      return snapshots.readVaultSnapshot(scope, versionId);
    },

    async store(scope, { versionId, model, accepted }) {
      const starters = await listStarters(database);
      const ids = await takeWorkflowVersionIds(database, accepted.length);
      // Files are written before the transaction, under ids taken first; a
      // retried step takes new ids and never overwrites a file, and a file
      // whose version turns out to be stored already is never read.
      const prepared = await inChunks(
        accepted.map((each, index) => ({ each, index })),
        async ({ each, index }) => {
          const starter = starterNamed(starters, each.draft.starter);
          const id = each.target.intendedVersionId ?? ids[index];
          if (starter === undefined || id === undefined)
            throw new InvariantViolationError(
              'A workflow version had no starter or id to store under.',
            );
          const key =
            each.draft.overlayFiles.length === 0
              ? null
              : overlayKey({ ...scope, workflowVersionId: id });
          if (key !== null) {
            if (each.target.intendedVersionId === undefined)
              await writeOverlay(overlays, key, each.draft.overlayFiles);
            else await writeOverlayOnce(overlays, key, each.draft.overlayFiles);
          }
          return { each, starter, id, key };
        },
      );

      const at = now();
      return database.transaction().execute(async (tx) => {
        // A replayed step, or an overlapping run, stores nothing twice:
        // stores take turns, a capability's workflow is reused, and a
        // version already stored from this vault version is kept as it is.
        if (!(await shareLiveWorkspaceRow(tx, scope))) return [];
        await lockWorkflowStore(tx, scope);
        const capabilityKey = (target: CapabilityToDraft) =>
          `${target.productKey}\n${target.capabilityKey}`;
        const known = await findWorkflowsForCapabilities(
          tx,
          scope,
          prepared
            .filter(({ each }) => each.target.workflowId === undefined)
            .map(({ each }) => each.target),
        );
        const created = await insertWorkflows(
          tx,
          scope,
          prepared
            .filter(
              ({ each }) =>
                each.target.workflowId === undefined &&
                !known.has(capabilityKey(each.target)),
            )
            .map(({ each }) => ({
              productKey: each.target.productKey,
              capabilityKey: each.target.capabilityKey,
              title: each.draft.title.trim(),
            })),
        );
        const workflowIdOf = (target: CapabilityToDraft): string => {
          const id =
            target.workflowId ??
            known.get(capabilityKey(target)) ??
            created.get(capabilityKey(target));
          if (id === undefined)
            throw new InvariantViolationError(
              'A drafted capability has no workflow.',
            );
          return id;
        };
        const state = await readVersionState(
          tx,
          scope,
          prepared.map(({ each }) => workflowIdOf(each.target)),
          versionId,
        );

        const intended = await readIntendedVersions(
          tx,
          scope,
          prepared.flatMap(({ each }) =>
            each.target.intendedVersionId === undefined
              ? []
              : [each.target.intendedVersionId],
          ),
        );
        const stored: StoredWorkflowVersion[] = [];
        const rows: NewWorkflowVersion[] = [];
        for (const { each, starter, id, key } of prepared) {
          const workflowId = workflowIdOf(each.target);
          const already =
            each.target.intendedVersionId === undefined
              ? state.fromVault.get(workflowId)
              : intended.get(each.target.intendedVersionId);
          if (already !== undefined) {
            stored.push({ workflowId, workflowVersionId: already.id });
            continue;
          }
          rows.push({
            id,
            workflowId,
            version: (state.newest.get(workflowId) ?? 0) + 1,
            content: each.content,
            brandVaultVersionId: versionId,
            starterRepositoryId: starter.id,
            starterRevision: starter.ref,
            overlayFilesKey: key,
            productStart: each.productStart,
            browserSetup: each.browserSetup,
            status: 'gating',
            attentionReason: null,
            statusReason: null,
            model,
            basis: each.content.schemaVersion === 2 ? 'grounded' : null,
          });
          stored.push({ workflowId, workflowVersionId: id });
        }
        await insertWorkflowVersions(tx, scope, rows, at);
        return stored;
      });
    },
  };
}

function snapshotOf(
  byId: ReadonlyMap<string, BrandVaultSnapshot>,
  versionId: string,
): BrandVaultSnapshot {
  const snapshot = byId.get(versionId);
  if (snapshot === undefined)
    throw new InvariantViolationError(
      'A workflow basis named a vault version that was not read.',
    );
  return snapshot;
}
