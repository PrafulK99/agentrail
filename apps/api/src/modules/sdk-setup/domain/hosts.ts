import {
  type BrandVaultSnapshot,
  SDK_SETUP_LIST_MAX,
  sdkSetupHostSchema,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

import type { DiscoveredService } from './discovery.js';
import { byCodeUnits } from './discovery.js';

/**
 * Where a repository's services are served, from two sources: its GitHub production
 * deployments, and the workspace's Brand Vault. Discovery proposes; the
 * Admin corrects a host at review, and with it every contract inferred from
 * it. Pure.
 */

/** The Brand Vault's hosts, by which side of a product they belong to. */
export interface VaultHosts {
  /** `host` facts of `website`, `web_app` and `docs` surfaces: what pages are served on. */
  readonly sites: readonly string[];
  /** `base_url` of `api` surfaces and remote `transport` URLs of `mcp_server` surfaces. */
  readonly servers: readonly string[];
}

/** One live production deployment's host, with its environment's name. */
export interface DeploymentHost {
  readonly environment: string;
  readonly host: string;
}

export interface AssignedHosts {
  readonly hosts: readonly string[];
  readonly from: 'github_deployment' | 'brand_vault';
}

/** A host the snapshot can carry, from an address or a bare name; null for none. */
export function serviceHostOf(address: string): string | null {
  const host = hostOf(address);
  if (host === null || !host.includes('.')) return null;
  return sdkSetupHostSchema.safeParse(host).success ? host : null;
}

function unique(hosts: Iterable<string | null>): string[] {
  return [
    ...new Set([...hosts].filter((host): host is string => host !== null)),
  ].sort(byCodeUnits);
}

/**
 * The hosts the Brand Vault holds for the company and its products, not
 * its competitors. PR checks' `surface-matching.ts` matches against hosts
 * already known and proposes none, so this reads the facts itself.
 */
export function vaultHostsOf(snapshot: BrandVaultSnapshot): VaultHosts {
  const surfaces = [snapshot.company, ...snapshot.products].flatMap(
    (owner) => owner.surfaces,
  );
  const sites = surfaces
    .filter(
      (surface) =>
        surface.kind === 'website' ||
        surface.kind === 'web_app' ||
        surface.kind === 'docs',
    )
    .flatMap((surface) => surface.facts.host ?? [])
    .map((fact) => serviceHostOf(fact.value.host));
  const apis = surfaces
    .filter((surface) => surface.kind === 'api')
    .flatMap((surface) => surface.facts.base_url ?? [])
    .filter((fact) => fact.value.environment === 'live')
    .map((fact) => serviceHostOf(fact.value.url));
  const mcp = surfaces
    .filter((surface) => surface.kind === 'mcp_server')
    .flatMap((surface) => surface.facts.transport ?? [])
    .map((fact) =>
      fact.value.kind === 'remote' ? serviceHostOf(fact.value.url) : null,
    );
  return { sites: unique(sites), servers: unique([...apis, ...mcp]) };
}

/** Vercel names a monorepo project's production `Production – <project>`. */
const PROJECT_PRODUCTION = /^Production – (.+)$/u;

interface Folder {
  readonly appPath: string;
  /** The names a deployment's project or a host's first label can call it by. */
  readonly names: ReadonlySet<string>;
  /** A browser site or an edge: served pages, so the vault's site hosts. */
  readonly side: 'site' | 'server';
}

function foldersOf(
  repositoryName: string,
  services: readonly DiscoveredService[],
): Folder[] {
  const byPath = new Map<string, DiscoveredService[]>();
  for (const service of services) {
    if (service.kind === 'cli') continue;
    byPath.set(service.appPath, [
      ...(byPath.get(service.appPath) ?? []),
      service,
    ]);
  }
  return [...byPath].map(([appPath, folderServices]) => {
    const folderName =
      appPath === '.'
        ? repositoryName
        : appPath.slice(appPath.lastIndexOf('/') + 1);
    const names = new Set(
      [folderName, ...folderServices.map((one) => one.serviceName)].map(
        (name) => name.replace(/^@[^/]+\//u, '').toLowerCase(),
      ),
    );
    const site = folderServices.some(
      (one) => one.kind === 'browser' || one.kind === 'edge',
    );
    return { appPath, names, side: site ? 'site' : 'server' };
  });
}

function firstLabel(host: string): string {
  return host.slice(0, host.indexOf('.'));
}

/**
 * The hosts each folder of the repository serves, by folder; a folder with
 * none proposed is left out, and the Admin types its hosts. Every browser,
 * edge and server service of a folder serves the folder's hosts (a Next.js
 * app's three), and a command-line tool gets none here: the planner proposes
 * its origins from the servers it can reach.
 *
 * - A production deployment named for a project (`Production – dashboard`)
 *   goes to the folder whose name or package name is that project; plain
 *   `Production` to the repository's only deployable folder.
 * - A folder no deployment named takes the vault's hosts of its side whose
 *   first label is its name (`docs.example.com` for `apps/docs`); failing
 *   that, the side's one host when the repository has one folder of that
 *   side and the vault one host.
 */
export function assignHosts(input: {
  readonly repositoryName: string;
  readonly services: readonly DiscoveredService[];
  /** Null when the installation cannot read deployments. */
  readonly deployments: readonly DeploymentHost[] | null;
  /** Null when the workspace has no published Brand Vault. */
  readonly vault: VaultHosts | null;
}): ReadonlyMap<string, AssignedHosts> {
  const folders = foldersOf(input.repositoryName, input.services);
  const assigned = deploymentHostsOf(folders, input.deployments ?? []);
  if (input.vault !== null) {
    addVaultHosts(assigned, folders, 'site', input.vault.sites);
    addVaultHosts(assigned, folders, 'server', input.vault.servers);
  }
  return assigned;
}

/** The folder a production deployment serves, if the repository says. */
function deployedFolder(
  folders: readonly Folder[],
  environment: string,
): Folder | undefined {
  const project = PROJECT_PRODUCTION.exec(environment)?.[1];
  if (project !== undefined)
    return folders.find((one) => one.names.has(project.toLowerCase()));
  return folders.length === 1 ? folders[0] : undefined;
}

function deploymentHostsOf(
  folders: readonly Folder[],
  deployments: readonly DeploymentHost[],
): Map<string, AssignedHosts> {
  const byFolder = new Map<string, Set<string>>();
  for (const deployment of deployments) {
    const folder = deployedFolder(folders, deployment.environment);
    if (folder === undefined) continue;
    const hosts = byFolder.get(folder.appPath) ?? new Set<string>();
    hosts.add(deployment.host);
    byFolder.set(folder.appPath, hosts);
  }
  return new Map(
    [...byFolder].map(([appPath, hosts]) => [
      appPath,
      {
        hosts: unique(hosts).slice(0, SDK_SETUP_LIST_MAX),
        from: 'github_deployment',
      },
    ]),
  );
}

/** One side's vault hosts, to the folders of that side no deployment named. */
function addVaultHosts(
  assigned: Map<string, AssignedHosts>,
  folders: readonly Folder[],
  side: Folder['side'],
  candidates: readonly string[],
): void {
  const open = folders.filter(
    (folder) => folder.side === side && !assigned.has(folder.appPath),
  );
  let labelled = false;
  for (const folder of open) {
    const hosts = candidates.filter((host) =>
      folder.names.has(firstLabel(host)),
    );
    if (hosts.length === 0) continue;
    labelled = true;
    assigned.set(folder.appPath, {
      hosts: hosts.slice(0, SDK_SETUP_LIST_MAX),
      from: 'brand_vault',
    });
  }
  const [only] = open;
  const [host] = candidates;
  if (labelled || open.length !== 1 || candidates.length !== 1) return;
  if (only !== undefined && host !== undefined)
    assigned.set(only.appPath, { hosts: [host], from: 'brand_vault' });
}
