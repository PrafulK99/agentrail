import { describe, expect, it } from 'vitest';

import {
  discoverServices,
  manifestsToRead,
} from '../../../src/modules/sdk-setup/domain/discovery.js';
import { assignHosts } from '../../../src/modules/sdk-setup/domain/hosts.js';

/** Finding a repository's services from its file names and manifests (HLD §5). */

const json = (value: unknown) => JSON.stringify(value);

function discover(files: Record<string, string>, named: string[] = []) {
  const paths = [...Object.keys(files), ...named].sort();
  return discoverServices({
    repositoryName: 'platform',
    paths,
    files: new Map(Object.entries(files)),
  });
}

const kinds = (found: ReturnType<typeof discover>) =>
  found.services.map((service) => [service.appPath, service.kind]);

describe('what a folder is', () => {
  // Each row fails if someone drops the rule it names: a monorepo then
  // shows fewer services than it has.
  it.each([
    [
      'a Next.js app is a browser site and a server, and an edge with middleware under src/',
      {
        'apps/web/package.json': json({
          name: '@acme/web',
          dependencies: { next: '16.0.0' },
        }),
      },
      ['apps/web/src/middleware.ts'],
      [
        ['apps/web', 'browser'],
        ['apps/web', 'edge'],
        ['apps/web', 'server'],
      ],
    ],
    [
      'a Next.js proxy file at the app root is its edge',
      { 'package.json': json({ dependencies: { next: '16.0.0' } }) },
      ['proxy.ts'],
      [
        ['.', 'browser'],
        ['.', 'edge'],
        ['.', 'server'],
      ],
    ],
    [
      'a Worker is an edge, and only an edge, even with a server framework',
      { 'edge/package.json': json({ dependencies: { hono: '4.0.0' } }) },
      ['edge/wrangler.toml'],
      [['edge', 'edge']],
    ],
    [
      'a Vite site is a browser site; Fastify a server',
      {
        'apps/site/package.json': json({ devDependencies: { vite: '7.0.0' } }),
        'apps/api/package.json': json({ dependencies: { fastify: '5.0.0' } }),
      },
      [],
      [
        ['apps/api', 'server'],
        ['apps/site', 'browser'],
      ],
    ],
    [
      'an MCP server is a server',
      {
        'mcp/package.json': json({
          dependencies: { '@modelcontextprotocol/sdk': '1.0.0' },
        }),
      },
      [],
      [['mcp', 'server']],
    ],
    [
      'a command-line tool has bin and a command-line framework; a library with neither is nothing',
      {
        'packages/cli/package.json': json({
          bin: { acme: 'dist/cli.js' },
          dependencies: { commander: '14.0.0' },
        }),
        'packages/lib/package.json': json({ dependencies: { zod: '4.0.0' } }),
        'packages/bin-only/package.json': json({ bin: 'run.js' }),
      },
      [],
      [['packages/cli', 'cli']],
    ],
    [
      'a Go module with a command under cmd/ is a server; one with no main is a library',
      {
        'services/worker/go.mod': 'module example.com/acme/worker\n\ngo 1.24\n',
        'libs/shared/go.mod': 'module example.com/acme/shared\n',
      },
      ['services/worker/cmd/worker/main.go'],
      [['services/worker', 'server']],
    ],
    [
      'a Python project naming FastAPI is a server, from pyproject or requirements',
      {
        'py/api/pyproject.toml':
          '[project]\nname = "acme-api"\ndependencies = ["fastapi>=0.115", "uvicorn"]\n',
        'py/jobs/requirements.txt': '# jobs\nFlask==3.1.0\n-r base.txt\n',
        'py/tools/requirements.txt': 'requests\n',
      },
      [],
      [
        ['py/api', 'server'],
        ['py/jobs', 'server'],
      ],
    ],
  ])('%s', (_rule, files, named, expected) => {
    expect(kinds(discover(files, named))).toEqual(expected);
  });

  // Fails if someone stops reading the SDK a service already declares, or
  // the range it declares, which the planner reads the lowest version of.
  it('reads the Agentrail SDK each service already declares, with its range', () => {
    const found = discover(
      {
        'api/package.json': json({
          name: 'api',
          dependencies: { fastify: '5.0.0', 'agentrail-node': '^0.3.0' },
        }),
        'worker/go.mod':
          'module example.com/worker\n\nrequire (\n\tgithub.com/agentrail-co/agentrail-go v0.5.1 // the SDK\n)\n',
        'py/pyproject.toml':
          '[tool.poetry]\nname = "py"\n[tool.poetry.dependencies]\nfastapi = "^0.115"\nagentrail_python = { version = ">=0.4.0" }\n',
      },
      ['worker/main.go'],
    );
    expect(
      found.services.map((service) => [
        service.appPath,
        service.serviceName,
        service.existingSdk,
      ]),
    ).toEqual([
      ['api', 'api', { sdk: 'agentrail-node', range: '^0.3.0' }],
      ['py', 'py', { sdk: 'agentrail-python', range: '>=0.4.0' }],
      ['worker', 'worker', { sdk: 'agentrail-go', range: 'v0.5.1' }],
    ]);
  });

  // Fails if someone lets a broken manifest stop the whole repository's
  // discovery: it is the customer's file, and says nothing.
  it('passes over a manifest that does not parse', () => {
    expect(
      kinds(
        discover({
          'broken/package.json': '{ "dependencies": ',
          'site/package.json': json({ dependencies: { astro: '5.0.0' } }),
          'py/pyproject.toml': '[project\nname=',
        }),
      ),
    ).toEqual([['site', 'browser']]);
  });
});

