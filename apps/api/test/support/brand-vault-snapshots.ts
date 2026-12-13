import { readFileSync } from 'node:fs';

import type { BrandVaultSnapshot } from '@agentrail/contracts';

import type {
  CurrentFact,
  EntityRef,
} from '../../src/modules/brand-vaults/research/candidate.js';
import {
  buildSnapshot,
  type SnapshotEntity,
} from '../../src/modules/brand-vaults/snapshot.js';

/**
 * Vault versions for generation's tests, built by the Brand Vault's own
 * `buildSnapshot` from fact rows, so their shape is exactly what a version
 * publishes. Every value is copied from a captured file in
 * `test/fixtures/brand-vaults/`:
 *
 * - Mailer: `mailer-llms.txt` (the API host, `POST /emails`, Bearer auth,
 *   "the email API for developers"), `npm-mailer.json` (the `mailer`
 *   package), `npm-mailer-cli.json` (the `mailer` binary),
 *   `mailer-mcp-server-card.json` (the remote server `mailer` at
 *   mcp.mailer.test) and `mailer-mcp.json` (its `emails` tool);
 *   `postmark-homepage.html` for the competitor Postmark.
 * - Dbcloud: `dbcloud-management-openapi.json`, its `GET /v1/projects`
 *   response with every component it references copied in as `$defs`.
 *
 * Which facts exist, their ids and their links are ours: no captured Mailer
 * first fill exists yet. A test that needs a value no capture holds says so
 * and labels it synthetic.
 */

const WORKSPACE = '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c00';
export const MAILER_VERSION = '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c01';

export const MAILER = {
  company: { kind: 'company', key: 'mailer.test' },
  product: { kind: 'product', key: 'mailer' },
  api: { kind: 'api', key: 'api.mailer.test' },
  sdk: { kind: 'sdk', key: 'npm:mailer' },
  cli: { kind: 'cli', key: 'npm:mailer-cli' },
  mcp: { kind: 'mcp_server', key: 'https://mcp.mailer.test/mcp' },
  sendEmail: { kind: 'capability', key: 'send-email' },
  postmark: { kind: 'competitor', key: 'postmarkapp.test' },
} as const satisfies Record<string, EntityRef>;

/** Fact ids tests name; each is `0194a1d8-…-<n>`. */
export const MAILER_FACT = {
  companyName: id(1),
  productName: id(2),
  category: id(3),
  apiBelongs: id(4),
  apiHost: id(5),
  apiAuth: id(6),
  sdkBelongs: id(7),
  sdkPackage: id(8),
  cliBelongs: id(9),
  cliPackage: id(10),
  cliBinary: id(11),
  mcpBelongs: id(12),
  mcpTransport: id(13),
  mcpServerName: id(14),
  mcpTool: id(15),
  sendBelongs: id(16),
  sendJob: id(17),
  sendApi: id(18),
  sendMcp: id(19),
  postmarkName: id(20),
  postmarkCompetes: id(21),
} as const;

function id(n: number): string {
  return `0194a1d8-2b3c-7d4e-8f50-${n.toString(16).padStart(12, '0')}`;
}

function fact(
  factId: string,
  entity: EntityRef,
  attribute: CurrentFact['attribute'],
  value: CurrentFact['value'],
  link: EntityRef | null = null,
): CurrentFact {
  return {
    id: factId,
    entity,
    attribute,
    value,
    link,
    status: 'live',
    statusChangedBy: null,
    evidence: [],
  };
}

