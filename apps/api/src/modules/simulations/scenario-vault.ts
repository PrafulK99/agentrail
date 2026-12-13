import {
  keyPlacement,
  type BrandVaultSnapshot,
  type SimulationKeyPlacement,
  type SnapshotProduct,
} from '@agentrail/contracts';

import {
  keySurfaceOf,
  mcpServersOf,
  productOf,
  type McpPreinstallProblem,
} from './assignment-building.js';

/**
 * What a scenario run takes from its workspace's vault snapshot, read the
 * same way by every launcher of scenario runs: the schedule and running a
 * scenario now.
 */

/**
 * How the run's key reaches the product's API surface, by the rule launch and
 * generation share; null when the run is given no key: the product has no
 * API surface a key variable links to, or the workspace holds no live test
 * key on it (`heldKeys`, from `listHeldKeySurfaces`), so a company we could
 * not get into gives its runs none. Undefined when the vault has no such
 * product.
 */
export function keyPlacementOf(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  heldKeys: ReadonlySet<string>,
): SimulationKeyPlacement | null | undefined {
  const product = productOf(snapshot, productKey);
  if (!product) return undefined;
  const surface = keySurfaceOf(product);
  return surface && heldKeys.has(surface.api.key)
    ? keyPlacement(surface.api)
    : null;
}

/**
 * The product's languages, in the vault's order: the product's own, then
 * those of the surfaces it sits on (its SDKs). Empty when the version holds
 * none, or no such product.
 */
export function productLanguages(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): string[] {
  const product = productOf(snapshot, productKey);
  if (!product) return [];
  return [
    ...(product.facts.language ?? []),
    ...product.surfaces.flatMap(({ facts }) => facts.language ?? []),
  ].map(({ value }) => value.language);
}

/**
 * Stands in for the run's key when a launch asks whether the product's MCP
 * servers can be preinstalled: the launch knows whether the run will be given
 * a key, not the key, which the claim reads. The entries built with it are
 * thrown away.
 */
const KEY_AT_CLAIM = 'the-key-the-claim-gives';

/**
 * Why the product's MCP servers could not be preinstalled in a run given a
 * key (`keyGiven`) or none, by the rule the claim builds them with;
 * undefined when they can be, so a launch never writes a run whose build
 * would fail.
 */
export function mcpPreinstallProblemOf(
  product: SnapshotProduct,
  keyGiven: boolean,
): McpPreinstallProblem | undefined {
  const built = mcpServersOf(product, keyGiven ? KEY_AT_CLAIM : undefined);
  return built.kind === 'built' ? undefined : built;
}
