import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';

import type {
  SnapshotProduct,
  SnapshotSurface,
  WorkflowContent,
} from '@agentrail/contracts';
import { markSecrets } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import {
  agentFingerprintInput,
  setupFingerprint,
  type SetupParts,
} from '../../src/modules/simulations/fingerprints.js';
import { mcpServerName } from '../../src/modules/simulations/mcp-server-name.js';
import { placeholderFor } from '../../src/modules/simulations/placeholder.js';
import {
  authHeader,
  baseUrlOf,
  keySecretForms,
  keySwapHosts,
  ProductRequestError,
  productHosts,
  seedRequests,
  stateReadRequests,
  UnsupportedAuthSchemeError,
} from '../../src/modules/simulations/product-requests.js';
import {
  keySurfaceOf,
  loginSurfaceOf,
  mcpConfigOf,
  mcpServersOf,
  productOf,
} from '../../src/modules/simulations/assignment-building.js';
import {
  partApplies,
  type PartFacts,
} from '../../src/modules/simulations/record-parts.js';

/**
 * The pure rules a claimed run's assignment and its ending are built from.
 * No vault snapshot has been captured yet, so the surfaces are runtime LLD
 * 16's labelled Ledgerline example, and the keys are shapes from public
 * documentation (Stripe's `sk_test_`, Mailer's `re_`, Slack's `xoxb-`),
 * labelled as shapes.
 */

const fact = <Value>(id: string, value: Value) => ({
  id,
  status: 'accepted' as const,
  value,
});

/** Ledgerline Payouts' API surface: both base URLs, bearer keys. */
const payoutsApi: SnapshotSurface = {
  kind: 'api',
  key: 'https://api.ledgerline.test',
  facts: {
    base_url: [
      fact('01a1a517-0000-7000-8000-000000000001', {
        url: 'https://api.ledgerline.test',
        environment: 'live',
      }),
      fact('01a1a517-0000-7000-8000-000000000002', {
        url: 'https://sandbox.ledgerline.test',
        environment: 'sandbox',
      }),
    ],
    host: [
      fact('01a1a517-0000-7000-8000-000000000003', {
        host: 'api.ledgerline.test',
      }),
    ],
    auth_scheme: [
      fact('01a1a517-0000-7000-8000-000000000004', { scheme: 'bearer' }),
    ],
    api_operation: [
      fact('01a1a517-0000-7000-8000-000000000005', {
        method: 'post',
        path: '/v1/recipients',
        responses: {},
      }),
    ],
  },
};

describe('the auth header a seed or state read carries', () => {
  it.each([
    ['bearer', 'Bearer sk_test_Qm4v'],
    [' Bearer ', 'Bearer sk_test_Qm4v'],
    ['basic', `Basic ${Buffer.from('sk_test_Qm4v:').toString('base64')}`],
  ])('%s', (scheme, expected) => {
    expect(authHeader(scheme, 'sk_test_Qm4v')).toEqual([
      'authorization',
      expected,
    ]);
  });

  it('refuses a scheme with no rule, by name', () => {
    expect(() => authHeader('hmac-sha256', 'sk_test_Qm4v')).toThrow(
      UnsupportedAuthSchemeError,
    );
  });
});

describe('the forms of the key the record marks', () => {
  // Fails if someone leaves the `basic` credential out of the run's secret
  // values: a product that echoes its request (as httpbin does) stores
  // base64(<key>:) whole, which holds no plain copy of the key, and the real
  // key is then decodable from the record.
  it('marks the basic credential a product echoes back', async () => {
    const sent = authHeader('basic', 'sk_test_51HxRealKey')[1];
    const echoed = JSON.stringify({ headers: { Authorization: sent } });
    const stored = await text(
      Readable.from([echoed]).pipe(
        markSecrets(keySecretForms('basic', 'sk_test_51HxRealKey')),
      ),
    );
    expect(stored).not.toContain('sk_test_51HxRealKey');
    expect(stored).not.toContain(sent.split(' ')[1]);
  });
});

describe('the base URL a seed goes to', () => {
  it('takes the sandbox URL when the surface has both', () => {
    expect(baseUrlOf(payoutsApi)).toBe('https://sandbox.ledgerline.test');
  });

  it('takes the live URL when the surface has only that', () => {
    expect(
      baseUrlOf({
        ...payoutsApi,
        facts: {
          ...payoutsApi.facts,
          base_url: payoutsApi.facts.base_url?.filter(
            ({ value }) => value.environment === 'live',
          ),
        },
      }),
    ).toBe('https://api.ledgerline.test');
  });
});

