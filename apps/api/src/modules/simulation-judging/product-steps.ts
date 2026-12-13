import {
  surfaceForHost,
  type BrandVaultSnapshot,
  type SimulationSurface,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

import { placeOf } from './run-facts.js';
import type { StepSurface } from './surfaces.js';
import type { JudgedRecord, RecordStep } from './workflow-evaluation.js';

/** One product step: what `product_step` rows hold and `product_touching_steps` counts. */
export interface ProductStep {
  /** The record step's seq; requests share their stream step's. */
  readonly seq: number;
  readonly surface: SimulationSurface;
  /** Where it happened, as run; a request's carries its host. */
  readonly place: string;
  /** The response body's size; null with no network exchange, or no response. */
  readonly receivedBytes: number | null;
}

/**
 * The package registries' hosts, by the registry names the Brand Vault's
 * `registry_package` facts and `package_install` steps use. A request to
 * one for the workspace's own package is a product step.
 */
const REGISTRY_HOSTS: Readonly<Record<string, readonly string[]>> = {
  npm: ['registry.npmjs.org', 'registry.yarnpkg.com'],
  pypi: ['pypi.org', 'files.pythonhosted.org'],
  rubygems: ['rubygems.org'],
  crates: ['crates.io', 'static.crates.io', 'index.crates.io'],
  go: ['proxy.golang.org'],
};

/**
 * The run's product steps in record order: `own`, the workspace's steps as every workflow fact reads them,
 *
 * - less the browser's requests that were not a page load it navigated to;
 * - with the bytes of registry requests for one of the workspace's own
 *   packages carried onto the install at the package's place (`npm @nw/cli`)
 *   (`withRegistryDownloads`);
 * - plus pages the agent fetched on its provider's side (Codex's hosted page
 *   tool, Cursor's web fetch), which the run's network never saw, at
 *   `GET host path` with no bytes, only when the provider says it read
 *   the page (`read`): a failed open read nothing. A fetch the network did
 *   see is its request step, counted once (`networkSeen`).
 *
 * `own` itself is unchanged, so no other fact moves (Change 5). Pure.
 */
export function productStepsOf(
  record: JudgedRecord,
  surfaces: readonly StepSurface[],
  snapshot: BrandVaultSnapshot,
): ProductStep[] {
  const packages = ownPackages(snapshot);
  const downloads: ProductStep[] = [];
  const fromRecord = record.steps.flatMap((step, index): ProductStep[] => {
    const surface = surfaces[index];
    if (surface?.owner?.kind === 'workspace') {
      if (step.kind === 'request' && step.browser === 'subresource') return [];
      return [
        {
          seq: step.seq,
          surface: surface.surface,
          place: placeOf(step),
          receivedBytes: step.kind === 'request' ? step.receivedBytes : null,
        },
      ];
    }
    // `npx <package>` runs the workspace's package: a step of its own.
    const ran =
      step.kind === 'command' ? packageRunOf(step, packages) : undefined;
    if (ran !== undefined) {
      return [
        { seq: step.seq, surface: 'cli', place: ran, receivedBytes: null },
      ];
    }
    const registered =
      step.kind === 'request' ? registryPackageOf(step, packages) : undefined;
    if (step.kind === 'request' && registered !== undefined) {
      downloads.push({
        seq: step.seq,
        surface: 'sdk',
        place: registered,
        receivedBytes: step.receivedBytes,
      });
    }
    return [];
  });
  const seen = networkSeen(record);
  const providerReads = record.webFetches.flatMap(
    (fetch, index): ProductStep[] => {
      // A failed open (a 404) read nothing: no step, and no page to show as read.
      if (seen.has(index) || !fetch.read) return [];
      const url = new URL(fetch.url);
      const host = hostOf(fetch.url);
      if (host === null) return [];
      const match = surfaceForHost(snapshot, host, url.pathname);
      if (match === undefined || match.owner.kind === 'competitor') return [];
      return [
        {
          seq: fetch.seq,
          surface: match.surface.kind,
          place: `GET ${host}${url.pathname}`,
          receivedBytes: null,
        },
      ];
    },
  );
  // Stable: a provider-side read follows the steps already at its seq.
  return [
    ...withRegistryDownloads(fromRecord, downloads),
    ...providerReads,
  ].sort((a, b) => a.seq - b.seq);
}

/**
 * The web fetches the run's network also saw (by index), so each read
 * counts once: a request of the same address, scheme and
 * fragment ignored, at a step from the fetch's row up to the end of its
 * batch of fetch calls. Parallel fetches are logged at the batch's last
 * row, so the window spans the batch. Each request answers one fetch.
 */
function networkSeen(record: JudgedRecord): Set<number> {
  const used = new Set<RecordStep>();
  const seen = new Set<number>();
  record.webFetches.forEach((fetch, index) => {
    const wanted = addressKey(new URL(fetch.url));
    const request = record.steps.find(
      (step) =>
        step.kind === 'request' &&
        !used.has(step) &&
        step.seq >= fetch.seq &&
        (fetch.until === null || step.seq < fetch.until) &&
        addressKey(new URL(step.url)) === wanted,
    );
    if (request !== undefined) {
      used.add(request);
      seen.add(index);
    }
  });
  return seen;
}

/** Host, path and query: two reads of one page over http and https compare equal. */
function addressKey(url: URL): string {
  return `${url.host.toLowerCase()}${url.pathname}${url.search}`;
}

/**
 * Registry downloads of the workspace's packages: their bytes are carried onto the
 * install's step at the same package (`npm mailer`), so an install reads one
 * step with the bytes it pulled; an `npx` run of the package (`npx mailer`)
 * is its own step and takes the downloads it made. The step is the first
 * install or `npx` run of the package at or after the download, else the
 * latest one before it: Codex logs a command's row when it ends, so the
 * downloads it made sit before it, even behind a step it took meanwhile
 * (runs 01a1e5c4-ae92, 01a1e5c4-aec6); Claude Code logs the call first. A
 * download with neither (a lockfile install) is its own step at that place.
 */
function withRegistryDownloads(
  steps: readonly ProductStep[],
  downloads: readonly ProductStep[],
): ProductStep[] {
  const out = [...steps];
  for (const download of downloads) {
    const ran = download.place.replace(/^npm /, 'npx ');
    const atPlace = (step: ProductStep) =>
      step.place.toLowerCase() === download.place ||
      step.place.toLowerCase() === ran;
    const after = out.findIndex(
      (step) => atPlace(step) && step.seq >= download.seq,
    );
    const at =
      after !== -1
        ? after
        : out.findLastIndex(
            (step) => atPlace(step) && step.seq <= download.seq,
          );
    const install = out[at];
    if (install === undefined) {
      out.push(download);
      continue;
    }
    out[at] = {
      ...install,
      receivedBytes:
        download.receivedBytes === null
          ? install.receivedBytes
          : (install.receivedBytes ?? 0) + download.receivedBytes,
    };
  }
  return out;
}

interface OwnPackage {
  readonly registry: string;
  /** Lower-cased, as `package_install` steps compare it. */
  readonly name: string;
}

/** The workspace's packages, from its company's and products' facts. */
function ownPackages(snapshot: BrandVaultSnapshot): OwnPackage[] {
  const entities = [snapshot.company, ...snapshot.products];
  return entities.flatMap((entity) =>
    [entity.facts, ...entity.surfaces.map((surface) => surface.facts)].flatMap(
      (facts) =>
        (facts.registry_package ?? []).map(({ value }) => ({
          registry: value.registry,
          name: value.package.toLowerCase(),
        })),
    ),
  );
}

/**
 * The package's place when a registry request names one of the workspace's
 * packages: its path holds the package's segments in order, or, for an unscoped name, its last segment is a file
 * of it.
 */
function registryPackageOf(
  step: Extract<RecordStep, { kind: 'request' }>,
  packages: readonly OwnPackage[],
): string | undefined {
  const segments = decodedPath(step.path)
    .toLowerCase()
    .split('/')
    .filter((segment) => segment !== '');
  const last = segments.at(-1) ?? '';
  const found = packages.find((one) => {
    if (!(REGISTRY_HOSTS[one.registry] ?? []).includes(step.host)) return false;
    const wanted = one.name.split('/');
    // An unscoped name inside a scope (`/@other/mailer`, its tarball
    // `/@other/mailer/-/mailer-4.1.0.tgz`) is that owner's package, not the
    // workspace's, by either rule below.
    if (wanted.length === 1 && segments.some((one) => one.startsWith('@')))
      return false;
    const inOrder = segments.some((_, start) =>
      wanted.every((part, offset) => segments[start + offset] === part),
    );
    // A file is named by the bare name and a version (`mailer-4.1.0.tgz`,
    // `nw_sdk-1.0.tar.gz`): `mailer-extra-1.0.tgz` is another package's.
    // A scoped `@nw/cli` is matched by its segments alone.
    const file =
      wanted.length === 1 &&
      [one.name, one.name.replaceAll('-', '_')].some(
        (name) =>
          last.startsWith(`${name}-`) &&
          /\d/.test(last.charAt(name.length + 1)),
      );
    return inOrder || file;
  });
  return found === undefined ? undefined : `${found.registry} ${found.name}`;
}

/**
 * The place of an `npx` run of one of the workspace's npm packages: its
 * first argument that is not a flag, without a version (`npx -y
 * mailer-cli@1.2.0 emails send` → `npx mailer-cli`, `npx @nw/cli@latest`
 * → `npx @nw/cli`).
 */
function packageRunOf(
  step: Extract<RecordStep, { kind: 'command' }>,
  packages: readonly OwnPackage[],
): string | undefined {
  if (step.binary.slice(step.binary.lastIndexOf('/') + 1) !== 'npx') {
    return undefined;
  }
  const spec = step.args.find((arg) => !arg.startsWith('-'));
  if (spec === undefined) return undefined;
  const version = spec.lastIndexOf('@');
  const name = (version > 0 ? spec.slice(0, version) : spec).toLowerCase();
  return packages.some((one) => one.registry === 'npm' && one.name === name)
    ? `npx ${name}`
    : undefined;
}

function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch (error: unknown) {
    // A malformed escape stays as written; the path still compares as text.
    if (error instanceof URIError) return path;
    throw error;
  }
}
