import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type {
  Candidate,
  CandidateSource,
  EntityRef,
  PackageRecord,
} from '../../../src/modules/brand-vaults/research/candidate.js';
import {
  type BrandRejectionReason,
  installedOrLinkedPackages,
  installedPackages,
  linksBack,
  rejectedPackages,
  storedRejection,
  verifyCandidate,
  type VerifierContext,
} from '../../../src/modules/brand-vaults/research/verifier.js';

// npm's registry JSON for look-alike packages (synthetic, in npm's shape)
// (agentrail/apps/api/test/fixtures/brand-vaults/npm-look-alike-packages.json).
const npm = JSON.parse(
  readFileSync(
    new URL(
      '../../fixtures/brand-vaults/npm-look-alike-packages.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  packages: {
    name: string;
    version: string;
    repository: { url: string } | null;
  }[];
};

function registryRecord(name: string, version: string): PackageRecord {
  const found = npm.packages.find(
    (entry) => entry.name === name && entry.version === version,
  );
  if (!found) throw new Error(`no fixture for ${name}@${version}`);
  return {
    key: `npm:${name}`,
    status: 'found',
    repository: found.repository?.url ?? null,
    registryName: null,
  };
}

function capture(
  url: string,
  origin: 'registry' | 'page' | 'model',
): CandidateSource {
  return { kind: 'capture', captureId: 'c-1', url, origin, excerpt: null };
}

function context(
  overrides: Partial<VerifierContext> & Pick<VerifierContext, 'company'>,
): VerifierContext {
  return {
    githubOrgs: new Set(),
    namedInOwnDocs: new Set(),
    packages: new Map(),
    verifiedCompetitorDomains: new Set(),
    surfaceOwners: new Map(),
    companyNames: new Set(['mailer']),
    soleProductKey: null,
    ...overrides,
  };
}

function packageCandidate(name: string, registry = 'npm'): Candidate {
  return {
    entity: { kind: 'sdk', key: `${registry}:${name}` },
    attribute: 'registry_package',
    value: { registry, package: name, role: 'library' },
    link: null,
    source: capture(`https://registry.npmjs.org/${name}`, 'registry'),
  };
}

const PAYFLOW = { name: 'Payflow', domain: 'payflow.example' };
const MAILER = { name: 'Mailer', domain: 'mailer.test' };
const COPILOT: EntityRef = {
  kind: 'competitor',
  key: 'github.com/features/copilot',
};
const COPILOT_DOCS: EntityRef = {
  kind: 'docs',
  key: 'docs.github.com/copilot',
};

function copilotHost(value: { host: string; path?: string }): Candidate {
  return {
    entity: COPILOT_DOCS,
    attribute: 'host',
    value,
    link: null,
    source: capture('https://greptile.test/vs/copilot', 'page'),
  };
}

const MAILER_CLAIM: Candidate['value'] = {
  text: 'Send emails in minutes',
  url: 'https://mailer.test/',
};

describe('verifyCandidate', () => {
  // Fails if placeholder hosts can pass as a surface or the target of a link.
  it.each([
    'post.EXAMPLE.com./v1',
    'api.example.net/v1',
    'api.example.org/v1',
    'api.example/v1',
    'api.invalid/v1',
    'api.test/v1',
    'local.localhost:8443/v1',
  ])('rejects a surface link to %s', (key) => {
    expect(
      verifyCandidate(
        {
          entity: { kind: 'capability', key: 'mailer/send' },
          attribute: 'done_on',
          value: {},
          link: { kind: 'api', key },
          source: capture('https://mailer.test/docs', 'model'),
        },
        context({ company: MAILER }),
      ),
    ).toBe('reserved_surface_host');
  });

  it.each<{
    name: string;
    candidate: Candidate;
    context: VerifierContext;
    expected: BrandRejectionReason | null;
  }>([
    {
      // ngx-payflow's repository is angular-payments-example/ngx-payflow
      // and its homepage ngx-payflow.test; nothing links it to Payflow.
      name: 'a look-alike whose repository is outside the company is not linked back',
      candidate: packageCandidate('ngx-payflow'),
      context: context({
        company: PAYFLOW,
        githubOrgs: new Set(['payflow']),
        packages: new Map([
          ['npm:ngx-payflow', registryRecord('ngx-payflow', '22.10.2')],
        ]),
      }),
      expected: 'no_link_back',
    },
    {
      // Fails if someone accepts a package's other facts when its link-back
      // failed: npm's ngx-payflow document also states its repository, and
      // that fact is no more Payflow's than the package is (HLD §5.5).
      name: "a look-alike's other registry facts are not linked back either",
      candidate: {
        entity: { kind: 'sdk', key: 'npm:ngx-payflow' },
        attribute: 'source_repository',
        value: {
          url: 'https://github.com/angular-payments-example/ngx-payflow',
        },
        link: null,
        source: capture('https://registry.npmjs.org/ngx-payflow', 'registry'),
      },
      context: context({
        company: PAYFLOW,
        githubOrgs: new Set(['payflow']),
        packages: new Map([
          ['npm:ngx-payflow', registryRecord('ngx-payflow', '22.10.2')],
        ]),
      }),
      expected: 'no_link_back',
    },
    {
      name: 'n8n-nodes-mailer while it lived in a personal repository is not linked back',
      candidate: packageCandidate('n8n-nodes-mailer'),
      context: context({
        company: MAILER,
        githubOrgs: new Set(['mailer']),
        packages: new Map([
          ['npm:n8n-nodes-mailer', registryRecord('n8n-nodes-mailer', '1.0.0')],
        ]),
      }),
      expected: 'no_link_back',
    },
    {
      name: "n8n-nodes-mailer from Mailer's own organisation links back",
      candidate: packageCandidate('n8n-nodes-mailer'),
      context: context({
        company: MAILER,
        githubOrgs: new Set(['mailer']),
        packages: new Map([
          ['npm:n8n-nodes-mailer', registryRecord('n8n-nodes-mailer', '3.2.0')],
        ]),
      }),
      expected: null,
    },
    {
      name: 'a package the company docs name links back',
      candidate: packageCandidate('ngx-payflow'),
      context: context({
        company: PAYFLOW,
        githubOrgs: new Set(['payflow']),
        namedInOwnDocs: new Set(['ngx-payflow']),
        packages: new Map([
          ['npm:ngx-payflow', registryRecord('ngx-payflow', '22.10.2')],
        ]),
      }),
      expected: null,
    },
    {
      // HLD §11: context.dev's payflow-python answered 404 on PyPI.
      name: 'a package the registry does not have is rejected',
      candidate: packageCandidate('payflow-python', 'pypi'),
      context: context({
        company: PAYFLOW,
        packages: new Map([
          [
            'pypi:payflow-python',
            { key: 'pypi:payflow-python', status: 'not_found' },
          ],
        ]),
      }),
      expected: 'not_in_registry',
    },
    {
      // Fails if someone lets a provider's identifier through unchecked:
      // Parallel answered Buildrunner's `@usebuildrunner/sandbox` (404 on npm)
      // in the 2026-11-08 local run, no registry read it and no page of
      // Buildrunner's names it, and it went live.
      name: "a research provider's package nothing links back is rejected",
      candidate: {
        ...packageCandidate('@usebuildrunner/sandbox'),
        source: {
          kind: 'research',
          captureId: 'c-1',
          url: 'https://www.buildrunner.test/',
          provider: 'parallel',
          confidence: 'high',
          excerpt: { text: '@usebuildrunner/sandbox', located: true },
        },
      },
      context: context({
        company: { name: 'Buildrunner', domain: 'buildrunner.test' },
      }),
      expected: 'no_link_back',
    },
    {
      // parcelbox.test's local vault (ibxsh4, 2026-11-09) kept `sdk
      // binary:parcelbox`, a research provider's identifier in a "binary"
      // registry, because its homepage runs `npm install -g parcelbox`. Fails
      // if someone lets an npm install vouch for a package in another
      // registry that happens to share the name.
      name: "the company's npm install never vouches for a provider's binary of the same name",
      candidate: {
        entity: { kind: 'sdk', key: 'binary:parcelbox' },
        attribute: 'registry_package',
        value: { role: 'library', package: 'parcelbox', registry: 'binary' },
        link: null,
        source: {
          kind: 'research',
          captureId: 'c-1',
          url: 'https://parcelbox.test/',
          provider: 'parallel',
          confidence: 'high',
          excerpt: { text: 'npm install -g parcelbox', located: true },
        },
      },
      context: context({
        company: { name: 'ParcelBox', domain: 'parcelbox.test' },
        namedInOwnDocs: new Set(['parcelbox']),
      }),
      expected: 'no_link_back',
    },
    {
      name: 'a registry that could not be read leaves the package pending',
      candidate: packageCandidate('ngx-payflow'),
      context: context({
        company: PAYFLOW,
        packages: new Map([
          ['npm:ngx-payflow', { key: 'npm:ngx-payflow', status: 'unread' }],
        ]),
      }),
      expected: null,
    },
    {
      // Fails if someone drops the one-line exception (R2): ParcelBox sells
      // one line under its own name, so its only product is "ParcelBox".
      name: "a company's only product may carry the company's name",
      candidate: {
        entity: { kind: 'product', key: 'parcelbox' },
        attribute: 'name',
        value: { text: 'ParcelBox' },
        link: null,
        source: capture('https://parcelbox.test/llms.txt', 'page'),
      },
      context: context({
        company: { name: 'ParcelBox', domain: 'parcelbox.test' },
        companyNames: new Set(['parcelbox']),
        soleProductKey: 'parcelbox',
      }),
      expected: null,
    },
    {
      // HLD §10 walk-through 4: Copilot is path-scoped inside GitHub.
      name: 'all of docs.github.com is never a competitor host',
      candidate: copilotHost({ host: 'docs.github.com' }),
      context: context({
        company: { name: 'Greptile', domain: 'greptile.test' },
        surfaceOwners: new Map([['docs:docs.github.com/copilot', COPILOT]]),
      }),
      expected: 'not_path_scoped',
    },
    {
      name: 'docs.github.com/copilot is a competitor host',
      candidate: copilotHost({ host: 'docs.github.com', path: '/copilot' }),
      context: context({
        company: { name: 'Greptile', domain: 'greptile.test' },
        surfaceOwners: new Map([['docs:docs.github.com/copilot', COPILOT]]),
      }),
      expected: null,
    },
    {
      name: "a model's value whose excerpt isn't in the capture is rejected",
      candidate: {
        entity: { kind: 'claim', key: 'send-emails-in-minutes' },
        attribute: 'claim_text',
        value: MAILER_CLAIM,
        link: null,
        source: {
          kind: 'capture',
          captureId: 'c-2',
          url: 'https://mailer.test/',
          origin: 'model',
          excerpt: { text: 'Send emails in minutes', located: false },
        },
      },
      context: context({ company: MAILER }),
      expected: 'excerpt_not_found',
    },
    {
      name: "a model's value whose excerpt is in the capture passes",
      candidate: {
        entity: { kind: 'claim', key: 'send-emails-in-minutes' },
        attribute: 'claim_text',
        value: MAILER_CLAIM,
        link: null,
        source: {
          kind: 'capture',
          captureId: 'c-2',
          url: 'https://mailer.test/',
          origin: 'model',
          excerpt: { text: 'Send emails in minutes', located: true },
        },
      },
      context: context({ company: MAILER }),
      expected: null,
    },
    // An OpenAPI or MCP reader, or a provider's answer, files what it can't
    // place under the company's name as a product (`mainProductRef`).
    // Fails if someone drops the R2 check: the company becomes a product,
    // the top one generation drafts for.
    {
      name: 'a product named only as the company is rejected (R2)',
      candidate: {
        entity: { kind: 'product', key: 'mailer' },
        attribute: 'name',
        value: { text: 'Mailer' },
        link: null,
        source: {
          kind: 'capture',
          captureId: 'c-3',
          url: 'https://mailer.test/',
          origin: 'model',
          excerpt: { text: 'Mailer', located: true },
        },
      },
      context: context({ company: MAILER }),
      expected: 'named_as_company',
    },
    {
      name: 'a product line carrying the company name is kept',
      candidate: {
        entity: { kind: 'product', key: 'mailer-broadcasts' },
        attribute: 'name',
        value: { text: 'Mailer Broadcasts' },
        link: null,
        source: {
          kind: 'capture',
          captureId: 'c-4',
          url: 'https://mailer.test/',
          origin: 'model',
          excerpt: { text: 'Mailer Broadcasts', located: true },
        },
      },
      context: context({ company: MAILER }),
      expected: null,
    },
  ])('$name', ({ candidate, context: verifierContext, expected }) => {
    expect(verifyCandidate(candidate, verifierContext)).toBe(expected);
  });
});

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );
}

