import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import type {
  CompanyContext,
  Finding,
  ReadDocument,
} from '../../src/modules/brand-vaults/research/candidate.js';
import {
  linkKind,
  nextRoundUrls,
} from '../../src/modules/brand-vaults/research/discover.js';
import { readDocument } from '../../src/modules/brand-vaults/research/readers/index.js';
import { ReaderParseError } from '../../src/modules/brand-vaults/research/readers/parse.js';

/**
 * The exact readers, on documents in each source's own shape
 * (test/fixtures/brand-vaults/: the npm documents, the public MCP server's
 * handshake and the Sitecraft card are synthetic; the OpenAPI documents are
 * trimmed to the latest version and three operations).
 *
 * Fails if someone reads an OpenAPI operation without its server or
 * response, takes npm's `homepage` for the package's repository, drops an
 * MCP card's transport, reads a YAML OpenAPI description as a plain page (or
 * misses it when a change run asks for it as a change file) or
 * as JSON, drops a found surface's owner link (the snapshot
 * places a surface only under its live `belongs_to`, so the version would
 * lose it), attributes a competitor homepage's Organization JSON-LD to the
 * company, or lets one unparsable document stop the read, or stops making a
 * capability, with its operation, from an OpenAPI operation's summary or an
 * MCP card's described tool, or stops reading an MCP server's own tools/list.
 */

