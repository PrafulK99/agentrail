/**
 * Match a repository to the workspace's Brand Vault surfaces. Pure: the caller reads
 * every `package.json` at the head commit, the hosts of the repository's
 * production deployments and the vault's current snapshot.
 *
 * - a `package.json` `name` equal to a `registry_package` fact with registry
 *   `npm` → the surface holding that fact (an SDK, CLI or MCP server, by the
 *   surface's own kind);
 * - a Production deployment host equal to a `docs` surface's `host` fact →
 *   that docs surface, unless the fact sits under a path on a domain the
 *   company only shares (github.com/acme/tool/wiki), which no deployment
 *   host names;
 * - a Production deployment host equal to the host of an MCP server's remote
 *   `transport` URL → that MCP server.
 *
 * A monorepo can match several surfaces; every one is returned. Only the
 * workspace's own surfaces count, never a competitor's.
 */
import type {
  BrandSurfaceKind,
  BrandVaultSnapshot,
  SnapshotSurface,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { sharedDomainsOf } from '../../../domain/product-hosts.js';

interface MatchedSurfaceBase {
  /**
   * The product the surface sits under, or null when it sits on the company:
   * every product of the workspace uses a company surface
   * (`productOf`, simulations/assignment-building.ts).
   */
  readonly productKey: string | null;
  readonly surfaceKind: BrandSurfaceKind;
  readonly entityKey: string;
}

/** A surface matched through `package.json`: its npm package. */
export interface PackageMatch extends MatchedSurfaceBase {
  readonly package: string;
}

/**
 * A surface matched through a Production deployment: the host, and for docs
 * the path scope of its `host` fact when the fact has one (`mailer.example.com` under
 * `/docs`); for an MCP server, its endpoint's path (`/mcp`).
 */
export interface HostMatch extends MatchedSurfaceBase {
  readonly host: string;
  readonly path?: string;
}

export type MatchedSurface = PackageMatch | HostMatch;

export interface RepositoryAtHead {
  /** Every `package.json` at the head commit, as text: one per package of a monorepo. */
  readonly packageJsons: readonly string[];
  /** Hosts of the live deployments of the repository's production environments. */
  readonly productionHosts: readonly string[];
}

/** Every surface of the workspace the repository matches, in vault order. */
export function matchSurfaces(
  repository: RepositoryAtHead,
  snapshot: BrandVaultSnapshot,
): MatchedSurface[] {
  const packageNames = new Set(
    repository.packageJsons.flatMap((text) => {
      const name = packageNameOf(text);
      return name === null ? [] : [name];
    }),
  );
  const hosts = new Set(
    repository.productionHosts.map((host) => host.toLowerCase()),
  );
  const owned: { productKey: string | null; surface: SnapshotSurface }[] = [
    ...snapshot.company.surfaces.map((surface) => ({
      productKey: null,
      surface,
    })),
    ...snapshot.products.flatMap((product) =>
      product.surfaces.map((surface) => ({
        productKey: product.key,
        surface,
      })),
    ),
  ];

  const shared = new Set(sharedDomainsOf(snapshot));
  return owned.flatMap(({ productKey, surface }): MatchedSurface[] => {
    const base = {
      productKey,
      surfaceKind: surface.kind,
      entityKey: surface.key,
    };
    const byPackage = (surface.facts.registry_package ?? [])
      .filter(
        ({ value }) =>
          value.registry === 'npm' &&
          packageNames.has(value.package.toLowerCase()),
      )
      .map(({ value }): MatchedSurface => ({
        ...base,
        package: value.package,
      }));
    const byDocsHost =
      surface.kind === 'docs'
        ? (surface.facts.host ?? [])
            .filter(
              ({ value }) =>
                hosts.has(value.host.toLowerCase()) &&
                // A docs site under a path on a domain the company only
                // shares (github.com/acme/tool/wiki) is never a
                // deployment's host: a deployment names a host, never that
                // path (the one rule, `sharedDomainsOf`). Any other docs
                // host matches as before, its path kept (mailer.example.com/docs,
                // nextjs.org/docs for Vercel).
                !(
                  (value.path ?? '').replace(/\/+$/u, '') !== '' &&
                  shared.has(
                    registrableDomain(`https://${value.host}`, {
                      privateSuffixes: true,
                    }) ?? '',
                  )
                ),
            )
            .map(({ value }): MatchedSurface => ({
              ...base,
              host: value.host.toLowerCase(),
              ...(value.path === undefined ? {} : { path: value.path }),
            }))
        : [];
    const byTransportHost =
      surface.kind === 'mcp_server'
        ? (surface.facts.transport ?? []).flatMap(
            ({ value }): MatchedSurface[] => {
              if (value.kind !== 'remote' || !URL.canParse(value.url)) {
                return [];
              }
              const address = new URL(value.url);
              const host = address.hostname.toLowerCase();
              // The endpoint's path: `tools/list` is asked there, on live
              // and on the preview.
              return hosts.has(host)
                ? [{ ...base, host, path: address.pathname }]
                : [];
            },
          )
        : [];
    return [...byPackage, ...byDocsHost, ...byTransportHost];
  });
}

/**
 * `package.json`'s `name`, lower-cased as npm names are; null when there is
 * no name, or when the file is not JSON: a monorepo keeps such files as test
 * fixtures, and npm could not publish a package from one.
 */
function packageNameOf(packageJson: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJson);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'name' in parsed &&
    typeof parsed.name === 'string'
  ) {
    return parsed.name.toLowerCase();
  }
  return null;
}