describe('the install probe link-back', () => {
  // Buildrunner's llms.txt (captured) links its docs page
  // /buildrunner-cli/overview. Fails if someone lets a page that only
  // mentions a package's name count as naming it: on 2026-11-07 that
  // installed a stranger's npm buildrunner-cli and filed its 20 commands as
  // Buildrunner's.
  it("doesn't take a docs URL with the package's name for the company naming it", () => {
    expect(
      installedOrLinkedPackages(
        [fixture('buildrunner-llms.txt')],
        [
          { registry: 'npm', name: 'buildrunner-cli' },
          { registry: 'npm', name: 'buildrunner' },
        ],
      ),
    ).toEqual([]);
  });

  // Fails if someone narrows link-back so the company's own CLI is no longer
  // probed: npm's mailer-cli (synthetic) names github.com/mailer/mailer-cli,
  // in Mailer's own organisation, though Mailer's llms.txt never installs it.
  it("links back the company's CLI whose repository is in its GitHub organisation", () => {
    const mailerCli = JSON.parse(fixture('npm-mailer-cli.json')) as {
      repository: { url: string };
    };
    const subject = { packageKey: 'npm:mailer-cli', name: 'mailer-cli' };
    const packages = new Map<string, PackageRecord>([
      [
        'npm:mailer-cli',
        {
          key: 'npm:mailer-cli',
          status: 'found',
          repository: mailerCli.repository.url,
          registryName: null,
        },
      ],
    ]);
    expect(
      installedOrLinkedPackages(
        [fixture('mailer-llms.txt')],
        [{ registry: 'npm', name: 'mailer-cli' }],
      ),
    ).toEqual([]);
    expect(
      linksBack(subject, {
        company: MAILER,
        githubOrgs: new Set(['mailer']),
        namedInOwnDocs: new Set(),
        packages,
      }),
    ).toBe(true);
  });

  // Buildrunner at checkpoint 3 (2026-11-21): its Nx caching guide
  // (docs.buildrunner.test/buildrunner-caching/nx-build-caching.md) runs
  // `npx nx`, which made Nx's CLI, from github.com/nrwl/nx, Buildrunner's.
  // Fails if someone lets a package the company's pages merely run link back.
  it("never links back another company's tool the company's pages run", () => {
    const page = '      - run: npm ci && npx nx run-many -t $TARGETS';
    expect(
      installedOrLinkedPackages([page], [{ registry: 'npm', name: 'nx' }]),
    ).toEqual(['nx']);
    expect(
      linksBack(
        { packageKey: 'npm:nx', name: 'nx' },
        {
          company: { name: 'Buildrunner', domain: 'buildrunner.test' },
          githubOrgs: new Set(['usebuildrunner']),
          namedInOwnDocs: new Set(['nx']),
          packages: new Map<string, PackageRecord>([
            [
              'npm:nx',
              {
                key: 'npm:nx',
                status: 'found',
                repository: 'https://github.com/nrwl/nx',
                registryName: null,
              },
            ],
          ]),
        },
      ),
    ).toBe(false);
  });

  // Excerpts of real pages (package-reference-excerpts.json).
  const excerpts = (
    JSON.parse(fixture('package-reference-excerpts.json')) as {
      excerpts: Record<string, { html: string }>;
    }
  ).excerpts;
  const excerpt = (key: string): string => {
    const found = excerpts[key];
    if (!found) throw new Error(`no excerpt ${key}`);
    return found.html;
  };

  // Fails if someone drops tags with their link destinations: Dbcloud's CLI
  // page links npm as <a href="https://www.npmjs.com/package/dbcloud">npm</a>.
  it('counts a link to the package on its registry', () => {
    expect(
      installedOrLinkedPackages(
        [excerpt('dbcloud-npm-link')],
        [{ registry: 'npm', name: 'dbcloud' }],
      ),
    ).toEqual(['dbcloud']);
  });

  // Fails if someone counts only the first package of an install command:
  // React Email's setup page runs `npm install react-email react react-dom -E`
  // as a highlighted code block.
  it('counts every package an install command names', () => {
    expect(
      installedOrLinkedPackages(
        [excerpt('react-email-install')],
        [
          { registry: 'npm', name: 'react-email' },
          { registry: 'npm', name: 'react-dom' },
        ],
      ),
    ).toEqual(['react-email', 'react-dom']);
  });

  // Fails if someone counts a runner's own arguments as packages: Neon's CLI
  // page runs `npx neon@latest skills -y`, which runs `neon`, not `skills`.
  it("counts only the package a runner runs, not that package's arguments", () => {
    expect(
      installedOrLinkedPackages(
        [excerpt('neon-npx-skills')],
        [
          { registry: 'npm', name: 'neon' },
          { registry: 'npm', name: 'skills' },
        ],
      ),
    ).toEqual(['neon']);
  });

  // Buildrunner's own blog pages (captured 2026-11-09) name `npm install` in
  // sentences: "Docker can reuse the cached layer for RUN npm install, even
  // if …", "Use tools like npm ci instead of npm install for faster
  // installations". Fails if someone lets a word after an installer in a
  // sentence count as a package again: they read as `npm:even`,
  // `npm:instruction`, `npm:so` and `npm:for`.
  const blog = (
    JSON.parse(fixture('buildrunner-blog-npm-install-excerpts.json')) as {
      excerpts: Record<string, { html: string[] }>;
    }
  ).excerpts;
  const blogPages = Object.values(blog).map(({ html }) => html.join('\n'));
  it("doesn't read a sentence naming an installer as an install command", () => {
    expect(installedPackages(blogPages)).toEqual([]);
    expect(
      installedOrLinkedPackages(
        blogPages,
        ['even', 'instruction', 'so', 'for'].map((name) => ({
          registry: 'npm',
          name,
        })),
      ),
    ).toEqual([]);
  });

  // Fails if someone lets only bare flags stand between a command at the start
  // of a line and its package again: `--registry=<url>` is a valid npm flag
  // with a value, and the company's SDK after it is still the package.
  it('reads the package after a flag with a value at the start of a command', () => {
    expect(
      installedPackages([
        'npm install --registry=https://registry.npmjs.org mailer',
      ]),
    ).toEqual([{ registry: 'npm', name: 'mailer' }]);
  });

  // parcelbox.test's synthetic homepage installs `npm install -g parcelbox` in
  // code and says "from Python: pip install parcelbox-sdk." in a sentence.
  // Fails if someone compares npm names in lower case again (npm's names
  // are case-sensitive: a stranger's `Parcelbox` is not `parcelbox`), or
  // stops reading a command that ends a sentence.
  it('compares an npm name exactly and a PyPI name in any case', () => {
    const homepage = fixture('parcelboxsh-homepage.html');
    expect(
      installedOrLinkedPackages(
        [homepage],
        [
          { registry: 'npm', name: 'Parcelbox' },
          { registry: 'npm', name: 'parcelbox' },
          { registry: 'pypi', name: 'Parcelbox-SDK' },
        ],
      ),
    ).toEqual(['parcelbox', 'parcelbox-sdk']);
    const company = { name: 'ParcelBox', domain: 'parcelbox.test' };
    expect(
      verifyCandidate(
        packageCandidate('Parcelbox'),
        context({
          company,
          namedInOwnDocs: new Set(['parcelbox']),
          packages: new Map([
            [
              'npm:Parcelbox',
              {
                key: 'npm:Parcelbox',
                status: 'found',
                repository: null,
                registryName: null,
              },
            ],
          ]),
        }),
      ),
    ).toBe('no_link_back');
  });
});

