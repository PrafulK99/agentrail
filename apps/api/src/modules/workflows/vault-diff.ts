import {
  draftableCapabilities,
  factCitesOf,
  topCapabilities,
  topProducts,
  type BrandVaultSnapshot,
  type WorkflowContent,
} from '@agentrail/contracts';

import { alternativesOf, indexSnapshotFacts } from './workflow-content.js';

/**
 * Which capabilities a vault version should draft for. Each workflow is
 * compared on the version it was last generated from: its ready version, or,
 * when it has none, its newest version that isn't superseded, so a workflow
 * whose only version needs attention still gets a new draft when the vault
 * fixes what it cites.
 *
 * - every cited fact has the same value: left alone;
 * - a cited fact changed value or left the snapshot: drafted again (beside a
 *   person's version the draft is never used, and its verdict supersedes it);
 * - a capability with no workflow, archived ones included (a deleted
 *   workflow is not recreated): drafted;
 * - a capability with neither an operation on any surface nor a
 *   documented step the agent can take: no workflow, listed as "no
 *   operations known" (decision F, widened to every product 2026-11-09),
 *   in every product since 2026-11-16 (no more drafts from the job alone).
 *
 * Only the top products' top capabilities are drafted (the shared top-N rule,
 * `topProducts` and `topCapabilities`). A workflow whose capability has
 * dropped out of the top keeps its versions and is not drafted again (the
 * user, 2026-11-04).
 */

export interface WorkflowBasis {
  readonly workflowId: string;
  readonly productKey: string;
  /** Null for a person's workflow with no capability: never drafted again. */
  readonly capabilityKey: string | null;
  readonly archived: boolean;
  /** The version it was last generated from, and that version's snapshot. */
  readonly basis:
    | {
        readonly content: WorkflowContent;
        readonly snapshot: BrandVaultSnapshot;
      }
    | undefined;
}

export interface CapabilityToDraft {
  readonly intendedVersionId?: string;
  readonly productKey: string;
  readonly capabilityKey: string;
  /** The workflow the draft becomes a new version of; absent for a new capability. */
  readonly workflowId?: string;
  readonly changedFacts: readonly string[];
}

/** A top capability not drafted, and why. */
export interface UndraftedCapability {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly reason: 'no_sourced_step';
}

export interface VaultDiff {
  readonly toDraft: readonly CapabilityToDraft[];
  /**
   * Top capabilities whose draft could name nothing the validator can match
   * a step on, so a draft is sure to be refused: never sent to the model
   * (2026-11-09: 216 such drafts on four local chains, about $7 of Opus).
   */
  readonly undrafted: readonly UndraftedCapability[];
  readonly noOperationsKnown: readonly {
    readonly productKey: string;
    readonly capabilityKey: string;
  }[];
}

/**
 * Whether a draft for the capability can name a sourced step the validator
 * matches (workflow-validator.ts): its own operation or documented step with a
 * match, or, as its draft is given them, an operation of its product. A
 * surface's package, binary, MCP server or host only adds a way in beside one
 * (2026-11-16), so it no longer makes a capability draftable.
 */
export function hasRecognisableStep(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  capabilityKey: string,
): boolean {
  const product = snapshot.products.find(({ key }) => key === productKey);
  const capability = product?.capabilities.find(
    ({ key }) => key === capabilityKey,
  );
  if (product === undefined || capability === undefined) return false;
  const facts = indexSnapshotFacts(snapshot);
  const candidates = [
    ...(capability.facts.documented_step ?? []),
    ...product.capabilities.flatMap(({ facts }) => facts.operation ?? []),
  ].map(({ id }) => id);
  return candidates.some(
    (id) => alternativesOf(snapshot, facts.get(id)).length > 0,
  );
}

export function diffVault(input: {
  readonly snapshot: BrandVaultSnapshot;
  readonly workflows: readonly WorkflowBasis[];
}): VaultDiff {
  const facts = indexSnapshotFacts(input.snapshot);
  const toDraft: CapabilityToDraft[] = [];
  const undrafted: UndraftedCapability[] = [];
  const recognisable = (productKey: string, capabilityKey: string) => {
    if (hasRecognisableStep(input.snapshot, productKey, capabilityKey))
      return true;
    undrafted.push({
      productKey,
      capabilityKey,
      reason: 'no_sourced_step',
    });
    return false;
  };
  const noOperationsKnown: { productKey: string; capabilityKey: string }[] = [];
  // A capability with an operation or a documented step the agent can take
  // (`draftableCapabilities`).
  const withOperations = new Set(
    input.snapshot.products.flatMap((product) =>
      draftableCapabilities(product).map(
        (capability) => `${product.key}\n${capability.key}`,
      ),
    ),
  );

  const inTop = new Set(
    topProducts(input.snapshot).flatMap((product) =>
      topCapabilities(product).map(
        (capability) => `${product.key}\n${capability.key}`,
      ),
    ),
  );

  for (const workflow of input.workflows) {
    if (workflow.archived || workflow.capabilityKey === null) continue;
    if (workflow.basis === undefined) continue;
    // A capability left with no operation, gone from the vault, or out of
    // the top has nothing to draft (listed below when it has no operation).
    if (!inTop.has(`${workflow.productKey}\n${workflow.capabilityKey}`))
      continue;
    const before = indexSnapshotFacts(workflow.basis.snapshot);
    // Steps cite every fact their matches and signals were read from; a
    // seed names its operation.
    const cited = new Set([
      ...workflow.basis.content.steps.flatMap(factCitesOf),
      ...workflow.basis.content.seed.map(({ operation }) => operation),
      ...(workflow.basis.content.personFirst ?? []).flatMap(
        ({ cites }) => cites,
      ),
    ]);
    const changedFacts = [...cited].filter((id) => {
      const now = facts.get(id);
      return (
        now === undefined ||
        JSON.stringify(now.value) !== JSON.stringify(before.get(id)?.value)
      );
    });
    if (changedFacts.length === 0) continue;
    if (!recognisable(workflow.productKey, workflow.capabilityKey)) continue;
    toDraft.push({
      productKey: workflow.productKey,
      capabilityKey: workflow.capabilityKey,
      workflowId: workflow.workflowId,
      changedFacts,
    });
  }

  const covered = new Set(
    input.workflows.flatMap((workflow) =>
      workflow.capabilityKey === null
        ? []
        : [`${workflow.productKey}\n${workflow.capabilityKey}`],
    ),
  );
  for (const product of input.snapshot.products) {
    for (const capability of product.capabilities) {
      if (!withOperations.has(`${product.key}\n${capability.key}`)) {
        noOperationsKnown.push({
          productKey: product.key,
          capabilityKey: capability.key,
        });
        continue;
      }
      if (covered.has(`${product.key}\n${capability.key}`)) continue;
      if (!inTop.has(`${product.key}\n${capability.key}`)) continue;
      if (!recognisable(product.key, capability.key)) continue;
      toDraft.push({
        productKey: product.key,
        capabilityKey: capability.key,
        changedFacts: [],
      });
    }
  }

  return { toDraft, undrafted, noOperationsKnown };
}
