import type {
  SdkSetupSdkPackage,
  SdkSetupServiceKind,
  SdkSetupServiceRuntime,
} from '@agentrail/contracts';
import {
  parsePipRequirementsLine,
  type Requirement,
  RequirementsSyntaxError,
} from 'pip-requirements-js';
import { parse as parseToml, TomlError } from 'smol-toml';
import { z } from 'zod';

import { setupManifestFile } from '../../../domain/sdk-setup-manifests.js';

/**
 * What a repository's services are, from the paths its tree names and the
 * manifests read from it. Pure and
 * deterministic: no model, no network. A service is one folder and one
 * kind; a Next.js app is up to three. A manifest of a language with no SDK
 * is no service: the repository records its path.
 *
 * The site and server tables are ported from #514's
 * `apps/api/src/modules/sdk-setup/playbooks/javascript.ts` (`d67be476d`),
 * narrowed to the frameworks design names.
 */

export interface DiscoveredService {
  /** The folder, relative to the repository's root; `.` for the root. */
  readonly appPath: string;
  readonly kind: SdkSetupServiceKind;
  readonly runtime: SdkSetupServiceRuntime;
  /** What the page shows beside it ("Next.js", "Fastify"); null when none is named. */
  readonly framework: string | null;
  /** The file that shows it. */
  readonly manifestPath: string;
  /** An Agentrail SDK it already declares, with the range it declares. */
  readonly existingSdk: {
    readonly sdk: SdkSetupSdkPackage;
    readonly range: string;
  } | null;
  /** The package's name, else the folder's. */
  readonly serviceName: string;
}

export interface RepositoryDiscovery {
  readonly services: readonly DiscoveredService[];
  /** Manifests of languages with no SDK, by path. */
  readonly unsupportedManifests: readonly string[];
}

/** The most unsupported manifests one repository records, shallowest first. */
const UNSUPPORTED_MANIFESTS_MAX = 32;
/** `sdk_setup_services.service_name` is shown and sent; the snapshot bounds it. */
const SERVICE_NAME_MAX = 255;
/** The snapshot's bound on a declared range. */
const RANGE_MAX = 128;

/** Next.js first: it decides three kinds. The rest name a browser site. */
const SITES: readonly (readonly [string, string])[] = [
  ['next', 'Next.js'],
  ['nuxt', 'Nuxt'],
  ['astro', 'Astro'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['@remix-run/react', 'Remix'],
  ['vite', 'Vite'],
];
const SERVERS: readonly (readonly [string, string])[] = [
  ['fastify', 'Fastify'],
  ['express', 'Express'],
  ['hono', 'Hono'],
  ['@nestjs/core', 'NestJS'],
  ['koa', 'Koa'],
  // The MCP TypeScript SDK, as one package and as its server package.
  ['@modelcontextprotocol/sdk', 'MCP server'],
  ['@modelcontextprotocol/server', 'MCP server'],
];
const CLI_FRAMEWORKS: readonly (readonly [string, string])[] = [
  ['commander', 'Commander'],
  ['yargs', 'yargs'],
  ['@oclif/core', 'oclif'],
  ['oclif', 'oclif'],
];
const PYTHON_SERVERS: readonly (readonly [string, string])[] = [
  ['fastapi', 'FastAPI'],
  ['django', 'Django'],
  ['flask', 'Flask'],
  ['starlette', 'Starlette'],
  ['mcp', 'MCP server'],
];

/** The SDK a JavaScript service of each kind would already declare. */
const JAVASCRIPT_SDKS = {
  edge: 'agentrail-edge',
  browser: 'agentrail-browser',
  server: 'agentrail-node',
  cli: 'agentrail-cli-sdk',
} as const satisfies Record<SdkSetupServiceKind, SdkSetupSdkPackage>;

/** The Go SDK's module, or a later major version of it (`…/agentrail-go/v2`). */
const GO_SDK_MODULE = /^github\.com\/agentrail-co\/agentrail-go(?:\/v\d+)?$/u;
const PYTHON_SDK = 'agentrail-python';

const WRANGLER = new Set(['wrangler.toml', 'wrangler.json', 'wrangler.jsonc']);
const NEXT_CONFIG = /^next\.config\.(?:js|cjs|mjs|ts|cts|mts)$/u;
const NEXT_EDGE_FILES = new Set([
  'middleware.ts',
  'middleware.js',
  'middleware.mjs',
  'proxy.ts',
  'proxy.js',
  'proxy.mjs',
]);
const UNSUPPORTED = new Set([
  'Cargo.toml',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
]);

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The folder a file is in, `.` for the root. */
function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '.' : path.slice(0, slash);
}

