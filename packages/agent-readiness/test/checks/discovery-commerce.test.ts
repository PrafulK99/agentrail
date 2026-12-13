import { expect, it } from 'vitest';
import { evaluateFamily } from '../support/families.js';
import { readFixture } from '../support/read-fixture.js';
it('reports named content usages and conflicts without rewarding training permission', () => {
  const b = readFixture('discovery-commerce/valid-content-signals');
  expect(evaluateFamily('content-signals', b)[0]!.assertions).toContainEqual(
    expect.objectContaining({
      id: 'ai-train',
      reasonCode: 'content_signals.ai-train.no',
    }),
  );
  b.observations[0]!.response.headers = [
    { name: 'content-signal', value: 'search=yes, search=no' },
  ];
  expect(evaluateFamily('content-signals', b)[0]!.outcome).toBe('fail');
});
it.each([
  'valid',
  'invalid',
  'unknown-dialect',
  'reference',
  'nested',
  'regex',
  'inert-info',
])('bounds x402 extension instance validation: %s', (scenario) => {
  const b = readFixture('discovery-commerce/valid-x402'),
    o = b.observations[0]!;
  const value = JSON.parse(
    Buffer.from(o.response.headers[0]!.value, 'base64').toString(),
  ) as Record<string, unknown>;
  const schema: Record<string, unknown> = {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
    additionalProperties: false,
  };
  const info = {
    name:
      scenario === 'invalid'
        ? 1
        : scenario === 'inert-info'
          ? '$ref https://evil.example/'
          : 'Public',
  };
  if (scenario === 'unknown-dialect')
    schema.$schema = 'https://example.com/future';
  if (scenario === 'reference') schema.$ref = 'https://example.com/schema';
  if (scenario === 'nested')
    schema.properties = { name: { type: 'object', properties: {} } };
  if (scenario === 'regex')
    schema.properties = { name: { type: 'string', pattern: '(a+)+$' } };
  value.extensions = { example: { info, schema } };
  o.response.headers = [
    {
      name: 'payment-required',
      value: Buffer.from(JSON.stringify(value)).toString('base64'),
    },
  ];
  expect(evaluateFamily('x402', b)[0]!.outcome).toBe(
    scenario === 'invalid'
      ? 'fail'
      : ['valid', 'inert-info'].includes(scenario)
        ? 'pass'
        : 'unverified',
  );
});
it('does not treat malformed, unfamiliar or private key metadata as public identity proof', () => {
  const b = readFixture('discovery-commerce/valid-web-bot-auth'),
    o = b.observations[0]!;
  const value = JSON.parse(o.response.text!) as {
    keys: Record<string, unknown>[];
  };
  value.keys[0]!.alg = 'future-algorithm';
  o.response.text = JSON.stringify(value);
  expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('unverified');
  value.keys[0]!.d = 'private';
  o.response.text = JSON.stringify(value);
  expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('fail');
});
it('accepts plain JSON-compatible YAML OpenAPI in the installed catalog and rejects unsafe YAML semantics', () => {
  const b = readFixture('api-auth/openapi-3.1.2');
  const o = b.observations[0]!;
  o.response.headers = [{ name: 'content-type', value: 'application/yaml' }];
  o.response.text =
    'openapi: 3.1.2\ninfo:\n  title: Public\n  version: "1"\npaths: {}\n';
  expect(evaluateFamily('openapi', b)[0]!.outcome).toBe('pass');
  for (const text of [
    'openapi: 3.1.2\nopenapi: 3.0.4',
    'openapi: !private 3.1.2',
    'openapi: &v 3.1.2\ninfo: *v',
    'openapi: 3.1.2\nx-example: .inf',
    'openapi: 3.1.2\nx-example: .nan',
  ]) {
    o.response.text = text;
    expect(evaluateFamily('openapi', b)[0]!.outcome).toBe('fail');
  }
});
it.each([401, 403, 429, 500, 503])(
  'keeps observed advertised HTTP %s failures unverified',
  (status) => {
    const b = readFixture('discovery-commerce/valid-acp');
    b.observations[0]!.response.status = status;
    expect(evaluateFamily('acp', b)[0]!.outcome).toBe('unverified');
  },
);
it('distinguishes DNS-AID standard wire structure from unavailable draft keys and NXDOMAIN from resolver failure', () => {
  const b = readFixture('discovery-commerce/valid-dns-aid');
  const dns = evaluateFamily('dns-aid', b)[0]!;
  expect(dns.outcome).toBe('unverified');
  expect(dns.assertions).toContainEqual(
    expect.objectContaining({ id: 'wire-structure', outcome: 'pass' }),
  );
  expect(dns.assertions).toContainEqual(
    expect.objectContaining({ id: 'draft-semantics', outcome: 'unverified' }),
  );
  const o = b.observations[0]!;
  if (o.kind !== 'dns') throw Error('DNS fixture');
  o.payload.responses[0]!.rcode = 2;
  expect(evaluateFamily('dns-aid', b)[0]!.reasonCode).toBe(
    'dns.resolver_unavailable',
  );
  o.payload.responses[0]!.rcode = 3;
  expect(evaluateFamily('dns-aid', b)[0]!.outcome).toBe('not_applicable');
  o.payload.responses[0]!.rcode = 0;
  o.payload.responses[0]!.records[0]!.rdataOffset++;
  expect(evaluateFamily('dns-aid', b)[0]!.reasonCode).toBe(
    'dns.invalid_packet_provenance',
  );
});
it('validates declared MPP OpenAPI offers while leaving plain402 and unfamiliar core profiles unverified', () => {
  const b = readFixture('api-auth/openapi-3.1.2');
  const o = b.observations[0]!;
  o.response.text = JSON.stringify({
    openapi: '3.1.2',
    info: { title: 'Public', version: '1' },
    paths: {
      '/payable': {
        get: {
          'x-payment-info': {
            offers: [{ intent: 'charge', method: 'tempo', amount: '1' }],
          },
          responses: { '402': { description: 'Payment required' } },
        },
      },
    },
  });
  expect(evaluateFamily('mpp', b)[0]!.outcome).toBe('pass');
  o.response.text = o.response.text.replace('"amount":"1"', '"amount":"01"');
  expect(evaluateFamily('mpp', b)[0]!.outcome).toBe('fail');
});
it('requires captured UCP schema references and rejects future profile versions', () => {
  const b = readFixture('discovery-commerce/valid-ucp'),
    o = b.observations[0]!;
  o.response.text = JSON.stringify({
    ucp: {
      version: '2026-08-25',
      services: {},
      payment_handlers: {},
      capabilities: {
        'com.example.catalog': [
          { version: '2026-08-25', schema: 'https://example.com/schema' },
        ],
      },
    },
  });
  expect(evaluateFamily('ucp', b)[0]!.reasonCode).toBe(
    'ucp.reference_unobserved',
  );
  o.response.text = '{"ucp":{"version":"2099-01-01"}}';
  expect(evaluateFamily('ucp', b)[0]!.outcome).toBe('unverified');
});
it('recognizes ACP from an explicitly advertised service description without a guessed manifest path', () => {
  const b = readFixture('discovery-commerce/valid-acp'),
    o = b.observations[0]!;
  o.payload = {
    metadata: {
      operation: 'api.description',
      sourceObservationId: 'entry',
      contextUrl: 'https://example.com/',
      expectedIdentifier: null,
      advertised: true,
    },
  };
  expect(evaluateFamily('acp', b)[0]!.outcome).toBe('pass');
});
it('keeps prototype-shaped unknown Payment parameters explicit', () => {
  const b = readFixture('discovery-commerce/valid-mpp'),
    o = b.observations[0]!;
  o.response.headers = [
    {
      name: 'www-authenticate',
      value: o.response.headers[0]!.value + ', __proto__="unknown"',
    },
  ];
  expect(evaluateFamily('mpp', b)[0]!.outcome).toBe('unverified');
});
it('does not call different robot-agent usage declarations inconsistent without a supported scope policy', () => {
  const b = readFixture('discovery-commerce/valid-ai-bot-rules'),
    o = b.observations[0]!;
  o.response.text =
    'User-agent: GPTBot\nContent-Signal: ai-train=no\nUser-agent: ExampleBot\nContent-Signal: ai-train=yes';
  expect(evaluateFamily('content-signals', b)[0]!.outcome).toBe('unverified');
});