describe('the hosts the proxy swaps the key on', () => {
  it("takes the API host, its base URLs' hosts and a remote MCP server that takes the key", () => {
    const mcp: SnapshotSurface = {
      kind: 'mcp_server',
      key: 'https://mcp.ledgerline.test',
      facts: {
        transport: [
          fact('01a1a517-0000-7000-8000-000000000006', {
            kind: 'remote',
            transport: 'streamable-http',
            url: 'https://mcp.ledgerline.test/mcp',
          }),
        ],
        sign_in: [
          fact('01a1a517-0000-7000-8000-000000000007', {
            method: 'header',
            name: 'Authorization',
          }),
        ],
      },
    };
    expect(keySwapHosts(payoutsApi, [payoutsApi, mcp]).sort()).toEqual([
      'api.ledgerline.test',
      'mcp.ledgerline.test',
      'sandbox.ledgerline.test',
    ]);
  });

  // Fails if someone passes a vault host fact to the proxy as written, or
  // reads it with a parser other than `hostOf`: the proxy compares the TLS
  // server name with these exactly, and Python's urlsplit (as tldts does
  // without a scheme) reads `api.ledgerline.test\@attacker.test` as
  // attacker.test, so the test key could be swapped in there.
  it('reads each host once, and drops one that names no host', () => {
    const tricked: SnapshotSurface = {
      ...payoutsApi,
      facts: {
        ...payoutsApi.facts,
        host: [
          fact('01a1a517-0000-7000-8000-00000000000a', {
            host: 'API.ledgerline.test.',
          }),
          fact('01a1a517-0000-7000-8000-00000000000b', {
            host: 'api.ledgerline.test\\@attacker.test',
          }),
        ],
      },
    };
    expect(keySwapHosts(tricked, [tricked]).sort()).toEqual([
      'api.ledgerline.test',
      'sandbox.ledgerline.test',
    ]);
  });

  // Fails if someone lets the URL parser's TypeError out: the claim would
  // then fail every run it took, not only this one.
  it('refuses, for this run only, a remote MCP address that names no host', () => {
    const mcp: SnapshotSurface = {
      kind: 'mcp_server',
      key: 'ledgerline-mcp',
      facts: {
        transport: [
          fact('01a1a517-0000-7000-8000-000000000008', {
            kind: 'remote',
            transport: 'streamable-http',
            url: '/mcp',
          }),
        ],
        sign_in: [
          fact('01a1a517-0000-7000-8000-000000000009', {
            method: 'header',
            name: 'Authorization',
          }),
        ],
      },
    };
    expect(() => keySwapHosts(payoutsApi, [mcp])).toThrow(ProductRequestError);
  });
});

