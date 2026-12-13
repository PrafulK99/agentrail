/**
 * The npm metadata a side's `replace` rule answers with. Pure: the caller fetches npm's
 * live metadata for the package, downloads the build's tarball, reads its
 * `package/package.json` and hashes it.
 *
 * The document is npm's own plus one version, the build, so a package
 * manager installs the build through the normal `npm install <package>`:
 *
 * 1. the build's version entry is its `package.json` (package managers
 *    resolve the dependency tree from metadata, not from the tarball);
 * 2. its `dist` points at the build's commit address and the tarball's sha512;
 * 3. `dist-tags.latest` points at it;
 * 4. it takes the publish time of npm's current `latest`, because pnpm 11
 *    skips versions published less than a day ago by default.
 *
 * Every other version, dist-tag and time stays as npm gave it: pnpm 11 checks
 * each lockfile entry against the metadata and fails when the pinned version
 * is missing.
 */
import type { SimulationProxyRule } from '@agentrail/contracts';
import { z } from 'zod';

export const NPM_REGISTRY_HOST = 'registry.npmjs.org';

/**
 * yarn's default front for the same npm registry: yarn asks it for the
 * metadata npm asks `registry.npmjs.org` for, so the build is answered on both.
 */
export const YARN_REGISTRY_HOST = 'registry.yarnpkg.com';

/** npm's metadata for a package (its "packument"), as parsed from the registry's JSON. */
export interface NpmPackument {
  readonly name: string;
  readonly 'dist-tags': Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, unknown>>;
  readonly time: Readonly<Record<string, string>>;
  readonly [field: string]: unknown;
}

/**
 * npm's answer, checked for what the build's entry is built from; every
 * other field is kept as npm gave it.
 */
export const npmPackumentSchema = z.looseObject({
  name: z.string().min(1),
  'dist-tags': z.record(z.string(), z.string()),
  versions: z.record(z.string(), z.unknown()),
  time: z.record(z.string(), z.string()),
});

/** The build tarball's own `package/package.json`, parsed. */
export interface BuildPackageJson {
  readonly name: string;
  readonly version: string;
  readonly [field: string]: unknown;
}

/** npm's metadata lacks the `latest` tag or its publish time, so the build has no time to take. */
export class NpmLatestUnknownError extends Error {
  override readonly name = 'NpmLatestUnknownError';
}

/**
 * The path npm requests a package's metadata at: a scoped name's slash is
 * encoded, `@scope/name` → `/@scope%2fname` (npm-package-arg's `escapedName`,
 * `name.replace('/', '%2f')`, which pacote's registry fetcher appends to the
 * registry address).
 */
export function npmMetadataPath(packageName: string): string {
  return `/${packageName.replace('/', '%2f')}`;
}

/**
 * npm's metadata with the build as `latest`. When npm already has the
 * build's exact version, that entry is replaced by the build: a package
 * manager installs one entry per version, so this is the only way it
 * installs the build under that version.
 */
export function withBuildAsLatest(input: {
  readonly live: NpmPackument;
  readonly build: BuildPackageJson;
  /** The tarball's `sha512-…` integrity string. */
  readonly integrity: string;
  /** The build's commit address, `https://pkg.pr.new/<package>@<sha>`. */
  readonly tarball: string;
}): NpmPackument {
  const { live, build } = input;
  const latest = live['dist-tags'].latest;
  const publishedAt = latest === undefined ? undefined : live.time[latest];
  if (publishedAt === undefined) {
    throw new NpmLatestUnknownError(
      `npm's metadata for ${live.name} has no publish time for its latest version (${latest ?? 'no latest tag'}).`,
    );
  }
  return {
    ...live,
    'dist-tags': { ...live['dist-tags'], latest: build.version },
    versions: {
      ...live.versions,
      [build.version]: {
        ...build,
        dist: { tarball: input.tarball, integrity: input.integrity },
      },
    },
    time: { ...live.time, [build.version]: publishedAt },
  };
}

/**
 * The `replace` rules answering a package manager's metadata request for the
 * package with `metadata`, on npm's registry and on yarn's front for it. Not
 * reach rules: after reading the metadata an agent can still install the
 * version its lockfile pins, so only the build's tarball download
 * (`buildTarballRule`) counts as the run reaching the build.
 */
export function npmMetadataRules(input: {
  readonly id: string;
  readonly metadata: NpmPackument;
}): Extract<SimulationProxyRule, { kind: 'replace' }>[] {
  const path = npmMetadataPath(input.metadata.name);
  const body = JSON.stringify(input.metadata);
  return [
    { id: input.id, host: NPM_REGISTRY_HOST },
    { id: `${input.id}-yarn`, host: YARN_REGISTRY_HOST },
  ].map(({ id, host }) => ({
    id,
    kind: 'replace',
    mode: 'apply',
    reach: false,
    method: 'GET',
    url: `https://${host}${path}`,
    status: 200,
    contentType: 'application/json',
    body,
  }));
}

/**
 * An identity `route` for the build's own tarball address on pkg.pr.new: the
 * request goes where it was going, unchanged, and the proxy marks it as the
 * rule's exchange, so downloading the build is the run's reach.
 */
export function buildTarballRule(input: {
  readonly id: string;
  /** The build's commit address, `https://pkg.pr.new/<package>@<sha>`. */
  readonly tarball: string;
}): Extract<SimulationProxyRule, { kind: 'route' }> {
  const address = new URL(input.tarball);
  return {
    id: input.id,
    kind: 'route',
    mode: 'apply',
    reach: true,
    host: address.hostname,
    pathPrefix: address.pathname,
    to: address.origin,
  };
}