/** A path inside `folder`, which may be `.`. */
function inFolder(folder: string, rest: string): string {
  return folder === '.' ? rest : `${folder}/${rest}`;
}

function depthOf(path: string): number {
  return path.split('/').length;
}

/** Code-unit order: the same on every machine, unlike a locale's. */
export function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The files whose text discovery reads (`setupManifestFile` answers
 * `'read'`); the rest are known by name alone.
 */
export function manifestsToRead(paths: readonly string[]): string[] {
  return paths.filter((path) => setupManifestFile(path) === 'read');
}

const packageManifestSchema = z.looseObject({
  name: z.string().optional(),
  bin: z
    .union([z.string().min(1), z.record(z.string(), z.string())])
    .optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});
type PackageManifest = z.infer<typeof packageManifestSchema>;

/**
 * A customer's `package.json`, or null when it is not one we can read: a
 * broken manifest says nothing about the folder, and is theirs to fix.
 */
function readPackageManifest(text: string): PackageManifest | null {
  const parsed = parseJson(text);
  if (parsed === null) return null;
  return packageManifestSchema.safeParse(parsed.value).data ?? null;
}

function parseJson(text: string): { readonly value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function parseTomlText(text: string): unknown {
  try {
    return parseToml(text);
  } catch (error: unknown) {
    if (error instanceof TomlError) return null;
    throw error;
  }
}

/** The first of `table` a dependency set names, as its label. */
function firstNamed(
  table: readonly (readonly [string, string])[],
  has: (name: string) => boolean,
): string | null {
  return table.find(([name]) => has(name))?.[1] ?? null;
}

/** The folder's name, the repository's for the root. */
function folderName(folder: string, repositoryName: string): string {
  return folder === '.' ? repositoryName : nameOf(folder);
}

/**
 * The name a service proposes: its manifest's, else its folder's. A name
 * a customer's manifest leaves blank, or that holds a NUL (which PostgreSQL
 * cannot store), falls back to the folder's, so a manifest never stops the
 * repository's discovery.
 */
function serviceNameOf(
  candidate: string | null | undefined,
  folder: string,
  repositoryName: string,
): string {
  const name = candidate?.trim() ?? '';
  const usable =
    name !== '' && !name.includes('\0')
      ? name
      : folderName(folder, repositoryName);
  return usable.slice(0, SERVICE_NAME_MAX);
}

function existing(
  sdk: SdkSetupSdkPackage,
  range: string | undefined,
): DiscoveredService['existingSdk'] {
  // A range holding a NUL is no range, and PostgreSQL could not store it.
  if (range === undefined || range.includes('\0')) return null;
  const declared = range.trim() === '' ? '*' : range.trim();
  // A range longer than any npm, Go or Python one we read is not a range.
  return declared.length > RANGE_MAX ? null : { sdk, range: declared };
}

interface FolderFacts {
  readonly names: ReadonlySet<string>;
  /** Every path under the folder, relative to it. */
  readonly relative: readonly string[];
}

function folderFacts(folder: string, paths: readonly string[]): FolderFacts {
  const prefix = folder === '.' ? '' : `${folder}/`;
  const relative = paths
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length));
  return {
    names: new Set(relative.filter((path) => !path.includes('/'))),
    relative,
  };
}

