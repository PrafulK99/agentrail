import { describe, expect, it } from 'vitest';

import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import type { WorkflowDraft } from '../../../src/prompts/setup-generation/workflows.js';
import {
  MAILER,
  MAILER_FACT,
  DBCLOUD_FACT,
  mailerFacts,
  mailerSnapshot,
  dbcloudFacts,
  dbcloudSnapshot,
  vaultFact,
  vaultFactId,
} from '../../support/brand-vault-snapshots.js';

const sendAnEmail: WorkflowDraft = {
  title: 'Send an email',
  steps: [
    {
      title: 'Pick a way in',
      facts: [
        MAILER_FACT.sdkPackage,
        MAILER_FACT.cliBinary,
        MAILER_FACT.mcpServerName,
        MAILER_FACT.apiHost,
      ],
    },
    {
      title: 'Send the email',
      facts: [MAILER_FACT.sendApi, MAILER_FACT.sendMcp],
    },
  ],
  results: [
    {
      title: 'An email was accepted',
      confirmsStep: 2,
      confirmedBy: MAILER_FACT.sendApi,
      readBack: null,
      repoFile: null,
    },
  ],
  seeds: [],
  starter: 'nextjs',
  personFirst: [],
  overlayFiles: [],
};

const createProject: WorkflowDraft = {
  ...sendAnEmail,
  title: 'Create a project',
  steps: [
    { title: 'Create the project', facts: [DBCLOUD_FACT.createOperation] },
  ],
  results: [
    {
      title: 'A project was created',
      confirmsStep: 1,
      confirmedBy: DBCLOUD_FACT.createOperation,
      readBack: DBCLOUD_FACT.listOperation,
      repoFile: null,
    },
  ],
  seeds: [
    { operation: DBCLOUD_FACT.createOperation, bodyJson: '{"name":"seed"}' },
  ],
};