describe('a stored research fact checked again', () => {
  // A stranger's npm `buildrunner` (repository outside Buildrunner's GitHub
  // organisation) that a prose line once linked back.
  const BUILDRUNNER = { name: 'Buildrunner', domain: 'buildrunner.test' };
  const REGISTRY = 'https://registry.npmjs.org/buildrunner';
  const stored = (
    url: string,
    origin: 'registry' | 'page',
  ): Parameters<typeof storedRejection>[0] => ({
    id: 'f-1',
    entity: { kind: 'sdk', key: 'npm:buildrunner' },
    attribute: 'registry_package',
    value: { registry: 'npm', package: 'buildrunner', role: 'library' },
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [
      {
        origin,
        url,
        captureId: 'c-1',
        privateUrl: null,
        privateSha256: null,
        simulationRunId: null,
        attemptId: null,
        attemptScope: null,
        provider: null,
        confidence: null,
        excerpt: null,
      },
    ],
  });
  // Fails if a full refresh rechecks new hosts but skips a stored placeholder.
  it('rejects a stored API host even if its path would otherwise be valid', () => {
    expect(
      storedRejection(
        {
          ...stored('https://mailer.test/docs', 'page'),
          entity: { kind: 'api', key: 'post.example.com/v1' },
          attribute: 'host',
          value: { host: 'post.example.com', path: '/v1' },
        },
        context({ company: MAILER }),
        false,
      ),
    ).toBe('reserved_surface_host');
  });

  const stranger = new Map<string, PackageRecord>([
    [
      'npm:buildrunner',
      {
        key: 'npm:buildrunner',
        status: 'found',
        repository: 'git+https://github.com/someone-else/buildrunner.git',
        registryName: null,
      },
    ],
  ]);

  // Fails if someone stops checking stored facts against this run's
  // registry read, or judges a package whose registry wasn't read, or lets
  // the company's own page stating it count for nothing.
  it.each<{
    name: string;
    url: string;
    origin: 'registry' | 'page';
    packages: Map<string, PackageRecord>;
    expected: BrandRejectionReason | null;
  }>([
    {
      name: 'a package this run read that nothing links back fails',
      url: REGISTRY,
      origin: 'registry',
      packages: stranger,
      expected: 'no_link_back',
    },
    {
      name: "a package whose registry this run didn't read is not judged",
      url: REGISTRY,
      origin: 'registry',
      packages: new Map(),
      expected: null,
    },
    {
      name: "a package the company's own page states passes",
      url: 'https://docs.buildrunner.test/cli',
      origin: 'page',
      packages: stranger,
      expected: null,
    },
  ])('$name', ({ url, origin, packages, expected }) => {
    expect(
      storedRejection(
        stored(url, origin),
        context({ company: BUILDRUNNER, packages }),
        true,
      ),
    ).toBe(expected);
  });

  // parcelbox.test's homepage carries `pip install parcelbox-sdk.`; a weekly
  // run that couldn't read it doesn't know the company still installs it.
  // Fails if someone judges a stored package's link-back when one of the
  // company's own pages this run asked for was not read.
  it("doesn't judge a package when one of the company's own pages wasn't read", () => {
    expect(
      storedRejection(
        stored(REGISTRY, 'registry'),
        context({ company: BUILDRUNNER, packages: stranger }),
        false,
      ),
    ).toBeNull();
  });

  // Fails if someone lets a rejected package's other facts stay: its
  // binary, version and link to its owner went live beside it.
  it("rejects the whole entity of a package this run's registry read rejects", () => {
    expect(
      rejectedPackages(
        { candidates: [], current: [stored(REGISTRY, 'registry')] },
        context({ company: BUILDRUNNER, packages: stranger }),
      ),
    ).toEqual(new Set(['sdk:npm:buildrunner']));
  });
});