function javascriptServices(
  folder: string,
  manifestPath: string,
  manifest: PackageManifest,
  facts: FolderFacts,
  repositoryName: string,
): DiscoveredService[] {
  const dependencies = {
    ...manifest.devDependencies,
    ...manifest.dependencies,
  };
  const has = (name: string) => Object.hasOwn(dependencies, name);
  const serviceName = serviceNameOf(manifest.name, folder, repositoryName);
  const service = (
    kind: SdkSetupServiceKind,
    framework: string | null,
    path = manifestPath,
  ): DiscoveredService => ({
    appPath: folder,
    kind,
    runtime: 'javascript',
    framework,
    manifestPath: path,
    existingSdk: existing(
      JAVASCRIPT_SDKS[kind],
      dependencies[JAVASCRIPT_SDKS[kind]],
    ),
    serviceName,
  });

  const wrangler = [...facts.names].find((name) => WRANGLER.has(name));
  // A Worker is an edge and runs no Node: a server framework inside it
  // (Hono, say) gets the edge, not `agentrail-node`.
  if (wrangler !== undefined)
    return [service('edge', 'Cloudflare Workers', inFolder(folder, wrangler))];

  const services: DiscoveredService[] = [];
  const isNext =
    has('next') || [...facts.names].some((name) => NEXT_CONFIG.test(name));
  if (isNext) {
    services.push(service('browser', 'Next.js'), service('server', 'Next.js'));
    const edgeFile = facts.relative.find(
      (path) =>
        NEXT_EDGE_FILES.has(path) ||
        (path.startsWith('src/') && NEXT_EDGE_FILES.has(path.slice(4))),
    );
    if (edgeFile !== undefined)
      services.push(service('edge', 'Next.js', inFolder(folder, edgeFile)));
  } else {
    const site = firstNamed(SITES, has);
    if (site !== null) services.push(service('browser', site));
    const server = firstNamed(SERVERS, has);
    if (server !== null) services.push(service('server', server));
  }
  const cliFramework = firstNamed(CLI_FRAMEWORKS, has);
  if (manifest.bin !== undefined && cliFramework !== null)
    services.push(service('cli', cliFramework));
  return services;
}

/**
 * `module` and the Go SDK's `require` from a `go.mod`. Go's own reader is
 * `golang.org/x/mod`, which no maintained npm package ports; these two
 * directives are one line each (or a `require (` block of such lines), so
 * they are read by hand. A path may be quoted.
 */
function readGoModule(text: string): {
  readonly module: string | null;
  readonly sdkVersion: string | undefined;
} {
  let module: string | null = null;
  let sdkVersion: string | undefined;
  let inRequire = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/u, '').trim();
    if (line === '') continue;
    if (inRequire && line === ')') {
      inRequire = false;
      continue;
    }
    const moduleMatch = /^module\s+"?([^\s"]+)"?$/u.exec(line);
    if (moduleMatch?.[1] !== undefined) {
      module = moduleMatch[1];
      continue;
    }
    if (/^require\s*\($/u.test(line)) {
      inRequire = true;
      continue;
    }
    const requirement = inRequire ? line : /^require\s+(.+)$/u.exec(line)?.[1];
    if (requirement === undefined) continue;
    const [quoted, version] = requirement.split(/\s+/u);
    const path = quoted?.replace(/^"(.*)"$/u, '$1');
    if (path !== undefined && GO_SDK_MODULE.test(path)) sdkVersion = version;
  }
  return { module, sdkVersion };
}

function goServices(
  folder: string,
  manifestPath: string,
  text: string,
  facts: FolderFacts,
  repositoryName: string,
): DiscoveredService[] {
  const hasMain = facts.relative.some(
    (path) => path === 'main.go' || /^cmd\/[^/]+\/main\.go$/u.test(path),
  );
  if (!hasMain) return [];
  const { module, sdkVersion } = readGoModule(text);
  // `example.com/acme/worker/v2` is the worker: a major version is no name.
  const moduleName =
    module === null
      ? null
      : nameOf(module.replace(/\/+$/u, '').replace(/\/v\d+$/u, ''));
  return [
    {
      appPath: folder,
      kind: 'server',
      runtime: 'go',
      framework: 'Go',
      manifestPath,
      existingSdk: existing('agentrail-go', sdkVersion),
      serviceName: serviceNameOf(moduleName, folder, repositoryName),
    },
  ];
}

/** PEP 503's normal form of a Python package's name. */
function pythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/gu, '-');
}

/** A requirement's name and its version specifier (`>=0.3,<1`; empty for none). */
interface PythonRequirement {
  readonly name: string;
  readonly specifier: string;
}

/**
 * One PEP 508 requirement, read by `pip-requirements-js`'s line parser: its
 * name and version specifier, or null for a line that names no project (a
 * file reference) or that the parser refuses, which says nothing.
 */
function pythonRequirement(text: string): PythonRequirement | null {
  let parsed: Requirement | null;
  try {
    parsed = parsePipRequirementsLine(text.trim());
  } catch (error: unknown) {
    if (error instanceof RequirementsSyntaxError) return null;
    throw error;
  }
  if (parsed === null) return null;
  if (parsed.type === 'ProjectName')
    return {
      name: pythonName(parsed.name),
      specifier: (parsed.versionSpec ?? [])
        .map((spec) => `${spec.operator}${spec.version}`)
        .join(','),
    };
  if (parsed.type === 'ProjectURL')
    return { name: pythonName(parsed.name), specifier: '' };
  return null;
}

