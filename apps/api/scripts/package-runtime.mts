import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  symlink,
} from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';

// Copy the frozen install's real production graph. Never invoke a package resolver.
// Without an argument the package is the API this script sits in, read from
// the script's own place, so it resolves the same in Core alone and inside
// the workspace that holds it.
const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..')),
  destination = resolve(process.argv[3] ?? '/runtime');

const packageSchema = z.object({
  name: z.string(),
  version: z.string(),
  dependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.object({ optional: z.boolean().optional() }))
    .optional(),
});

/** A package's name, version and the real directory of each dependency it resolves. */
async function installedPackage(directory: string) {
  const actual = await realpath(directory),
    pkg = packageSchema.parse(
      JSON.parse(await readFile(join(actual, 'package.json'), 'utf8')),
    );
  const dependencies: Record<string, string> = {};
  for (const name of Object.keys({
    ...pkg.dependencies,
    ...pkg.optionalDependencies,
    ...pkg.peerDependencies,
  }).sort()) {
    let parent = actual,
      located: string | undefined;
    while (parent.length > 0) {
      try {
        located = await realpath(join(parent, 'node_modules', name));
        break;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !('code' in error) ||
          error.code !== 'ENOENT'
        )
          throw error;
        const next = dirname(parent);
        if (next === parent) break;
        parent = next;
      }
    }
    if (located) dependencies[name] = located;
    else if (
      !pkg.optionalDependencies?.[name] &&
      !pkg.peerDependenciesMeta?.[name]?.optional
    )
      throw new Error(`runtime.missing_dependency: ${name}`);
  }
  return { name: pkg.name, version: pkg.version, dependencies };
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    const bytes: unknown = chunk;
    if (!Buffer.isBuffer(bytes)) throw new Error('runtime.invalid_stream');
    hash.update(bytes);
  }
  return hash.digest('hex');
}

async function hashTree(
  directory: string,
  include: (relativePath: string) => boolean,
): Promise<string> {
  const files: [string, string][] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const relativePath = prefix + entry.name;
      if (entry.name === 'node_modules') continue;
      if (entry.isDirectory())
        await walk(join(current, entry.name), relativePath + '/');
      else if (include(relativePath)) {
        if (!entry.isFile()) throw new Error('runtime.unsupported_file');
        files.push([relativePath, await hashFile(join(current, entry.name))]);
      }
    }
  }
  await walk(directory, '');
  files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

/** Our own packages, whose runtime is their build output alone. */
const ours = (name: string) =>
  name.startsWith('@agentrail/') || name.startsWith('@agentrail/');

/** One digest over every package the runtime loads: our dist output, everything else whole. */
async function hashRuntimePackage(start: string): Promise<string> {
  const visited = new Set<string>(),
    packages = new Map<string, string>();
  async function visit(directory: string): Promise<void> {
    const actual = await realpath(directory);
    if (visited.has(actual)) return;
    visited.add(actual);
    const pkg = await installedPackage(actual);
    const digest = await hashTree(
      actual,
      (path) =>
        path === 'package.json' ||
        !ours(pkg.name) ||
        (path.startsWith('dist/') &&
          /\.(?:js|cjs|mjs|json|node|wasm|mmdb|txt)$/.test(path)),
    );
    const id = `${pkg.name}@${pkg.version}`;
    const previous = packages.get(id);
    if (previous && previous !== digest)
      throw new Error(`runtime.ambiguous_dependency: ${id}`);
    packages.set(id, digest);
    for (const dependency of Object.values(pkg.dependencies))
      await visit(dependency);
  }
  await visit(start);
  return createHash('sha256')
    .update(
      JSON.stringify(
        [...packages].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    )
    .digest('hex');
}

const copied = new Map<string, string>();
async function copyPackage(source: string, target: string): Promise<void> {
  const actual = await realpath(source);
  if (copied.has(actual)) return;
  copied.set(actual, target);
  const pkg = await installedPackage(actual);
  await mkdir(target, { recursive: true });
  for (const name of await readdir(actual)) {
    if (
      name === 'node_modules' ||
      (ours(pkg.name) && name !== 'dist' && name !== 'package.json')
    )
      continue;
    await cp(join(actual, name), join(target, name), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  for (const [name, dependency] of Object.entries(pkg.dependencies)) {
    const location =
      copied.get(dependency) ??
      join(
        destination,
        '.packages',
        createHash('sha256').update(dependency).digest('hex'),
      );
    await copyPackage(dependency, location);
    const link = join(target, 'node_modules', name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(relative(dirname(link), location), link);
  }
}
await copyPackage(root, destination);

// Validate all copied links and all executable/dependency bytes before the build stage disappears.
async function validate(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await realpath(path);
      if (target !== destination && !target.startsWith(destination + '/'))
        throw new Error('runtime.escaping_symlink');
    } else if (entry.isDirectory()) await validate(path);
  }
}
await validate(destination);
const before = await hashRuntimePackage(root),
  after = await hashRuntimePackage(destination);
if (before !== after) throw new Error('runtime.frozen_dependency_mismatch');
process.stdout.write(
  JSON.stringify({
    event: 'runtime.frozen_dependency_match',
    sha256: after,
    packages: copied.size,
  }) + '\n',
);