export function mailerFacts(): CurrentFact[] {
  const f = MAILER_FACT;
  const r = MAILER;
  return [
    fact(f.companyName, r.company, 'name', { text: 'Mailer' }),
    fact(f.productName, r.product, 'name', { text: 'Mailer' }),
    fact(f.category, r.product, 'category', {
      need: 'send transactional email',
      category: 'email API',
    }),
    fact(f.apiBelongs, r.api, 'belongs_to', {}, r.product),
    fact(f.apiHost, r.api, 'host', { host: 'api.mailer.test' }),
    fact(f.apiAuth, r.api, 'auth_scheme', { scheme: 'Bearer' }),
    fact(f.sdkBelongs, r.sdk, 'belongs_to', {}, r.product),
    fact(f.sdkPackage, r.sdk, 'registry_package', {
      registry: 'npm',
      package: 'mailer',
      role: 'library',
    }),
    fact(f.cliBelongs, r.cli, 'belongs_to', {}, r.product),
    fact(f.cliPackage, r.cli, 'registry_package', {
      registry: 'npm',
      package: 'mailer-cli',
      role: 'cli',
    }),
    fact(f.cliBinary, r.cli, 'binary', { name: 'mailer' }),
    fact(f.mcpBelongs, r.mcp, 'belongs_to', {}, r.product),
    fact(f.mcpTransport, r.mcp, 'transport', {
      kind: 'remote',
      transport: 'streamable-http',
      url: 'https://mcp.mailer.test/mcp',
    }),
    fact(f.mcpServerName, r.mcp, 'server_name', { name: 'mailer' }),
    fact(f.mcpTool, r.mcp, 'tool_name', { name: 'emails' }),
    fact(f.sendBelongs, r.sendEmail, 'belongs_to', {}, r.product),
    fact(f.sendJob, r.sendEmail, 'job', { text: 'Send transactional email' }),
    fact(f.sendApi, r.sendEmail, 'operation', { op: 'POST /emails' }, r.api),
    fact(f.sendMcp, r.sendEmail, 'operation', { op: 'emails' }, r.mcp),
    fact(f.postmarkName, r.postmark, 'name', { text: 'Postmark' }),
    fact(
      f.postmarkCompetes,
      r.postmark,
      'competes_with',
      { why: 'Another email API for transactional email' },
      r.product,
    ),
  ];
}

const MAILER_ENTITIES: SnapshotEntity[] = Object.values(MAILER).map(
  (entity, index) => ({ id: id(0x100 + index), ...entity }),
);

/** Mailer's vault version; `facts` replaces the fact rows, to vary one. */
export function mailerSnapshot(
  facts: readonly CurrentFact[] = mailerFacts(),
  extraEntities: readonly SnapshotEntity[] = [],
  versionId = MAILER_VERSION,
): BrandVaultSnapshot {
  return buildSnapshot({
    workspaceId: WORKSPACE,
    versionId,
    entities: [...MAILER_ENTITIES, ...extraEntities],
    facts,
  });
}

export { fact as vaultFact, id as vaultFactId };

/**
 * Dbcloud's management API: `POST /v1/projects` and its read-back,
 * `GET /v1/projects`, whose success response is read from the captured
 * OpenAPI document.
 */
export const DBCLOUD = {
  company: { kind: 'company', key: 'dbcloud.example' },
  product: { kind: 'product', key: 'management-api' },
  api: { kind: 'api', key: 'api.dbcloud.example' },
  createProject: { kind: 'capability', key: 'create-project' },
  listProjects: { kind: 'capability', key: 'list-projects' },
} as const satisfies Record<string, EntityRef>;

export const DBCLOUD_FACT = {
  apiAuth: id(0x206),
  createOperation: id(0x20a),
  listOperation: id(0x20d),
  listDescription: id(0x205),
  createDescription: id(0x20e),
} as const;