/**
 * The requirements a `requirements.txt` names. `pip-requirements-js`'s file
 * parser refuses a whole file for pip's own syntax around a requirement (a
 * `--hash` on it, a global option line, `-e`, CRLF line ends), all common
 * in generated files, so the file is cut into requirements here, as pip
 * does, and each is read by the library's line parser: line continuations
 * joined, comments dropped (a `#` at the start or after a space), option
 * lines skipped, and options after a requirement cut off.
 */
function readRequirementsTxt(text: string): PythonRequirement[] {
  return text
    .replace(/\r\n?/gu, '\n')
    .replace(/\\\n/gu, ' ')
    .split('\n')
    .map((line) =>
      line
        .replace(/(^|\s)#.*$/u, '')
        .split(/\s--/u)[0]
        ?.trim(),
    )
    .filter(
      (line): line is string =>
        line !== undefined && line !== '' && !line.startsWith('-'),
    )
    .map(pythonRequirement)
    .filter((requirement) => requirement !== null);
}

const pyprojectSchema = z.looseObject({
  project: z
    .looseObject({
      name: z.string().optional(),
      dependencies: z.array(z.string()).optional(),
      'optional-dependencies': z
        .record(z.string(), z.array(z.string()))
        .optional(),
    })
    .optional(),
  'dependency-groups': z.record(z.string(), z.array(z.unknown())).optional(),
  tool: z
    .looseObject({
      poetry: z
        .looseObject({
          name: z.string().optional(),
          dependencies: z.record(z.string(), z.unknown()).optional(),
          group: z
            .record(
              z.string(),
              z.looseObject({
                dependencies: z.record(z.string(), z.unknown()).optional(),
              }),
            )
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

function poetrySpecifier(value: unknown): string {
  if (typeof value === 'string') return value;
  const table = z.looseObject({ version: z.string() }).safeParse(value);
  return table.data?.version ?? '';
}

type Poetry = NonNullable<
  NonNullable<z.infer<typeof pyprojectSchema>['tool']>['poetry']
>;

/** Poetry's dependency tables, its groups' too, as name and specifier. */
function poetryRequirements(poetry: Poetry | undefined): PythonRequirement[] {
  if (poetry === undefined) return [];
  const tables = [
    poetry.dependencies ?? {},
    ...Object.values(poetry.group ?? {}).map(
      (group) => group.dependencies ?? {},
    ),
  ];
  return tables.flatMap((table) =>
    Object.entries(table).map(([name, value]) => ({
      name: pythonName(name),
      specifier: poetrySpecifier(value),
    })),
  );
}

/** The project's name and requirements from a `pyproject.toml` (PEP 621, PEP 735, Poetry). */
function readPyproject(text: string): {
  readonly name: string | null;
  readonly requirements: readonly PythonRequirement[];
} {
  const parsed = pyprojectSchema.safeParse(parseTomlText(text)).data;
  if (parsed === undefined) return { name: null, requirements: [] };
  const lines = [
    ...(parsed.project?.dependencies ?? []),
    ...Object.values(parsed.project?.['optional-dependencies'] ?? {}).flat(),
    ...Object.values(parsed['dependency-groups'] ?? {})
      .flat()
      .filter((entry): entry is string => typeof entry === 'string'),
  ];
  const poetry = parsed.tool?.poetry;
  return {
    name: parsed.project?.name ?? poetry?.name ?? null,
    requirements: [
      ...lines.map(pythonRequirement).filter((one) => one !== null),
      ...poetryRequirements(poetry),
    ],
  };
}

function pythonServices(
  folder: string,
  files: ReadonlyMap<string, string>,
  repositoryName: string,
): DiscoveredService[] {
  const pyprojectPath = inFolder(folder, 'pyproject.toml');
  const requirementsPath = inFolder(folder, 'requirements.txt');
  const pyproject = files.get(pyprojectPath);
  const requirementsTxt = files.get(requirementsPath);
  const fromPyproject =
    pyproject === undefined ? null : readPyproject(pyproject);
  // Each requirement with the manifest that declares it; `pyproject.toml`
  // wins where both name one.
  const requirements = new Map<
    string,
    { readonly specifier: string; readonly manifestPath: string }
  >();
  for (const requirement of requirementsTxt === undefined
    ? []
    : readRequirementsTxt(requirementsTxt))
    requirements.set(requirement.name, {
      specifier: requirement.specifier,
      manifestPath: requirementsPath,
    });
  for (const requirement of fromPyproject?.requirements ?? [])
    requirements.set(requirement.name, {
      specifier: requirement.specifier,
      manifestPath: pyprojectPath,
    });
  const framework = PYTHON_SERVERS.find(([name]) => requirements.has(name));
  const declared =
    framework === undefined ? undefined : requirements.get(framework[0]);
  if (framework === undefined || declared === undefined) return [];
  return [
    {
      appPath: folder,
      kind: 'server',
      runtime: 'python',
      framework: framework[1],
      // The manifest that names the framework is the one that shows it.
      manifestPath: declared.manifestPath,
      existingSdk: existing(
        'agentrail-python',
        requirements.get(PYTHON_SDK)?.specifier,
      ),
      serviceName: serviceNameOf(fromPyproject?.name, folder, repositoryName),
    },
  ];
}

const KIND_ORDER: Record<SdkSetupServiceKind, number> = {
  browser: 0,
  edge: 1,
  server: 2,
  cli: 3,
};

/**
 * The repository's services and its manifests with no SDK. `paths` is every
 * file the tree walk found (`manifestPathsAt`); `files` holds the text of
 * those `manifestsToRead` named, a file GitHub no longer had left out.
 */
export function discoverServices(input: {
  readonly repositoryName: string;
  readonly paths: readonly string[];
  readonly files: ReadonlyMap<string, string>;
}): RepositoryDiscovery {
  const { repositoryName, paths, files } = input;
  const services = new Map<string, DiscoveredService>();
  const add = (found: readonly DiscoveredService[]) => {
    for (const service of found) {
      const key = `${service.appPath}\0${service.kind}`;
      // One service per folder and kind: the first manifest to show it,
      // JavaScript before Go before Python, names it.
      if (!services.has(key)) services.set(key, service);
    }
  };

  const wranglerOnly = new Set<string>();
  for (const path of paths) {
    const name = nameOf(path);
    const folder = folderOf(path);
    if (name === 'package.json') {
      const text = files.get(path);
      const manifest = text === undefined ? null : readPackageManifest(text);
      if (manifest !== null)
        add(
          javascriptServices(
            folder,
            path,
            manifest,
            folderFacts(folder, paths),
            repositoryName,
          ),
        );
    } else if (WRANGLER.has(name)) {
      wranglerOnly.add(folder);
    }
  }
  // A Worker whose folder has no `package.json` is still an edge.
  for (const folder of wranglerOnly) {
    const facts = folderFacts(folder, paths);
    if (facts.names.has('package.json')) continue;
    const wrangler = [...facts.names].find((name) => WRANGLER.has(name));
    if (wrangler === undefined) continue;
    add([
      {
        appPath: folder,
        kind: 'edge',
        runtime: 'javascript',
        framework: 'Cloudflare Workers',
        manifestPath: inFolder(folder, wrangler),
        existingSdk: null,
        serviceName: serviceNameOf(null, folder, repositoryName),
      },
    ]);
  }
  for (const path of paths) {
    if (nameOf(path) !== 'go.mod') continue;
    const text = files.get(path);
    const folder = folderOf(path);
    if (text !== undefined)
      add(
        goServices(
          folder,
          path,
          text,
          folderFacts(folder, paths),
          repositoryName,
        ),
      );
  }
  const pythonFolders = new Set(
    paths
      .filter(
        (path) =>
          nameOf(path) === 'pyproject.toml' ||
          nameOf(path) === 'requirements.txt',
      )
      .map(folderOf),
  );
  for (const folder of pythonFolders)
    add(pythonServices(folder, files, repositoryName));

  const unsupportedManifests = paths
    .filter((path) => UNSUPPORTED.has(nameOf(path)))
    .sort((a, b) => depthOf(a) - depthOf(b) || byCodeUnits(a, b))
    .slice(0, UNSUPPORTED_MANIFESTS_MAX);
  return {
    services: [...services.values()].sort(
      (a, b) =>
        byCodeUnits(a.appPath, b.appPath) ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
    ),
    unsupportedManifests,
  };
}