it.each([' ', '\t', ' \t'])(
  'accepts Payment auth-param BWS %j through the evaluator with mixed schemes',
  (bws) => {
    const b = readFixture('discovery-commerce/valid-mpp');
    b.observations[0]!.response.headers = [
      {
        name: 'www-authenticate',
        value: `Basic realm="ordinary", Payment id${bws}=${bws}"fixture", realm${bws}=${bws}"public", method${bws}=${bws}"tempo", intent${bws}=${bws}"charge", request${bws}=${bws}"e30", Bearer realm="api"`,
      },
    ];
    expect(evaluateFamily('mpp', b)[0]!.outcome).toBe('pass');
  },
);
it.each([
  [undefined, 'pass'],
  ['Payment-Authorization', 'pass'],
  ['Authorization', 'fail'],
  ['Other', 'fail'],
])(
  'validates the explicit MPP credential-header selector %s',
  (header, outcome) => {
    const b = readFixture('discovery-commerce/valid-mpp');
    if (header !== undefined)
      b.observations[0]!.response.headers[0]!.value += `, header="${header}"`;
    expect(evaluateFamily('mpp', b)[0]!.outcome).toBe(outcome);
  },
);
it.each([
  ['currency type', { currency: 42 }],
  ['description type', { description: { bad: true } }],
  ['extra field', { extra: true }],
])('rejects MPP discovery offer %s in both forms', (_name, fields) => {
  for (const wrapped of [false, true]) {
    const b = readFixture('api-auth/openapi-3.1.2');
    const offer = { intent: 'charge', method: 'tempo', amount: '1', ...fields };
    b.observations[0]!.response.text = JSON.stringify({
      openapi: '3.1.2',
      paths: {
        '/payable': {
          get: {
            'x-payment-info': wrapped ? { offers: [offer] } : offer,
            responses: { '402': { description: 'Payment required' } },
          },
        },
      },
    });
    expect(evaluateFamily('mpp', b)[0]!.outcome).toBe('fail');
  }
});
it.each([false, true])(
  'enforces the closed MPP offers wrapper (extra=%s)',
  (extra) => {
    const b = readFixture('api-auth/openapi-3.1.2');
    b.observations[0]!.response.text = JSON.stringify({
      openapi: '3.1.2',
      paths: {
        '/payable': {
          get: {
            'x-payment-info': {
              offers: [
                {
                  intent: 'charge',
                  method: 'tempo',
                  amount: null,
                  currency: 'usd',
                  description: '',
                },
              ],
              ...(extra ? { 'x-future': {} } : {}),
            },
            responses: { '402': { description: 'Payment required' } },
          },
        },
      },
    });
    expect(evaluateFamily('mpp', b)[0]!.outcome).toBe(extra ? 'fail' : 'pass');
  },
);
it('permits absent Web Bot Auth key IDs while checking duplicates only when present', () => {
  const b = readFixture('discovery-commerce/valid-web-bot-auth'),
    o = b.observations[0]!;
  const value = JSON.parse(o.response.text!) as {
    keys: Record<string, unknown>[];
  };
  const key = value.keys[0]!;
  delete key.kid;
  o.response.text = JSON.stringify(value);
  expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('pass');
  value.keys.push({ ...key, x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
  o.response.text = JSON.stringify(value);
  expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('pass');
  for (const k of value.keys) k.kid = 'same';
  o.response.text = JSON.stringify(value);
  expect(evaluateFamily('web-bot-auth', b)[0]!.reasonCode).toBe(
    'bot.invalid_duplicate_key',
  );
});
it('retains the stronger required key ID in UCP profiles', () => {
  const b = readFixture('discovery-commerce/valid-ucp'),
    o = b.observations[0]!;
  const bot = readFixture('discovery-commerce/valid-web-bot-auth');
  const { keys } = JSON.parse(bot.observations[0]!.response.text!) as {
    keys: Record<string, unknown>[];
  };
  keys[0]!.alg = 'EdDSA';
  const profile = {
    ucp: { version: '2026-08-25', services: {}, payment_handlers: {} },
    keys,
  };
  o.response.text = JSON.stringify(profile);
  expect(evaluateFamily('ucp', b)[0]!.outcome).toBe('pass');
  delete keys[0]!.kid;
  o.response.text = JSON.stringify(profile);
  expect(evaluateFamily('ucp', b)[0]!.outcome).toBe('fail');
});
it.each([401, 403, 500])(
  'does not grant directory discovery validity for HTTP %s',
  (status) => {
    const b = readFixture('discovery-commerce/valid-web-bot-auth');
    b.observations[0]!.response.status = status;
    expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('unverified');
  },
);

it.each([404, 410])(
  'keeps observed advertised directory absence HTTP %s a failure',
  (status) => {
    const b = readFixture('discovery-commerce/valid-web-bot-auth');
    b.observations[0]!.response.status = status;
    expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('fail');
    b.observations[0]!.state = 'blocked';
    expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('unverified');
  },
);

it.each([201, 204, 206])(
  'fails the observed directory status requirement for complete HTTP %s',
  (status) => {
    const b = readFixture('discovery-commerce/valid-web-bot-auth');
    b.observations[0]!.response.status = status;
    expect(evaluateFamily('web-bot-auth', b)[0]).toMatchObject({
      outcome: 'fail',
      reasonCode: 'bot.invalid_discovery_status',
    });
    b.observations[0]!.state = 'blocked';
    b.observations[0]!.reasonCode = 'destination.blocked';
    expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('unverified');
    b.observations[0]!.state = 'truncated';
    b.observations[0]!.reasonCode = 'collection.deadline_exhausted';
    expect(evaluateFamily('web-bot-auth', b)[0]!.outcome).toBe('unverified');
  },
);
