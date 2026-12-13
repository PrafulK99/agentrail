/**
 * A package build's tarball, read in memory: every file by its path inside the package, its own
 * `package.json`, and the tarball's sha512 integrity. Nothing is written to
 * disk or run: an entry whose path leaves the package is only a name here.
 */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';

import { extract } from 'tar-stream';

import type { BuildPackageJson } from './npm-metadata.js';

/** The tarball holds no `package.json` with a name and a version. */
export class PackageJsonMissingError extends Error {
  override readonly name = 'PackageJsonMissingError';
}

/** npm's `dist.integrity` of the bytes: `sha512-<base64>`. */
export function integrityOf(tarball: Uint8Array): string {
  return `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
}

/**
 * Every file of the package, by its path with npm's first directory
 * (`package/`) stripped, as npm strips it on install.
 */
export async function packageFiles(
  tarball: Uint8Array,
): Promise<Map<string, Buffer>> {
  const parser = extract();
  Readable.from([gunzipSync(tarball)]).pipe(parser);
  const files = new Map<string, Buffer>();
  for await (const entry of parser) {
    if (entry.header.type !== 'file') {
      entry.resume();
      continue;
    }
    const path = entry.header.name
      .replace(/^\.\//, '')
      .split('/')
      .slice(1)
      .join('/');
    const chunks: Buffer[] = [];
    for await (const chunk of entry) chunks.push(chunk);
    files.set(path, Buffer.concat(chunks));
  }
  return files;
}

/** The package's own `package.json`, from its files. */
export function buildPackageJson(
  files: ReadonlyMap<string, Buffer>,
): BuildPackageJson {
  const text = files.get('package.json')?.toString('utf8');
  if (text === undefined)
    throw new PackageJsonMissingError(
      'Reading the package build failed: its tarball holds no package.json',
    );
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('name' in parsed) ||
    !('version' in parsed) ||
    typeof parsed.name !== 'string' ||
    typeof parsed.version !== 'string'
  )
    throw new PackageJsonMissingError(
      'Reading the package build failed: its package.json has no name and version',
    );
  return parsed as BuildPackageJson;
}

/**
 * The paths whose bytes differ between the two builds, added and removed
 * ones included, in path order: mailer-node #1173's two builds
 * give none; #1193's give four `dist` files and `package.json`.
 */
export function filesThatDiffer(
  base: ReadonlyMap<string, Buffer>,
  pr: ReadonlyMap<string, Buffer>,
): string[] {
  const paths = new Set([...base.keys(), ...pr.keys()]);
  return [...paths]
    .filter((path) => {
      const a = base.get(path);
      const b = pr.get(path);
      return a === undefined || b === undefined || !a.equals(b);
    })
    .sort();
}
