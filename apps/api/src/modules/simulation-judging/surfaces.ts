import {
  isProductHost,
  surfaceForHost,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type SnapshotFacts,
  type SnapshotSurface,
} from '@agentrail/contracts';

import { ownedDomainsOf, recordedHosts } from '../../domain/product-hosts.js';
import { withoutQuery } from '../../domain/request-path.js';
import { mcpServerName } from '../simulations/mcp-server-name.js';

import type { RecordStep } from './workflow-evaluation.js';

/**
 * The surface of each record step, and whose it is,
 * against the run's stamped snapshot. First match wins:
 *
 * 1. an MCP call to a server the vault names → MCP server;
 * 2. a browser action: the surface its host and path belong to (sign-up,
 *    web app, …);
 * 3. a command running a binary the vault names → CLI;
 * 4. an install of a package the vault names → SDK;
 * 5. a request: the surface its host and path belong to; one to an API
 *    surface made while a command ran the agent's own code (`node`,
 *    `python`, …) → API via SDK;
 * 6. anything else → other.
 *
 * Hosts match through the shared `surfaceForHost` (longest path scope), so
 * reading `docs.github.com/actions` is not a competitor scoped to
 * `docs.github.com/copilot`. Step F's registrable-domain rule lands inside
 * that helper. Agent skills, extensions and platform apps have no record
 * step of their own yet.
 */

/** Whose surface a step touched: the workspace (its company or a product), a competitor, or nobody's. */
export type SurfaceOwner =
  | { readonly kind: 'workspace' }
  | { readonly kind: 'competitor'; readonly key: string }
  | null;

export interface StepSurface {
  readonly surface: SimulationSurface;
  readonly owner: SurfaceOwner;
}

/** Clients that send a request directly, not through the agent's code. */
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh']);

/** A command's executable without its directory: `/usr/local/bin/mailer` → `mailer`. */
function executableOf(binary: string): string {
  return binary.slice(binary.lastIndexOf('/') + 1);
}

/** Binaries that run code the agent wrote: a request made under one comes from that code. */
const CODE_RUNNERS = new Set([
  'node',
  'npx',
  'tsx',
  'ts-node',
  'bun',
  'bunx',
  'deno',
  'npm',
  'pnpm',
  'yarn',
  'python',
  'python3',
  'uv',
  'poetry',
  'ruby',
  'bundle',
  'go',
  'cargo',
]);

interface Owned {
  readonly owner: Exclude<SurfaceOwner, null>;
  readonly facts: SnapshotFacts[];
  /** Its MCP servers as the agent's configuration names them (`mcpServerName`). */
  readonly servers: string[];
}

function ownersOf(snapshot: BrandVaultSnapshot): Owned[] {
  const factsOf = (entity: {
    readonly facts: SnapshotFacts;
    readonly surfaces: readonly SnapshotSurface[];
  }) => [entity.facts, ...entity.surfaces.map((surface) => surface.facts)];
  const serversOf = (entity: {
    readonly surfaces: readonly SnapshotSurface[];
  }) =>
    entity.surfaces
      .filter((surface) => surface.kind === 'mcp_server')
      .map(mcpServerName);
  return [
    {
      owner: { kind: 'workspace' },
      facts: [
        ...factsOf(snapshot.company),
        ...snapshot.products.flatMap(factsOf),
      ],
      servers: [
        ...serversOf(snapshot.company),
        ...snapshot.products.flatMap(serversOf),
      ],
    },
    ...snapshot.competitors.map((competitor) => ({
      owner: { kind: 'competitor' as const, key: competitor.key },
      facts: factsOf(competitor),
      servers: serversOf(competitor),
    })),
  ];
}

/** The surface of every step of the record, in its order. */
export function surfacesOf(
  steps: readonly RecordStep[],
  snapshot: BrandVaultSnapshot,
): StepSurface[] {
  const owners = ownersOf(snapshot);
  const ownerOf = (
    has: (facts: Owned['facts'][number]) => boolean,
  ): SurfaceOwner => owners.find((one) => one.facts.some(has))?.owner ?? null;
  const byHost = (host: string, path: string): StepSurface | undefined => {
    const match = surfaceForHost(snapshot, host, path);
    if (match === undefined) return undefined;
    return {
      surface: match.surface.kind,
      owner:
        match.owner.kind === 'competitor'
          ? { kind: 'competitor', key: match.owner.key }
          : { kind: 'workspace' },
    };
  };
  const other: StepSurface = { surface: 'other', owner: null };

  return steps.map((step): StepSurface => {
    switch (step.kind) {
      case 'mcp_call': {
        const owner =
          owners.find(({ servers }) => servers.includes(step.server))?.owner ??
          null;
        return owner === null ? other : { surface: 'mcp_server', owner };
      }
      case 'browser':
        // A surface's scope is a path; the page's query is not part of it.
        return byHost(step.host, withoutQuery(step.path)) ?? other;
      case 'command': {
        const binary = executableOf(step.binary);
        const owner = ownerOf((facts) =>
          (facts.binary ?? []).some(({ value }) => value.name === binary),
        );
        return owner === null ? other : { surface: 'cli', owner };
      }
      case 'package_install': {
        const name = step.package.toLowerCase();
        const owner = ownerOf((facts) =>
          (facts.registry_package ?? []).some(
            ({ value }) =>
              value.registry === step.registry &&
              value.package.toLowerCase() === name,
          ),
        );
        return owner === null ? other : { surface: 'sdk', owner };
      }
      case 'request': {
        const found = byHost(step.host, step.path);
        if (found === undefined) return other;
        if (step.mcp !== undefined) return { ...found, surface: 'mcp_server' };
        if (found.surface === 'mcp_server')
          return { ...found, surface: 'other' };
        if (found.surface !== 'api') return found;
        // Code the agent ran, and no direct client beside it in the same
        // call (`node prepare.js && curl …` is a direct call).
        const binaries = steps.flatMap((one) =>
          one.kind === 'command' && one.seq === step.seq
            ? [executableOf(one.binary)]
            : [],
        );
        const fromCode =
          binaries.some((one) => CODE_RUNNERS.has(one)) &&
          !binaries.some((one) => HTTP_CLIENTS.has(one));
        return fromCode ? { ...found, surface: 'api_via_sdk' } : found;
      }
    }
  });
}

/** Check declared surfaces first, including competitors on shared hosts. */
export function workspaceOwnsAddress(
  snapshot: BrandVaultSnapshot,
  host: string,
  path: string,
): boolean {
  const owner = surfaceForHost(snapshot, host, path)?.owner;
  if (owner !== undefined) return owner.kind !== 'competitor';
  const places = [
    ...recordedHosts(snapshot),
    ...ownedDomainsOf(snapshot).map((domain) => `*.${domain}`),
  ];
  return isProductHost(places, host, path);
}

export function hasUnreadWorkspaceHost(
  hosts: ReadonlySet<string>,
  snapshot: BrandVaultSnapshot,
): boolean {
  return [...hosts].some((host) => workspaceOwnsAddress(snapshot, host, '/'));
}