export function dbcloudFacts(): CurrentFact[] {
  const s = DBCLOUD;
  return [
    fact(id(0x201), s.company, 'name', { text: 'Dbcloud' }),
    fact(id(0x202), s.product, 'name', { text: 'Management API' }),
    fact(id(0x203), s.api, 'belongs_to', {}, s.product),
    fact(id(0x204), s.api, 'host', { host: 'api.dbcloud.example' }),
    fact(DBCLOUD_FACT.listDescription, s.api, 'api_operation', {
      method: 'GET',
      path: '/v1/projects',
      responses: { '200': capturedResponse('/v1/projects', 'get', '200') },
    }),
    fact(DBCLOUD_FACT.createDescription, s.api, 'api_operation', {
      method: 'POST',
      path: '/v1/projects',
      responses: {},
    }),
    fact(DBCLOUD_FACT.apiAuth, s.api, 'auth_scheme', { scheme: 'Bearer' }),
    fact(id(0x207), s.createProject, 'belongs_to', {}, s.product),
    fact(id(0x208), s.createProject, 'job', { text: 'Create a project' }),
    fact(id(0x209), s.listProjects, 'belongs_to', {}, s.product),
    fact(
      DBCLOUD_FACT.createOperation,
      s.createProject,
      'operation',
      { op: 'POST /v1/projects' },
      s.api,
    ),
    fact(id(0x20b), s.listProjects, 'job', { text: 'List projects' }),
    fact(
      DBCLOUD_FACT.listOperation,
      s.listProjects,
      'operation',
      { op: 'GET /v1/projects' },
      s.api,
    ),
  ];
}

export function dbcloudSnapshot(
  facts: readonly CurrentFact[] = dbcloudFacts(),
  extraEntities: readonly SnapshotEntity[] = [],
): BrandVaultSnapshot {
  return buildSnapshot({
    workspaceId: WORKSPACE,
    versionId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c02',
    entities: [
      ...Object.values(DBCLOUD).map((entity, index) => ({
        id: id(0x300 + index),
        ...entity,
      })),
      ...extraEntities,
    ],
    facts,
  });
}

type Json = Record<string, unknown>;

/**
 * One operation's response schema from the captured OpenAPI document, with
 * the components it references copied in as `$defs` (Brand Vault LLD D14).
 */
function capturedResponse(path: string, method: string, status: string): Json {
  const document = JSON.parse(
    readFileSync(
      new URL(
        '../fixtures/brand-vaults/dbcloud-management-openapi.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    paths: Record<string, Record<string, { responses: Record<string, Json> }>>;
    components: { schemas: Record<string, Json> };
  };
  const response = document.paths[path]?.[method]?.responses[status] as
    { content: Record<string, { schema: Json }> } | undefined;
  const schema = response?.content['application/json']?.schema;
  if (schema === undefined)
    throw new Error(
      `The captured document has no ${status} for ${method} ${path}.`,
    );

  const defs: Record<string, Json> = {};
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (typeof value !== 'object' || value === null) return value;
    const out: Json = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === '$ref' && typeof inner === 'string') {
        const name = inner.split('/').at(-1) ?? inner;
        if (!(name in defs)) {
          defs[name] = {};
          defs[name] = rewrite(document.components.schemas[name]) as Json;
        }
        out.$ref = `#/$defs/${name}`;
      } else out[key] = rewrite(inner);
    }
    return out;
  };
  const rewritten = rewrite(schema) as Json;
  return { ...rewritten, $defs: defs };
}

/**
 * Buildrunner (no OpenAPI, no MCP): the documented steps Claude Haiku 5.5
 * extracted from Buildrunner's captured quickstart and dependency-caching
 * pages in the decision F test (side-session notes
 * `decision-f-test/lab/out/haiku-buildrunner-1.json`), each action exactly
 * as it answered. The fact ids and entity links are ours.
 */
export const BUILDRUNNER = {
  company: { kind: 'company', key: 'buildrunner.test' },
  product: { kind: 'product', key: 'buildrunner' },
  switchRunners: {
    kind: 'capability',
    key: 'switch-a-github-actions-workflow-to-buildrunner-runners',
  },
} as const satisfies Record<string, EntityRef>;

export const BUILDRUNNER_FACT = {
  companyName: id(0x301),
  productName: id(0x302),
  switchBelongs: id(0x303),
  switchJob: id(0x304),
  grantPermissions: id(0x305),
  migrationWizard: id(0x306),
  runsOn: id(0x307),
  cacheCli: id(0x308),
} as const;