describe("what a customer's manifest cannot break", () => {
  // Fails if someone stores a blank or NUL-holding name or range: PostgreSQL
  // refuses the row (an empty name fails its check, a NUL cannot be
  // stored), and the whole repository's discovery fails with it.
  it.each([
    [
      'a blank pyproject name',
      {
        'py/pyproject.toml':
          '[project]\nname = "  "\ndependencies = ["fastapi"]\n',
      },
      [],
      'py',
    ],
    [
      'a go.mod module ending in a slash, by its last segment',
      { 'worker/go.mod': 'module example.com/foo/\n' },
      ['worker/main.go'],
      'foo',
    ],
    [
      'a package name holding a NUL',
      {
        'api/package.json': json({
          name: 'api\u0000x',
          dependencies: { fastify: '5.0.0' },
        }),
      },
      [],
      'api',
    ],
  ])(
    'never names a service blank or with a NUL: %s',
    (_case, files, named, name) => {
      const [service] = discover(files, named).services;
      expect(service?.serviceName).toBe(name);
    },
  );

  it('drops a declared range holding a NUL', () => {
    const [service] = discover({
      'api/package.json': json({
        dependencies: { fastify: '5.0.0', 'agentrail-node': '^0.4.0\u0000' },
      }),
    }).services;
    expect(service?.existingSdk).toBeNull();
  });

  // Fails if someone stops reading a quoted or tightly written require
  // block, or names a Go service by its major version.
  it("reads a go.mod's quoted requires and names a v2 module by its name", () => {
    const [service] = discover(
      {
        'worker/go.mod':
          'module "example.com/acme/worker/v2"\n\nrequire(\n\t"github.com/agentrail-co/agentrail-go" v0.3.0\n)\n',
      },
      ['worker/cmd/worker/main.go'],
    ).services;
    expect(service).toMatchObject({
      serviceName: 'worker',
      existingSdk: { sdk: 'agentrail-go', range: 'v0.3.0' },
    });
  });

  // Fails if someone reads requirements.txt line by line without pip's own
  // syntax (a continued hashed requirement, options, an editable install,
  // CRLF), losing the framework a generated file names, or names the wrong
  // manifest as the one that shows the service.
  it('reads a generated requirements.txt and names the manifest that declares the framework', () => {
    const found = discover({
      'py/requirements.txt': [
        '# generated by pip-compile',
        '--index-url https://pypi.example.com/simple',
        '-e git+https://github.example.com/acme/lib.git#egg=lib',
        'flask==3.1.0 \\',
        '    --hash=sha256:0123456789abcdef',
        'agentrail-python~=0.3.1 --hash=sha256:fedcba9876543210',
        '',
      ].join('\r\n'),
      'py/pyproject.toml':
        '[project]\nname = "jobs"\ndependencies = ["requests>=2"]\n',
    });
    expect(found.services).toEqual([
      expect.objectContaining({
        appPath: 'py',
        framework: 'Flask',
        manifestPath: 'py/requirements.txt',
        serviceName: 'jobs',
        existingSdk: { sdk: 'agentrail-python', range: '~=0.3.1' },
      }),
    ]);
  });
});