describe('buildWorkflowContent', () => {
  // Fails if someone stops citing the facts the start was chosen from: a
  // change to Mailer's auth scheme (or a web app's sign-in going from none to
  // OAuth) would leave the old account instructions in the known-good ask.
  it('cites the auth facts the product start was chosen from', () => {
    const built = buildWorkflowContent(mailerSnapshot(), {
      ...sendAnEmail,
      steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
      results: [],
      seeds: [],
    });
    expect(built.productStart).toBe('test_account');
    expect(built.content.steps[0]?.cites).toContain(MAILER_FACT.apiAuth);
  });

  // Fails if someone finds a documented step's surfaces through operations
  // and surface-held facts alone: research holds a documented step on its
  // capability, so a workflow of documented steps started with no test
  // account and its run met the sign-in (Greptile, #559). The step is
  // synthetic, on Mailer's captured API host and auth scheme.
  it('starts a workflow of documented steps on the test account their API takes', () => {
    const callApi = vaultFactId(0x9001);
    const built = buildWorkflowContent(
      mailerSnapshot([
        ...mailerFacts(),
        vaultFact(callApi, MAILER.sendEmail, 'documented_step', {
          order: 1,
          kind: 'api_call',
          action: 'curl -X POST https://api.mailer.test/emails',
          surface: 'terminal',
          needs_person: false,
        }),
      ]),
      {
        ...sendAnEmail,
        steps: [{ title: 'Send the email', facts: [callApi] }],
        results: [],
        seeds: [],
      },
    );
    expect(built.productStart).toBe('test_account');
    // Fails if someone cites only the auth facts: a changed host would
    // pick another surface while the workflow kept its old account
    // instructions (Greptile, #565).
    expect(built.content.steps[0]?.cites).toEqual(
      expect.arrayContaining([MAILER_FACT.apiAuth, MAILER_FACT.apiHost]),
    );
  });

  it("builds one alternative per surface from Mailer's captured operations", () => {
    const { content } = buildWorkflowContent(mailerSnapshot(), sendAnEmail);

    expect(
      content.steps.map((step) => step.alternatives.map(({ match }) => match)),
    ).toEqual([
      [
        { kind: 'package_install', registry: 'npm', package: 'mailer' },
        { kind: 'command', binary: 'mailer', args: [] },
        { kind: 'mcp_call', server: 'mailer', tool: '*' },
        { kind: 'request', method: '*', host: 'api.mailer.test', path: '/*' },
      ],
      [
        {
          kind: 'request',
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
        },
        { kind: 'mcp_call', server: 'mailer', tool: 'emails' },
      ],
    ]);
  });

  it('gives a result no state read when its draft names no read-back, though the vault has one', () => {
    const { content } = buildWorkflowContent(dbcloudSnapshot(), {
      ...createProject,
      results: [{ ...createProject.results[0]!, readBack: null }],
    });

    expect(content.results[0]?.signals).toEqual([
      {
        kind: 'request',
        key: 'r1a',
        method: 'POST',
        host: 'api.dbcloud.example',
        path: '/v1/projects',
        status: '2xx',
      },
    ]);
  });

  it("reads the state back from the captured response of Dbcloud's list operation", () => {
    const { content, productStart } = buildWorkflowContent(
      dbcloudSnapshot(),
      createProject,
    );

    expect(content.results[0]?.signals.map(({ kind }) => kind)).toEqual([
      'state_read',
      'request',
    ]);
    expect(content.results[0]?.signals[0]).toMatchObject({
      request: {
        method: 'GET',
        host: 'api.dbcloud.example',
        path: '/v1/projects',
      },
      assertions: [
        {
          op: 'exists',
          path: '[]',
          where: { field: 'created_at', createdAfterRunStart: true },
        },
      ],
    });
    // The runtime sends a seed from the API's description of the operation,
    // so the seed names that fact, not the capability's operation.
    expect(content.seed).toMatchObject([
      { operation: DBCLOUD_FACT.createDescription },
    ]);
    expect(productStart).toBe('seeded');
  });

  it('gives a product whose requests are signed no state read and no seed', () => {
    // Synthetic: the captured Dbcloud document's auth is a Bearer token.
    const signed = dbcloudFacts().map((each) =>
      each.id === DBCLOUD_FACT.apiAuth
        ? { ...each, value: { scheme: 'HMAC-SHA256 request signature' } }
        : each,
    );
    const { content, productStart } = buildWorkflowContent(
      dbcloudSnapshot(signed),
      createProject,
    );

    expect(content.results[0]?.signals.map(({ kind }) => kind)).toEqual([
      'request',
    ]);
    expect(content.seed).toEqual([]);
    expect(productStart).toBe('test_account');
  });

  it("turns a web app's page into a browser step and its own request into a request", () => {
    // Synthetic: no capture holds a web app operation yet.
    const app = { kind: 'web_app', key: 'mailer.test/emails' } as const;
    const pageFact = vaultFactId(0x400);
    const facts = [
      ...mailerFacts(),
      vaultFact(vaultFactId(0x401), app, 'belongs_to', {}, MAILER.product),
      vaultFact(vaultFactId(0x402), app, 'host', { host: 'mailer.test' }),
      vaultFact(
        pageFact,
        MAILER.sendEmail,
        'operation',
        { page: '/emails/new', action: 'Send', request: 'POST /api/emails' },
        app,
      ),
    ];
    const { content, browserSetup } = buildWorkflowContent(
      mailerSnapshot(facts, [{ id: vaultFactId(0x403), ...app }]),
      {
        ...sendAnEmail,
        steps: [{ title: 'Send the email', facts: [pageFact] }],
        results: [
          {
            ...sendAnEmail.results[0]!,
            confirmsStep: 1,
            confirmedBy: pageFact,
            readBack: null,
            repoFile: null,
          },
        ],
      },
    );

    expect(content.steps[0]?.alternatives.map(({ match }) => match)).toEqual([
      {
        kind: 'browser',
        host: 'mailer.test',
        path: '/emails/new',
        action: 'Send',
      },
      {
        kind: 'request',
        host: 'mailer.test',
        method: 'POST',
        path: '/api/emails',
      },
    ]);
    expect(browserSetup).toBe('playwright_mcp');
  });

  it('gives every binary of a CLI the words after the binary its command starts with', () => {
    // Synthetic: no capture holds a Mailer CLI operation, nor a second binary.
    const facts = [
      ...mailerFacts(),
      vaultFact(vaultFactId(0x410), MAILER.cli, 'binary', { name: 'rs' }),
      vaultFact(
        vaultFactId(0x411),
        MAILER.sendEmail,
        'operation',
        { op: 'mailer emails send' },
        MAILER.cli,
      ),
    ];
    const { content } = buildWorkflowContent(mailerSnapshot(facts), {
      ...sendAnEmail,
      steps: [{ title: 'Send the email', facts: [vaultFactId(0x411)] }],
      results: [
        {
          ...sendAnEmail.results[0]!,
          confirmsStep: 1,
          confirmedBy: vaultFactId(0x411),
          readBack: null,
          repoFile: null,
        },
      ],
    });

    expect(content.steps[0]?.alternatives.map(({ match }) => match)).toEqual([
      { kind: 'command', binary: 'mailer', args: ['emails', 'send'] },
      { kind: 'command', binary: 'rs', args: ['emails', 'send'] },
    ]);
    expect(content.results[0]?.signals.map(({ kind }) => kind)).toEqual([
      'command',
      'command',
    ]);
  });

  it("keeps a product's seeds and state reads when another product's API is signed", () => {
    // Synthetic: a second product with a signed API beside Dbcloud's.
    const other = { kind: 'product', key: 'other' } as const;
    const otherApi = { kind: 'api', key: 'api.other.example' } as const;
    const facts = [
      ...dbcloudFacts(),
      vaultFact(vaultFactId(0x420), other, 'name', { text: 'Other' }),
      vaultFact(vaultFactId(0x421), otherApi, 'belongs_to', {}, other),
      vaultFact(vaultFactId(0x422), otherApi, 'auth_scheme', {
        scheme: 'HMAC signature',
      }),
    ];
    const snapshot = dbcloudSnapshot(facts, [
      { id: vaultFactId(0x423), ...other },
      { id: vaultFactId(0x424), ...otherApi },
    ]);
    const { content } = buildWorkflowContent(snapshot, createProject);

    expect(content.results[0]?.signals.map(({ kind }) => kind)).toEqual([
      'state_read',
      'request',
    ]);
    expect(content.seed).toHaveLength(1);
  });

  it('cites the host its requests were read from, so a new host outdates the version', () => {
    const { content } = buildWorkflowContent(mailerSnapshot(), sendAnEmail);

    expect(content.steps[1]?.cites).toEqual(
      expect.arrayContaining([
        MAILER_FACT.sendApi,
        MAILER_FACT.apiHost,
        MAILER_FACT.mcpServerName,
      ]),
    );
  });

  // Fails if someone matches a server only by its `server_name` fact again:
  // a server with none is configured for the agent by its host's name
  // (`mcpServerName`), so its calls carry that name and the step would match
  // none of them.
  it("matches a server the vault names no server for by its host's name", () => {
    const facts = mailerFacts().filter(
      ({ id }) => id !== MAILER_FACT.mcpServerName,
    );
    const { content } = buildWorkflowContent(
      mailerSnapshot(facts),
      sendAnEmail,
    );

    expect(content.steps[1]?.alternatives.map(({ match }) => match)).toEqual([
      expect.objectContaining({ kind: 'request' }),
      { kind: 'mcp_call', server: 'mailer', tool: 'emails' },
    ]);
  });

  // Fails if someone stops reading a base URL as the API's host: Mailer's
  // live vault lists only a base URL, so every "call the API" step cited it
  // and matched nothing (P1).
  it('turns an API base URL into a request to its host when the vault lists no host', () => {
    // Captured shape: the live Mailer re-run's API surface has a base URL and no host fact.
    const facts = mailerFacts().map((each) =>
      each.id === MAILER_FACT.apiHost
        ? {
            ...each,
            attribute: 'base_url' as const,
            value: { url: 'https://api.mailer.test', environment: 'live' },
          }
        : each,
    );
    const { content } = buildWorkflowContent(mailerSnapshot(facts), {
      ...sendAnEmail,
      steps: [{ title: 'Call the API', facts: [MAILER_FACT.apiHost] }],
      results: [{ ...sendAnEmail.results[0]!, confirmsStep: 1 }],
    });

    expect(content.steps[0]?.alternatives.map(({ match }) => match)).toEqual([
      { kind: 'request', method: '*', host: 'api.mailer.test', path: '/*' },
    ]);
  });
});