export function buildrunnerSnapshot(): BrandVaultSnapshot {
  const f = BUILDRUNNER_FACT;
  const b = BUILDRUNNER;
  const step = (
    factId: string,
    value: Readonly<Record<string, unknown>>,
  ): CurrentFact => fact(factId, b.switchRunners, 'documented_step', value);
  return buildSnapshot({
    workspaceId: WORKSPACE,
    versionId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c03',
    entities: Object.values(b).map((entity, index) => ({
      id: id(0x300 + index),
      ...entity,
    })),
    facts: [
      fact(f.companyName, b.company, 'name', { text: 'Buildrunner' }),
      fact(f.productName, b.product, 'name', { text: 'Buildrunner' }),
      fact(f.switchBelongs, b.switchRunners, 'belongs_to', {}, b.product),
      fact(f.switchJob, b.switchRunners, 'job', {
        text: 'Switch a GitHub Actions workflow to Buildrunner runners',
      }),
      step(f.grantPermissions, {
        order: 1,
        kind: 'ui_action',
        action:
          'Go to app.buildrunner.test and follow the steps to grant Buildrunner the necessary permissions',
        surface: 'Buildrunner web app at app.buildrunner.test',
        needs_person: true,
      }),
      step(f.migrationWizard, {
        order: 2,
        kind: 'ui_action',
        action:
          'Use our Migration Wizard to update your GitHub Actions workflow files',
        surface: 'Buildrunner web app at app.buildrunner.test',
        needs_person: true,
      }),
      step(f.runsOn, {
        order: 3,
        kind: 'config_edit',
        action: 'runs-on: buildrunner-2vcpu-ubuntu-2404',
        surface: '.github/workflows/ci.yml',
        needs_person: false,
      }),
      step(f.cacheCli, {
        order: 4,
        kind: 'cli_command',
        action: 'buildrunner cache list | delete | clear',
        surface: 'terminal with the Buildrunner CLI',
        needs_person: false,
      }),
    ],
  });
}

/**
 * context.dev (an SDK, no documented OpenAPI in this slice): its quickstart
 * gives the languages (TypeScript, Python, …), the `context.dev` npm package and
 * the TypeScript example's file, `example.mts`. The documented steps are as
 * Grok answered them from that page in the decision F test (side-session
 * notes `decision-f-test/lab/out/grok-contextdev-1.json`, the TypeScript
 * job, steps 3, 5 and 6), each action exactly as it answered. The fact ids
 * and entity links are ours.
 */
export const CONTEXT_DEV = {
  company: { kind: 'company', key: 'context.dev' },
  product: { kind: 'product', key: 'context-dev' },
  sdk: { kind: 'sdk', key: 'npm:context.dev' },
  scrape: {
    kind: 'capability',
    key: 'fetch-example-com-main-content-as-markdown',
  },
} as const satisfies Record<string, EntityRef>;

export const CONTEXT_DEV_FACT = {
  companyName: id(0x401),
  productName: id(0x402),
  typescript: id(0x403),
  python: id(0x404),
  sdkBelongs: id(0x405),
  sdkPackage: id(0x406),
  scrapeBelongs: id(0x407),
  scrapeJob: id(0x408),
  install: id(0x409),
  scrapeCall: id(0x40a),
  runExample: id(0x40b),
} as const;