describe('the hosts the network record keeps headers and bodies on', () => {
  const cite = '01a1a517-0000-7000-8000-000000000020';
  const docs: SnapshotSurface = {
    kind: 'docs',
    key: 'https://docs.ledgerline.test',
    facts: {
      base_url: [
        fact('01a1a517-0000-7000-8000-000000000021', {
          url: 'https://docs.ledgerline.test',
          environment: 'live',
        }),
      ],
    },
  };
  const content: WorkflowContent = {
    // Version 1 content as the reader returns it.
    schemaVersion: 2,
    job: null,
    writtenFrom: null,
    steps: [
      {
        key: 'read-the-docs',
        title: 'Read the payouts guide',
        cites: [cite],
        alternatives: [
          {
            key: 'read-the-docs-in-the-browser',
            surface: 'docs',
            match: {
              kind: 'browser',
              host: 'docs.ledgerline.test',
              path: '/payouts',
              action: 'Payouts',
            },
          },
        ],
      },
      {
        key: 'send-a-payout',
        title: 'Send a payout',
        cites: [cite],
        alternatives: [
          {
            key: 'send-a-payout-by-api',
            surface: 'api',
            match: {
              kind: 'request',
              method: 'POST',
              host: 'payouts.ledgerline.test:8443',
              path: '/v1/payouts',
            },
          },
        ],
      },
    ],
    results: [
      {
        key: 'payout-sent',
        title: 'A payout was sent',
        confirms: 'send-a-payout',
        signals: [
          {
            kind: 'state_read',
            key: 'payout-listed',
            request: {
              method: 'GET',
              host: 'reports.ledgerline.test',
              path: '/v1/payouts',
            },
            assertions: [{ op: 'exists', path: '$.data[0]' }],
          },
          {
            kind: 'request',
            key: 'payout-accepted',
            method: 'POST',
            host: 'Payouts.Ledgerline.test',
            path: '/v1/payouts',
            status: '2xx',
          },
        ],
      },
    ],
    claimKeys: [],
    seed: [],
  };

  // Fails if someone leaves out a host judging reads a body from (a request
  // step or signal, a state read), keeps the docs site the browser reads, or
  // keeps a port, which the record's hosts never carry.
  it("takes the workflow's request and state-read hosts and the API's, never the docs'", () => {
    expect(productHosts(content, [payoutsApi, docs]).sort()).toEqual([
      'api.ledgerline.test',
      'payouts.ledgerline.test',
      'reports.ledgerline.test',
      'sandbox.ledgerline.test',
    ]);
  });

  // Fails if someone lets an empty host through: the claim's answer refuses
  // one, so a single such fact in a vault would fail every run claimed with
  // its run. Synthetic facts: a host left empty, a host that is only a port,
  // and an address with no host, as an Admin can save them.
  it('leaves out a vault host that names no host', () => {
    const app: SnapshotSurface = {
      kind: 'web_app',
      key: 'https://app.ledgerline.test',
      facts: {
        host: [
          fact('01a1a517-0000-7000-8000-000000000030', { host: '' }),
          fact('01a1a517-0000-7000-8000-000000000031', { host: ':443' }),
          fact('01a1a517-0000-7000-8000-000000000032', {
            host: 'app.ledgerline.test',
          }),
        ],
        base_url: [
          fact('01a1a517-0000-7000-8000-000000000033', {
            url: 'mailto:payouts@ledgerline.test',
            environment: 'live',
          }),
        ],
      },
    };
    expect(productHosts(undefined, [app])).toEqual(['app.ledgerline.test']);
  });
});

describe('rendering the requests', () => {
  it('renders a seed from its operation, the base URL and the scheme, with the placeholder', () => {
    expect(
      seedRequests({
        seed: [
          {
            key: 'k1',
            operation: '01a1a517-0000-7000-8000-000000000005',
            body: { name: 'Test Contractor' },
          },
        ],
        surfaces: [payoutsApi],
        placeholder: 'sk_test_Qm4v',
      }),
    ).toEqual([
      {
        method: 'POST',
        url: 'https://sandbox.ledgerline.test/v1/recipients',
        headers: {
          authorization: 'Bearer sk_test_Qm4v',
          'content-type': 'application/json',
        },
        body: '{"name":"Test Contractor"}',
      },
    ]);
  });

  // Fails if someone sends a state read to the host its signal names when the
  // surface has a sandbox base URL: the read would check live data, not what
  // the run's test key created; or finds the surface only through `host`
  // facts, when generation takes a base-URL-only API's host from its base URL
  // (Greptile on #443). Mailer's shape (api.mailer.test, `re_` keys); the
  // sandbox base URL is synthetic, as Mailer publishes none.
  it.each([
    { surface: 'a host fact', withHost: true },
    { surface: 'only base URLs', withHost: false },
  ])(
    'renders a state read on the sandbox, with its signal path and query and the surface auth, for a surface with $surface',
    ({ withHost }) => {
      const mailerApi: SnapshotSurface = {
        kind: 'api',
        key: 'https://api.mailer.test',
        facts: {
          base_url: [
            fact('01a1a517-0000-7000-8000-000000000010', {
              url: 'https://api.mailer.test',
              environment: 'live',
            }),
            fact('01a1a517-0000-7000-8000-000000000011', {
              url: 'https://sandbox.mailer.example',
              environment: 'sandbox',
            }),
          ],
          ...(withHost
            ? {
                host: [
                  fact('01a1a517-0000-7000-8000-000000000012', {
                    host: 'api.mailer.test',
                  }),
                ],
              }
            : {}),
          auth_scheme: [
            fact('01a1a517-0000-7000-8000-000000000013', { scheme: 'bearer' }),
          ],
        },
      };
      expect(
        stateReadRequests({
          content: {
            results: [
              {
                key: 'r1',
                title: 'The email was sent',
                confirms: 's1',
                signals: [
                  {
                    kind: 'state_read',
                    key: 'r1a',
                    request: {
                      method: 'get',
                      host: 'api.mailer.test',
                      path: '/emails',
                      query: { limit: '10' },
                    },
                    assertions: [{ op: 'exists', path: '$.data[0]' }],
                  },
                ],
              },
            ],
          },
          surfaces: [mailerApi],
          placeholder: 're_Qm4vTestKey',
        }),
      ).toEqual([
        {
          key: 'r1a',
          method: 'GET',
          url: 'https://sandbox.mailer.example/emails?limit=10',
          headers: { authorization: 'Bearer re_Qm4vTestKey' },
        },
      ]);
    },
  );
});