function fixture(name: string): string {
  return readFileSync(
    new URL(`../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );
}

/** A document no reader here should fail to parse. */
function parsed(error: ReaderParseError): never {
  throw error;
}

function read(
  url: string,
  file: string,
  context: CompanyContext,
  kind = 'file',
): Finding[] {
  const document: ReadDocument = {
    url,
    finalUrl: url,
    kind,
    text: fixture(file),
    source: 'public',
  };
  return readDocument(document, context, parsed).flatMap(
    ({ output }) => output.findings,
  );
}

const dbcloudSpec = JSON.parse(fixture('dbcloud-management-openapi.json')) as {
  components: { schemas: Record<string, unknown> };
};

// Mailer's own OpenAPI description, in YAML, as its llms.txt links it
// (captured 2026-11-04, trimmed to two operations and the schema they use).
const mailerSpec = parseYaml(fixture('mailer-openapi.yaml')) as {
  components: { schemas: Record<string, unknown> };
};

const dbcloud = { name: 'Dbcloud', domain: 'dbcloud.example' };
const mailer = { name: 'Mailer', domain: 'mailer.test' };
const payflow = { name: 'Payflow', domain: 'payflow.example' };
const sitecraft = { name: 'Sitecraft', domain: 'sitecraft.test' };
const postmark = { name: 'Postmark', domain: 'postmarkapp.test' };
const wikiask = { name: 'Wikiask', domain: 'wikiask.test' };
const tailspin = { name: 'Tailspin', domain: 'tailspin.test' };

/** The company owns what its own file describes (BV18). */
const ownedBy = (
  entity: { kind: 'api' | 'docs' | 'mcp_server'; key: string },
  company: { domain: string },
) => ({
  entity,
  attribute: 'belongs_to',
  value: {},
  link: { kind: 'company', key: company.domain },
});

it.each([
  {
    case: 'an OpenAPI operation, on its server, with its response and the components it references',
    findings: () =>
      read(
        'https://api.dbcloud.example/api/v1-json',
        'dbcloud-management-openapi.json',
        dbcloud,
      ),
    expected: [
      {
        entity: { kind: 'api', key: 'api.dbcloud.example' },
        attribute: 'base_url',
        value: { url: 'https://api.dbcloud.example', environment: 'live' },
      },
      {
        entity: { kind: 'api', key: 'api.dbcloud.example' },
        attribute: 'api_operation',
        value: {
          method: 'GET',
          path: '/v1/snippets/{id}',
          responses: {
            200: {
              $ref: '#/$defs/SnippetResponse_Output',
              $defs: {
                SnippetResponse_Output:
                  dbcloudSpec.components.schemas.SnippetResponse_Output,
              },
            },
          },
        },
      },
      {
        entity: { kind: 'api', key: 'api.dbcloud.example' },
        attribute: 'auth_scheme',
        value: { scheme: 'bearer' },
      },
      ownedBy({ kind: 'api', key: 'api.dbcloud.example' }, dbcloud),
    ],
  },
  {
    case: 'a YAML OpenAPI description, asked for by the kind its link gets',
    findings: () =>
      read(
        'https://mailer.test/openapi.yaml',
        'mailer-openapi.yaml',
        mailer,
        linkKind('https://mailer.test/openapi.yaml'),
      ),
    expected: [
      {
        entity: { kind: 'api', key: 'api.mailer.test' },
        attribute: 'base_url',
        value: { url: 'https://api.mailer.test', environment: 'live' },
      },
      {
        entity: { kind: 'api', key: 'api.mailer.test' },
        attribute: 'api_operation',
        value: {
          method: 'GET',
          path: '/emails/{email_id}',
          responses: {
            200: {
              $ref: '#/$defs/Email',
              $defs: { Email: mailerSpec.components.schemas.Email },
            },
          },
        },
      },
      {
        entity: { kind: 'api', key: 'api.mailer.test' },
        attribute: 'auth_scheme',
        value: { scheme: 'bearer' },
      },
      ownedBy({ kind: 'api', key: 'api.mailer.test' }, mailer),
    ],
  },
  {
    case: 'a YAML OpenAPI description a change run asks for as a change file',
    findings: () =>
      read(
        'https://mailer.test/openapi.yaml',
        'mailer-openapi.yaml',
        mailer,
        'change_file',
      ),
    expected: [
      {
        entity: { kind: 'api', key: 'api.mailer.test' },
        attribute: 'base_url',
        value: { url: 'https://api.mailer.test', environment: 'live' },
      },
      {
        entity: { kind: 'api', key: 'api.mailer.test' },
        attribute: 'api_operation',
        value: {
          method: 'GET',
          path: '/emails/{email_id}',
          responses: {
            200: {
              $ref: '#/$defs/Email',
              $defs: { Email: mailerSpec.components.schemas.Email },
            },
          },
        },
      },
      {
        entity: { kind: 'api', key: 'api.mailer.test' },
        attribute: 'auth_scheme',
        value: { scheme: 'bearer' },
      },
      ownedBy({ kind: 'api', key: 'api.mailer.test' }, mailer),
    ],
  },
  {
    case: "an llms.txt's key pages, of docs the company owns",
    findings: () =>
      read('https://mailer.test/llms.txt', 'mailer-llms.txt', mailer),
    expected: [
      {
        entity: { kind: 'docs', key: 'mailer.test' },
        attribute: 'key_page',
        value: {
          url: 'https://mailer.test/setup.md',
          purpose: 'Setup guide for agents',
        },
      },
      ownedBy({ kind: 'docs', key: 'mailer.test' }, mailer),
    ],
  },
  {
    case: 'an npm package: its repository, never its homepage',
    findings: () =>
      read(
        'https://registry.npmjs.org/ngx-payflow',
        'npm-ngx-payflow.json',
        payflow,
      ),
    expected: [
      {
        entity: { kind: 'sdk', key: 'npm:ngx-payflow' },
        attribute: 'source_repository',
        value: {
          url: 'https://github.com/angular-payments-example/ngx-payflow',
        },
      },
    ],
  },
  {
    // Fails if someone drops the install command, or leaves its release
    // unpinned: the install probe runs it, once per release (runtime LLD 11).
    case: "an npm CLI's install command, pinned to its latest release",
    findings: () =>
      read(
        'https://registry.npmjs.org/mailer-cli',
        'npm-mailer-cli.json',
        mailer,
      ),
    expected: [
      {
        entity: { kind: 'cli', key: 'npm:mailer-cli' },
        attribute: 'install_command',
        value: { command: 'npm i -g mailer-cli@2.27.0' },
      },
    ],
  },
  {
    // A public MCP server, read by the collector's own handshake with no
    // credentials (synthetic, in the collector's shape; Mailer's asks for
    // sign-in).
    case: "an MCP server's tools from its own tools/list",
    findings: () =>
      read(
        'https://mcp.wikiask.test/mcp',
        'wikiask-mcp-server.json',
        wikiask,
        'mcp_server',
      ),
    expected: [
      ...['ask_wiki_question', 'read_wiki_contents', 'read_wiki_structure'].map(
        (name) => ({
          entity: { kind: 'mcp_server', key: 'https://mcp.wikiask.test/mcp' },
          attribute: 'tool_name',
          value: { name },
        }),
      ),
      ownedBy(
        { kind: 'mcp_server', key: 'https://mcp.wikiask.test/mcp' },
        wikiask,
      ),
    ],
  },
  ...(
    [
      [
        'mailer-mcp-server-card.json',
        'https://mailer.test/.well-known/mcp/server-card.json',
        mailer,
        'https://mcp.mailer.test/mcp',
      ],
      [
        'mailer-mcp.json',
        'https://mailer.test/.well-known/mcp.json',
        mailer,
        'https://mcp.mailer.test/mcp',
      ],
      [
        'dbcloud-mcp-server-card.json',
        'https://dbcloud.example/.well-known/mcp/server-card.json',
        dbcloud,
        'https://mcp.dbcloud-com.test/mcp',
      ],
      [
        'sitecraft-mcp-server-card.json',
        'https://sitecraft.test/.well-known/mcp/server-card.json',
        sitecraft,
        'https://mcp.sitecraft.test/mcp',
      ],
    ] as const
  ).map(([file, url, context, remote]) => ({
    case: `an MCP card's remote transport (${file})`,
    findings: () => read(url, file, context),
    expected: [
      {
        entity: { kind: 'mcp_server', key: remote },
        attribute: 'transport',
        value: { kind: 'remote', transport: 'streamable-http', url: remote },
      },
      ownedBy({ kind: 'mcp_server', key: remote }, context),
    ],
  })),
])('reads $case', ({ findings, expected }) => {
  expect(findings()).toEqual(
    expect.arrayContaining(
      expected.map((finding) => ({ link: null, ...finding })),
    ),
  );
});

