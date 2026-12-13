/**
 * The files SDK setup's discovery looks for in a repository's tree: manifests it reads through
 * GitHub's contents API, and files whose name alone says what a folder holds.
 * A file is matched by its name at any depth: whether a `middleware.ts` is at
 * a Next.js app's root, or a `main.go` under `cmd/`, is for the parser to
 * decide from the files found beside it.
 */

/**
 * Read through the contents API: their text decides what a folder's
 * services are, which SDK each already declares, and its name.
 */
const READ_NAMES = new Set([
  'package.json',
  'go.mod',
  'pyproject.toml',
  'requirements.txt',
]);

/**
 * Not read: their names alone decide. A `wrangler` file makes its folder a
 * Worker and a `next.config.*` a Next.js app; a middleware or proxy file a
 * Next.js app's edge; a `main.go` a Go command; and the manifests of
 * languages no SDK covers are recorded by name only. A workspace's own
 * files (`pnpm-workspace.yaml`, `turbo.json`, `nx.json`, `vercel.json`) say
 * nothing a service records, and are found for that reason alone.
 */
const NAMED_ONLY = new Set([
  'pnpm-workspace.yaml',
  'turbo.json',
  'nx.json',
  'wrangler.toml',
  'wrangler.json',
  'wrangler.jsonc',
  'vercel.json',
  'middleware.ts',
  'middleware.js',
  'middleware.mjs',
  'proxy.ts',
  'proxy.js',
  'proxy.mjs',
  'main.go',
  'Cargo.toml',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
]);
/** Next.js reads its config from any of these. */
const NEXT_CONFIG = /^next\.config\.(?:js|cjs|mjs|ts|cts|mts)$/u;

/** Folders the walk never enters: installed or built code, not a service's own. */
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'vendor',
  '.venv',
  '__pycache__',
]);

export type SetupManifestFile = 'read' | 'named';

/** How discovery uses the file at `path`, or null when it is none of its files. */
export function setupManifestFile(path: string): SetupManifestFile | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (READ_NAMES.has(name)) return 'read';
  return NAMED_ONLY.has(name) || NEXT_CONFIG.test(name) ? 'named' : null;
}

/** Whether the walk leaves out a folder of this name, wherever it is. */
export function isSkippedSetupFolder(name: string): boolean {
  return SKIPPED_FOLDERS.has(name);
}