describe('the placeholder', () => {
  // Each draw is the alphabet's last character, so the tail is predictable
  // and can't equal a real key's by chance.
  const last = (max: number) => max - 1;

  it.each([
    ['sk_test_51HxLedgerlineKey00', 'sk_test_'],
    ['re_123abcDEF456', 're_'],
    ['xoxb-1234-5678-abcdef', 'xoxb-1234-5678-'],
    ['nosepara7or', ''],
  ])('keeps the prefix and length of %s', (key, prefix) => {
    const placeholder = placeholderFor(key, last);
    expect(placeholder.startsWith(prefix)).toBe(true);
    expect(placeholder).toHaveLength(key.length);
    expect(placeholder.slice(prefix.length)).not.toBe(key.slice(prefix.length));
  });

  it('never hands back a short key that ends in its separator', () => {
    expect(placeholderFor('re_', last)).not.toBe('re_');
  });
});

describe('which parts of the record a run can have', () => {
  const facts: PartFacts = {
    browserSetup: null,
    productStart: 'none',
    keyPlacement: null,
    startedSignedIn: false,
    content: { seed: [], results: [] },
    simulatedUserFiles: 0,
  };

  it.each([
    ['browser, with no browser setup', 'browser', facts, false],
    [
      'browser, with one',
      'browser',
      { ...facts, browserSetup: 'playwright_mcp' },
      true,
    ],
    ['the state read, with no state-read signal', 'state_read', facts, false],
    ['setup, with no key, seed or sign-in', 'setup', facts, false],
    [
      'setup, with a key',
      'setup',
      { ...facts, keyPlacement: 'proxy_swap' },
      true,
    ],
    // Fails if someone drops the restore from the setup part: a run that
    // started from a saved state would store its setup line as missing.
    [
      'setup, when the attempt started signed in',
      'setup',
      { ...facts, productStart: 'test_account', startedSignedIn: true },
      true,
    ],
    ['the simulated user, with no file', 'simulated_user', facts, false],
    ['the stream, always', 'stream', facts, true],
  ] as const)('%s', (_name, part, given, applies) => {
    expect(partApplies(part, given)).toBe(applies);
  });
});

describe('the fingerprints', () => {
  const setup: SetupParts = {
    start: 'test_account',
    keyPlacement: 'proxy_swap',
    mcpSetting: 'found',
    browserSetup: null,
    repository: null,
    commit: null,
    agentImageDigest: `sha256:${'1'.repeat(64)}`,
    cpus: 2,
    memoryBytes: '8263819264',
    environmentImageDigest: null,
    startedSignedIn: false,
  };

  // Fails if someone leaves "started signed in" out of a test-account run's
  // setup (Mailer's API workflow in a workspace with a web login and in one
  // without would share a fingerprint), or hashes it for every run (every
  // other run's fingerprint would move once, for nothing that changed).
  it('tells a test-account run that started signed in from one that did not, and no other run', () => {
    expect(setupFingerprint({ ...setup, startedSignedIn: true })).not.toBe(
      setupFingerprint(setup),
    );
    const scenario = { ...setup, start: null };
    expect(setupFingerprint({ ...scenario, startedSignedIn: true })).toBe(
      setupFingerprint(scenario),
    );
  });

  it('hashes the same setup the same whatever order its parts were given in', () => {
    const reordered = Object.fromEntries(
      Object.entries(setup).reverse(),
    ) as unknown as SetupParts;
    expect(setupFingerprint(reordered)).toBe(setupFingerprint(setup));
  });

  it('hashes an unreported served model as not reported, never as the one requested', () => {
    // Cursor reports no usage, so nothing says which model served it.
    const input = agentFingerprintInput(
      {
        agent: 'cursor',
        imageDigest: `sha256:${'2'.repeat(64)}`,
        modelRequested: 'composer-2.5',
        harnessVersion: null,
      },
      [],
    );
    expect(input.mainModelServed).toBeNull();
  });
});