// Jobs come only from the understanding's job lister (understanding LLD
// §7): Mailer's own OpenAPI file and MCP card still give their operations
// and tool names, never a job. Fails if someone wires `operationCapability`
// or `toolCapabilities` back into either reader.
it.each([
  { file: 'mailer-openapi.yaml', url: 'https://mailer.test/openapi.yaml' },
  { file: 'mailer-mcp.json', url: 'https://mailer.test/.well-known/mcp.json' },
])('gives no job from $file', ({ file, url }) => {
  const findings = read(url, file, mailer);
  expect(findings.length).toBeGreaterThan(0);
  expect(findings.filter(({ entity }) => entity.kind === 'capability')).toEqual(
    [],
  );
});

it.each([
  {
    // A competitor's homepage (synthetic: its head and three JSON-LD
    // blocks), read as Mailer's competitor in round 2.
    case: "a competitor homepage's Organization and SoftwareApplication JSON-LD",
    url: 'https://postmarkapp.test/',
    file: 'postmark-homepage.html',
    context: mailer,
    kind: 'competitor_homepage',
  },
])(
  'states nothing about the company from $case',
  ({ url, file, context, kind }) => {
    expect(read(url, file, context, kind)).toEqual([]);
  },
);

it('makes no product of a page marked up as a SoftwareApplication (R1)', () => {
  // An Airtable integration page (synthetic: its Organization and
  // SoftwareApplication JSON-LD). Fails if someone reads
  // products from page markup again: every integration page became a
  // product ("Tailspin + Airtable"), 74 on Tailspin's local chain.
  const findings = read(
    'https://tailspin.test/integrations/airtable',
    'tailspin-integration-airtable-trimmed.html',
    tailspin,
    'page',
  );
  expect(findings.filter(({ entity }) => entity.kind === 'product')).toEqual(
    [],
  );
  expect(findings).toContainEqual({
    entity: { kind: 'company', key: 'tailspin.test' },
    attribute: 'name',
    value: { text: 'Tailspin' },
    link: null,
  });
});

it.each([
  {
    case: 'an npm package whose homepage is not its repository',
    url: 'https://registry.npmjs.org/ngx-payflow',
    file: 'npm-ngx-payflow.json',
    context: payflow,
    packages: [
      {
        key: 'npm:ngx-payflow',
        status: 'found',
        repository: 'https://github.com/angular-payments-example/ngx-payflow',
        registryName: null,
      },
    ],
  },
])('records $case for the verifier', ({ url, file, context, packages }) => {
  const document: ReadDocument = {
    url,
    finalUrl: url,
    kind: 'registry',
    text: fixture(file),
    source: 'public',
  };
  expect(
    readDocument(document, context, parsed).flatMap(
      ({ output }) => output.packages,
    ),
  ).toEqual(packages);
});

it.each([
  {
    // A competitor's homepage (synthetic) answered where its MCP card
    // would be: a site that serves its HTML at every path.
    case: 'an HTML page served at an MCP card path',
    document: {
      url: 'https://postmarkapp.test/.well-known/mcp.json',
      finalUrl: 'https://postmarkapp.test/.well-known/mcp.json',
      kind: 'mcp_card',
      text: fixture('postmark-homepage.html'),
      source: 'public',
    } satisfies ReadDocument,
    context: postmark,
    unparsableBy: ['mcp-card'],
    readBy: ['json-ld'],
  },
])('reads on past $case', ({ document, context, unparsableBy, readBy }) => {
  const unparsable: ReaderParseError[] = [];
  const read = readDocument(document, context, (error) =>
    unparsable.push(error),
  );
  expect(read.map(({ reader }) => reader.name)).toEqual(readBy);
  expect(unparsable.map(({ message }) => message)).toEqual(
    unparsableBy.map(
      (reader) => `Reading ${document.url} as ${reader} failed: it is not JSON`,
    ),
  );
});