describe('not covered', () => {
  // Fails if someone stops recognising Cargo.toml, Gemfile, pom.xml or
  // build.gradle, so such a repository shows nothing found instead of not
  // covered.
  it('records the manifests of languages with no SDK, by path, as no service', () => {
    const found = discover({}, [
      'Cargo.toml',
      'ruby/Gemfile',
      'java/pom.xml',
      'android/app/build.gradle.kts',
      'android/build.gradle',
    ]);
    expect(found.services).toEqual([]);
    expect(found.unsupportedManifests).toEqual([
      'Cargo.toml',
      'android/build.gradle',
      'java/pom.xml',
      'ruby/Gemfile',
      'android/app/build.gradle.kts',
    ]);
  });

  // Fails if someone reads files whose names alone decide (a middleware,
  // a Cargo.toml), spending a GitHub call on each.
  it('reads only the manifests whose text decides something', () => {
    expect(
      manifestsToRead([
        'apps/web/package.json',
        'apps/web/next.config.ts',
        'apps/web/middleware.ts',
        'go.mod',
        'Cargo.toml',
        'py/pyproject.toml',
        'py/requirements.txt',
        'turbo.json',
      ]),
    ).toEqual([
      'apps/web/package.json',
      'go.mod',
      'py/pyproject.toml',
      'py/requirements.txt',
    ]);
  });
});

describe('where each folder is served', () => {
  const monorepo = discover({
    'apps/dashboard/package.json': json({
      name: '@acme/dashboard',
      dependencies: { next: '16.0.0' },
    }),
    'apps/docs/package.json': json({ dependencies: { astro: '5.0.0' } }),
    'apps/api/package.json': json({ dependencies: { fastify: '5.0.0' } }),
    'packages/cli/package.json': json({
      bin: 'cli.js',
      dependencies: { yargs: '18.0.0' },
    }),
  });

  // Fails if someone gives a monorepo's project deployment to every folder,
  // or to none, or gives a command-line tool hosts it does not serve.
  it("gives a project's production deployment to the folder of that name", () => {
    const hosts = assignHosts({
      repositoryName: 'platform',
      services: monorepo.services,
      deployments: [
        { environment: 'Production – dashboard', host: 'app.example.com' },
        { environment: 'Production – unknown', host: 'other.example.com' },
      ],
      vault: null,
    });
    expect(Object.fromEntries(hosts)).toEqual({
      'apps/dashboard': {
        hosts: ['app.example.com'],
        from: 'github_deployment',
      },
    });
  });

  // Fails if someone gives every vault host to every folder, or proposes a
  // host when the vault cannot say which folder serves it.
  it("matches the Brand Vault's hosts by their first label, and proposes none it cannot place", () => {
    const hosts = assignHosts({
      repositoryName: 'platform',
      services: monorepo.services,
      deployments: null,
      vault: {
        sites: ['docs.example.com', 'www.example.com'],
        servers: ['api.example.com'],
      },
    });
    expect(Object.fromEntries(hosts)).toEqual({
      'apps/docs': { hosts: ['docs.example.com'], from: 'brand_vault' },
      'apps/api': { hosts: ['api.example.com'], from: 'brand_vault' },
    });
  });
});