describe("a product's local MCP server as the agent starts it", () => {
  // Fails if someone hands the vault's command line to the agent as one
  // program name: no agent can start `npx -y @ledgerline/mcp` as a program.
  it('starts the program with its arguments apart, and the key in its variable', () => {
    const server: SnapshotSurface = {
      kind: 'mcp_server',
      key: 'io.ledgerline/payouts',
      facts: {
        transport: [
          fact('01a1a517-0000-7000-8000-000000000101', {
            kind: 'local',
            command: 'npx -y @ledgerline/mcp',
          }),
        ],
        sign_in: [
          fact('01a1a517-0000-7000-8000-000000000102', {
            method: 'variable',
            name: 'LEDGERLINE_API_KEY',
          }),
        ],
      },
    };
    const product: SnapshotProduct = {
      key: 'ledgerline-payouts',
      facts: {},
      surfaces: [server],
      capabilities: [],
      plans: [],
      access_paths: [],
      markers: [],
      claims: [],
      situations: [],
    };

    expect(mcpConfigOf(product, 'sk_test_Qm4vPLACEHOLDER')).toEqual({
      mcpServers: {
        io_ledgerline_payouts: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@ledgerline/mcp'],
          env: { LEDGERLINE_API_KEY: 'sk_test_Qm4vPLACEHOLDER' },
        },
      },
    });
  });
});

describe("an MCP server's name in the agent's configuration", () => {
  const surface = (key: string, serverName?: string): SnapshotSurface => ({
    kind: 'mcp_server',
    key,
    facts:
      serverName === undefined
        ? {}
        : {
            server_name: [
              fact('01a1a517-0000-7000-8000-000000000201', {
                name: serverName,
              }),
            ],
          },
  });
  // Fails if someone names a server by its vault name again: Claude Code
  // rewrites the URL's characters in each tool's name and splits at "__",
  // so AcmeBot's calls read as server "https" (checkpoint 5, 2026-11-21).
  it.each([
    [
      'by its host, with no server name',
      surface('https://mcp.acmebot.test/mcp'),
      'acmebot',
    ],
    [
      'by its server name, made safe',
      surface('https://mcp.mailer.test/mcp', 'Mailer MCP'),
      'mailer_mcp',
    ],
    [
      'with no "__", whatever its name holds',
      surface('https://x.example/mcp', 'ledger__line'),
      'ledger_line',
    ],
    [
      'a local one by its command line',
      surface('io.ledgerline/payouts'),
      'io_ledgerline_payouts',
    ],
    [
      'by a server name holding a colon, as a name, not an address',
      surface('https://mcp.acme.example/mcp', 'Acme: Payments'),
      'acme_payments',
    ],
    [
      'apart from our own servers, with Agentrail’s own at mcp.agentrail.co',
      surface('https://mcp.agentrail.co/mcp'),
      'agentrail_mcp',
    ],
    [
      'apart from the browser’s, by a server name',
      surface('https://mcp.example.test/mcp', 'Playwright'),
      'playwright_mcp',
    ],
    [
      'by an IP address whole',
      surface('https://10.0.0.2:8080/mcp'),
      '10_0_0_2',
    ],
  ])('names it %s', (_case, server, name) => {
    expect(mcpServerName(server)).toBe(name);
  });
});

describe('one MCP server reached two ways', () => {
  const remote = (key: string, transport: string): SnapshotSurface => ({
    kind: 'mcp_server',
    key,
    facts: {
      transport: [
        fact('01a1a517-0000-7000-8000-000000000301', {
          kind: 'remote',
          transport,
          url: key,
        }),
      ],
    },
  });
  const productWith = (surfaces: SnapshotSurface[]): SnapshotProduct => ({
    key: 'agentrail',
    facts: {},
    surfaces,
    capabilities: [],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  });
  // Fails if someone refuses a server whose card lists it over SSE and
  // streamable HTTP as two servers of one name, or keeps the SSE one: the
  // agent gets the streamable HTTP endpoint (parent's decision, 2026-11-21).
  it.each([
    ['SSE first', ['sse', 'streamable-http']],
    ['streamable HTTP first', ['streamable-http', 'sse']],
  ])('takes the streamable HTTP endpoint, %s', (_order, transports) => {
    const [one = '', other = ''] = transports;
    const urlOf = (transport: string) =>
      transport === 'sse'
        ? 'https://mcp.agentrail.co/sse'
        : 'https://mcp.agentrail.co/mcp';
    expect(
      mcpServersOf(
        productWith([remote(urlOf(one), one), remote(urlOf(other), other)]),
        undefined,
      ),
    ).toEqual({
      kind: 'built',
      config: {
        mcpServers: {
          agentrail_mcp: { type: 'http', url: 'https://mcp.agentrail.co/mcp' },
        },
      },
    });
  });
  // Fails if someone folds any two servers of one name into one: two
  // servers on different hosts are two, and the configuration holds one.
  it('still refuses two servers of one name on two hosts', () => {
    expect(
      mcpServersOf(
        productWith([
          remote('https://mcp.agentrail.co/mcp', 'streamable-http'),
          remote('https://agentrail.example/sse', 'sse'),
        ]),
        undefined,
      ),
    ).toMatchObject({ kind: 'same_name' });
  });
});