it.each([
  {
    // Fails if someone types every llms.txt link a page: Mailer's llms.txt
    // links its OpenAPI document and its docs' own llms.txt, which need
    // their exact readers. Fails too if someone asks for its pages again:
    // they are read only when a top job cites them (research redesign R5).
    case: "Mailer's llms.txt links",
    url: 'https://mailer.test/llms.txt',
    file: 'mailer-llms.txt',
    context: mailer,
    urls: [
      { url: 'https://mailer.test/openapi.json', kind: 'openapi' },
      { url: 'https://mailer.test/docs/llms.txt', kind: 'llms_txt' },
    ],
  },
])('asks for $case by their kind', ({ url, file, context, urls }) => {
  const document: ReadDocument = {
    url,
    finalUrl: url,
    kind: 'llms_txt',
    text: fixture(file),
    source: 'public',
  };
  const asked = readDocument(document, context, parsed).flatMap(
    ({ output }) => output.urls,
  );
  expect(asked).toEqual(expect.arrayContaining(urls));
  expect(asked.filter(({ kind }) => kind === 'page')).toEqual([]);
});

// agentrail.co's MCP files (captured 2026-11-09): `/.well-known/mcp.json`
// lists the product's server (mcp.agentrail.co/mcp, with its card) and the
// site's newsletter server, "not the product"; the seed's
// `/.well-known/mcp/server-card.json` is that newsletter server's card, with
// no tools.
const agentrail = { name: 'Agentrail', domain: 'agentrail.co' };
const agentrailMcp: ReadDocument = {
  url: 'https://www.agentrail.co/.well-known/mcp.json',
  finalUrl: 'https://www.agentrail.co/.well-known/mcp.json',
  kind: 'mcp_card',
  text: fixture('agentrail-mcp.json'),
  source: 'public',
};
const agentrailCard: ReadDocument = {
  url: 'https://www.agentrail.co/.well-known/mcp/server-card.json',
  finalUrl: 'https://www.agentrail.co/.well-known/mcp/server-card.json',
  kind: 'mcp_card',
  text: fixture('agentrail-mcp-server-card.json'),
  source: 'public',
};

// Fails if someone stops reading an mcp.json's `servers` list (the
// product's server and its card are never found), or asks the newsletter
// server's tools again: its join_waitlist, check_waitlist_spot,
// get_waitlist_count and list_trails were filed as the top product's
// capabilities on 2026-11-09.
it("asks for the product server's card and never the tools of a server a card says isn't the product", () => {
  const documents = [agentrailCard, agentrailMcp];
  const urls = nextRoundUrls({
    documents,
    readerOutputs: documents.flatMap((document) =>
      readDocument(document, agentrail, parsed).map(({ output }) => output),
    ),
    domain: agentrail.domain,
    alreadyAsked: new Set(documents.map(({ url }) => url)),
    // The newest full run read the newsletter server too.
    extra: [{ url: 'https://www.agentrail.co/mcp', kind: 'mcp_server' }],
  });
  expect(urls).toContainEqual({
    url: 'https://www.agentrail.co/.well-known/mcp/product-server-card.json',
    kind: 'mcp_card',
  });
  // The product's server is asked for its own tools; the newsletter's never.
  expect(urls.filter(({ kind }) => kind === 'mcp_server')).toEqual([
    { url: 'https://mcp.agentrail.co/mcp', kind: 'mcp_server' },
  ]);
  expect(
    read(agentrailMcp.url, 'agentrail-mcp.json', agentrail, 'mcp_card').filter(
      ({ attribute }) => attribute === 'transport',
    ),
  ).toEqual(
    ['https://mcp.agentrail.co/mcp', 'https://www.agentrail.co/mcp'].map(
      (url) => ({
        entity: { kind: 'mcp_server', key: url },
        attribute: 'transport',
        value: { kind: 'remote', transport: 'streamable-http', url },
        link: null,
      }),
    ),
  );
});