export function contextDevSnapshot(): BrandVaultSnapshot {
  const f = CONTEXT_DEV_FACT;
  const c = CONTEXT_DEV;
  const step = (
    factId: string,
    value: Readonly<Record<string, unknown>>,
  ): CurrentFact => fact(factId, c.scrape, 'documented_step', value);
  return buildSnapshot({
    workspaceId: WORKSPACE,
    versionId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c04',
    entities: Object.values(c).map((entity, index) => ({
      id: id(0x400 + index),
      ...entity,
    })),
    facts: [
      fact(f.companyName, c.company, 'name', { text: 'context.dev' }),
      fact(f.productName, c.product, 'name', { text: 'context.dev' }),
      fact(f.typescript, c.product, 'language', { language: 'TypeScript' }),
      fact(f.python, c.product, 'language', { language: 'Python' }),
      fact(f.sdkBelongs, c.sdk, 'belongs_to', {}, c.product),
      fact(f.sdkPackage, c.sdk, 'registry_package', {
        registry: 'npm',
        package: 'context.dev',
        role: 'library',
      }),
      fact(f.scrapeBelongs, c.scrape, 'belongs_to', {}, c.product),
      fact(f.scrapeJob, c.scrape, 'job', {
        text: 'Fetch example.com main content as Markdown with TypeScript',
      }),
      step(f.install, {
        order: 3,
        kind: 'cli_command',
        action: 'npm install context.dev',
        surface: 'terminal',
        needs_person: false,
      }),
      step(f.scrapeCall, {
        order: 5,
        kind: 'sdk_call',
        action:
          'const page = await client.web.scrape({\n  url: "https://example.com",\n  formats: { markdown: true },\n  sharedParams: { mainContentOnly: true },\n});',
        surface: 'example.mts',
        needs_person: false,
      }),
      step(f.runExample, {
        order: 6,
        kind: 'cli_command',
        action: 'npx tsx example.mts',
        surface: 'terminal',
        needs_person: false,
      }),
    ],
  });
}

/**
 * parcelbox-sh.test (a CLI and an SDK, no OpenAPI in this slice): each value as
 * the local end-to-end test's research stored it on 2026-11-09 (vault
 * version `0191c1c8-c173-77ad-8c18-e61f091ea01f`): the CLI's `parcelbox`
 * binary and its listed `parcelbox push` command, and the documented steps
 * of its file-transfer and SDK jobs, each action exactly as stored. The fact
 * ids and entity links are ours.
 */
export const PARCELBOX = {
  company: { kind: 'company', key: 'parcelbox-sh.test' },
  product: { kind: 'product', key: 'parcelbox' },
  cli: { kind: 'cli', key: 'npm:parcelbox' },
  transfer: { kind: 'capability', key: 'upload-and-download-files' },
} as const satisfies Record<string, EntityRef>;

export const PARCELBOX_FACT = {
  companyName: id(0x501),
  productName: id(0x502),
  cliBelongs: id(0x503),
  cliBinary: id(0x504),
  cliPush: id(0x505),
  transferBelongs: id(0x506),
  transferJob: id(0x507),
  push: id(0x508),
  setKey: id(0x509),
} as const;

export function parcelboxSnapshot(): BrandVaultSnapshot {
  const f = PARCELBOX_FACT;
  const i = PARCELBOX;
  const step = (
    factId: string,
    value: Readonly<Record<string, unknown>>,
  ): CurrentFact => fact(factId, i.transfer, 'documented_step', value);
  return buildSnapshot({
    workspaceId: WORKSPACE,
    versionId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c05',
    entities: Object.values(i).map((entity, index) => ({
      id: id(0x500 + index),
      ...entity,
    })),
    facts: [
      fact(f.companyName, i.company, 'name', { text: 'ParcelBox' }),
      fact(f.productName, i.product, 'name', { text: 'ParcelBox' }),
      fact(f.cliBelongs, i.cli, 'belongs_to', {}, i.product),
      fact(f.cliBinary, i.cli, 'binary', { name: 'parcelbox' }),
      fact(f.cliPush, i.cli, 'cli_command', { command: 'parcelbox push' }),
      fact(f.transferBelongs, i.transfer, 'belongs_to', {}, i.product),
      fact(f.transferJob, i.transfer, 'job', {
        text: 'upload and download files',
      }),
      step(f.push, {
        order: 1,
        kind: 'cli_command',
        action: 'push <id-or-name> LOCAL [REMOTE] [-p] [--all]',
        surface: 'terminal',
        needs_person: false,
      }),
      // From the SDK job; filed under this job here to keep one capability.
      step(f.setKey, {
        order: 2,
        kind: 'cli_command',
        action: 'export PARCELBOX_API_KEY=ibk_...',
        surface: 'terminal',
        needs_person: false,
      }),
    ],
  });
}