describe('a product with two APIs', () => {
  // Fails if someone collects the key variables of every API again: the
  // company API's variable would be filled with the product API's key.
  it('names only the selected API’s key variables', () => {
    const apiWith = (
      id: string,
      key: string,
      variable: string,
    ): SnapshotSurface => ({
      kind: 'api',
      key,
      facts: {
        // As research writes it: on the API itself, with no link (a fact
        // never links its own entity). Fails if someone reads the API only
        // from the link again: no product would have a key surface.
        key_variable: [fact(id, { name: variable })],
      },
    });
    const product = {
      key: 'templates',
      surfaces: [
        apiWith(
          '01a1a517-0000-7000-8000-000000000021',
          'api.product.example',
          'PRODUCT_API_KEY',
        ),
        apiWith(
          '01a1a517-0000-7000-8000-000000000022',
          'api.company.example',
          'COMPANY_API_KEY',
        ),
      ],
    } as never;
    expect(keySurfaceOf(product)?.variables).toEqual(['PRODUCT_API_KEY']);
  });
});

describe('a product whose API belongs to its company', () => {
  // Fails if someone makes `productOf` return only the product's own
  // surfaces: Mailer's one API belongs to the company, so its products would
  // have no key surface and every run that needs a key would not start.
  it('gets the key surface from the company', () => {
    const api: SnapshotSurface = {
      kind: 'api',
      key: 'api.mailer.test',
      facts: {
        key_variable: [
          fact('01a1a517-0000-7000-8000-000000000010', {
            name: 'MAILER_API_KEY',
          }),
        ],
      },
    };
    const snapshot = {
      company: { key: 'mailer.test', surfaces: [api] },
      products: [{ key: 'templates', surfaces: [] }],
    } as never;
    const product = productOf(snapshot, 'templates');
    expect(product && keySurfaceOf(product)?.api.key).toBe('api.mailer.test');
  });
});

describe('the web app a run signs in to', () => {
  const surface = (key: string, host: string): SnapshotSurface =>
    ({
      kind: 'web_app',
      key,
      facts: { host: [{ value: { host } }] },
    }) as unknown as SnapshotSurface;
  // Dbcloud: its site and its dashboard, each a web app.
  const site = surface('dbcloud.example', 'dbcloud.example');
  const dashboard = surface(
    'dbcloud.example/dashboard',
    'app.dbcloud-com.test',
  );
  const login = (createdAt: string) => ({
    kind: 'login' as const,
    createdAt: new Date(createdAt),
  });
  const steps = (host: string) =>
    ({
      steps: [
        {
          alternatives: [
            { match: { kind: 'browser', host, path: '/', action: 'open' } },
          ],
        },
      ],
    }) as unknown as Pick<WorkflowContent, 'steps'>;

  // Fails if someone goes back to "the product's first web app", or takes
  // the first login listed over the newest: Dbcloud's runs would sign in
  // where getting in did not.
  it('takes the one the workflow names, else the newest login, and none without one', () => {
    // The dashboard listed first, its login the older.
    const both = [
      { surface: dashboard, credential: login('2026-11-19T10:00:00Z') },
      { surface: site, credential: login('2026-11-20T10:00:00Z') },
    ];
    expect(loginSurfaceOf(both, steps('app.dbcloud-com.test'))?.surface).toBe(
      dashboard,
    );
    expect(loginSurfaceOf(both, undefined)?.surface).toBe(site);
    expect(
      loginSurfaceOf(
        [
          {
            surface: site,
            credential: { kind: 'api_key', createdAt: new Date() },
          },
        ],
        undefined,
      ),
    ).toBeUndefined();
  });
});