// Fails if someone accepts a JSON document as an OpenAPI description because
// an `"openapi"` key appears in it: agentrail.co's mcp.json names its
// newsletter server's `openapi` URL inside a server object, and was read as
// an API keyed mcp.agentrail.co/mcp with protocol rest.
it('reads no API from a document that is not an OpenAPI description', () => {
  expect(
    read(agentrailMcp.url, 'agentrail-mcp.json', agentrail, 'mcp_card').filter(
      ({ entity }) => entity.kind === 'api',
    ),
  ).toEqual([]);
});

// Fails if someone keys an API through a DNS name check: a templated server
// (`https://{subdomain}.example.com/api/v2`, Zendesk's shape) is no valid
// hostname, and the whole API, its operations and auth schemes went unread
// (#907 review).
it('keys an API on a templated server by its host and path', () => {
  const spec: ReadDocument = {
    url: 'https://developer.example.com/openapi.json',
    finalUrl: 'https://developer.example.com/openapi.json',
    kind: 'file',
    text: JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Example', version: '2' },
      servers: [{ url: 'https://{subdomain}.example.com/api/v2' }],
      paths: {
        '/tickets': {
          get: { summary: 'List tickets', responses: { 200: {} } },
        },
      },
    }),
    source: 'public',
  };
  expect(
    new Set(
      readDocument(spec, { name: 'Example', domain: 'example.com' }, parsed)
        .flatMap(({ output }) => output.findings)
        .filter(({ entity }) => entity.kind === 'api')
        .map(({ entity }) => entity.key),
    ),
  ).toEqual(new Set(['{subdomain}.example.com/api/v2']));
});

// Fails if someone takes the company's GitHub organisation from every
// repository its pages link: Buildrunner's homepage links its customers'
// repositories (zen-browser, tursodatabase, celery, LadybirdBrowser), none of
// them Buildrunner's; Mailer's llms.txt links mailer/mailer-cli and
// mailer/mailer-mcp, so a CLI named otherwise in Mailer's organisation would
// link back from its repository (as Cloudflare's wrangler does from
// cloudflare/workers-sdk, measured 2026-11-21).
it("takes the company's GitHub organisation from its own pages' links", () => {
  const orgs = (findings: Finding[]) =>
    findings
      .filter(({ attribute }) => attribute === 'github_org')
      .map(({ value }) => value.org);
  expect(
    orgs(
      read(
        'https://www.buildrunner.test/',
        'buildrunner-profile-documents.txt',
        { name: 'Buildrunner', domain: 'buildrunner.test' },
        'homepage',
      ),
    ),
  ).toEqual([]);
  expect(
    orgs(
      read(
        'https://mailer.test/llms.txt',
        'mailer-llms.txt',
        { name: 'Mailer', domain: 'mailer.test' },
        'llms_txt',
      ),
    ),
  ).toEqual(['mailer']);
  // A full stop after a link in prose is no part of the organisation, and
  // an organisation only containing the label is a stranger's.
  const page = (text: string, domain: string) =>
    orgs(
      readDocument(
        {
          url: `https://${domain}/docs`,
          finalUrl: `https://${domain}/docs`,
          kind: 'page',
          text,
          source: 'public',
        },
        { name: domain, domain },
        parsed,
      ).flatMap(({ output }) => output.findings),
    );
  expect(
    page(
      'Our SDKs are open source at https://github.com/mailer.',
      'mailer.test',
    ),
  ).toEqual(['mailer']);
  expect(
    page(
      'Run your tests with https://github.com/microsoft/playwright',
      'micro.test',
    ),
  ).toEqual([]);
});

// Fails if github-manifest tries to JSON.parse an HTML GitHub blob page instead
// of queueing the corresponding raw.githubusercontent.com file URL.
it('queues raw.githubusercontent.com when a github.com blob package.json returns HTML', () => {
  const results = readDocument(
    {
      url: 'https://github.com/example-org/example-cli/blob/main/packages/cli/package.json',
      finalUrl:
        'https://github.com/example-org/example-cli/blob/main/packages/cli/package.json',
      kind: 'file',
      text: '\n<!DOCTYPE html><html><body>GitHub blob wrapper</body></html>',
      source: 'public',
    },
    { name: 'Patchy', domain: 'patchyhq.test' },
    parsed,
  );
  const manifest = results.find(
    ({ reader }) => reader.name === 'github-manifest',
  );
  expect(manifest?.output.findings).toEqual([]);
  expect(manifest?.output.urls).toEqual([
    {
      url: 'https://raw.githubusercontent.com/example-org/example-cli/main/packages/cli/package.json',
      kind: 'file',
    },
  ]);
});
