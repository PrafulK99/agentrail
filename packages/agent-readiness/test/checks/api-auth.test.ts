import { expect, it } from 'vitest';
import { parseAuthMd } from '../../src/index.js';
import { evaluateFamily } from '../support/families.js';
import { readFixture } from '../support/read-fixture.js';

it.each(['2.0', '3.0.4', '3.1.2', '3.2.0'])(
  'validates the pinned OpenAPI %s document schema',
  (version) => {
    expect(
      evaluateFamily('openapi', readFixture('api-auth/openapi-' + version)),
    ).toContainEqual(expect.objectContaining({ outcome: 'pass' }));
    expect(
      evaluateFamily(
        'openapi',
        readFixture('api-auth/invalid-openapi-' + version),
      ),
    ).toContainEqual(expect.objectContaining({ outcome: 'fail' }));
  },
);
it.each([
  ['graphql', 'introspection-401', 'unverified'],
  ['graphql', 'introspection-invalid', 'fail'],
  ['graphql', 'introspection-valid', 'pass'],
  ['oauth-server', 'oauth-issuer-mismatch', 'fail'],
  ['oauth-resource', 'oauth-resource-mismatch', 'fail'],
  ['api-catalog', 'catalog-valid', 'pass'],
  ['auth-md', 'auth-md-conflict', 'fail'],
])('evaluates %s captured %s evidence', (family, fixture, outcome) => {
  expect(
    evaluateFamily(family, readFixture('api-auth/' + fixture)),
  ).toContainEqual(expect.objectContaining({ outcome }));
});

it.each([
  [
    'recursive',
    {
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: { next: { $ref: '#/components/schemas/Node' } },
          },
        },
      },
    },
    'pass',
  ],
  [
    'schema dialect mismatch',
    { components: { schemas: { Node: { type: 17 } } } },
    'fail',
  ],
  [
    'unsupported dialect',
    { jsonSchemaDialect: 'https://custom.example/dialect' },
    'unverified',
  ],
  [
    'uncaptured external reference',
    {
      paths: {
        '/pet': {
          get: {
            responses: {
              '200': { $ref: 'https://schemas.example/response.json' },
            },
          },
        },
      },
    },
    'unverified',
  ],
  [
    'dangling reference',
    {
      paths: {
        '/pet': {
          get: {
            responses: { '200': { $ref: '#/components/responses/Missing' } },
          },
        },
      },
    },
    'fail',
  ],
])('distinguishes %s proof', (_name, changes, outcome) => {
  const b = readFixture('api-auth/openapi-3.1.2'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const d = JSON.parse(o.response.text ?? '{}') as Record<string, unknown>;
  expect(
    evaluateFamily('openapi', {
      ...b,
      observations: [
        {
          ...o,
          response: {
            ...o.response,
            text: JSON.stringify({ ...d, ...changes }),
          },
        },
      ],
    }),
  ).toContainEqual(expect.objectContaining({ outcome }));
});
it('compares explicit HTTP token examples without executing or resolving template URLs', () => {
  const b = readFixture('api-auth/oauth-issuer-mismatch'),
    server = b.observations[0];
  if (!server) throw Error('fixture');
  const md = {
    ...server,
    id: 'auth-md',
    kind: 'protocol' as const,
    resourceId: 'auth-md',
    payload: {
      schemaVersion: 1,
      metadata: {
        operation: 'auth.instructions',
        sourceObservationId: 'entry',
        contextUrl: 'https://example.com/',
        expectedIdentifier: null,
        advertised: true,
      },
    },
    response: {
      ...server.response,
      text: '# Authentication\n```http\nPOST https://wrong.example/token HTTP/1.1\nContent-Type: application/x-www-form-urlencoded\n\ngrant_type=authorization_code&code=<code>\n```',
    },
  };
  expect(
    evaluateFamily('auth-md', { ...b, observations: [md, server] }),
  ).toContainEqual(
    expect.objectContaining({
      outcome: 'fail',
      reasonCode: 'auth_md.metadata_conflict',
    }),
  );
});
it('keeps dialect and reference bounds isolated from later valid documents', () => {
  const b = readFixture('api-auth/openapi-3.1.2'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const deep = '['.repeat(100) + '0' + ']'.repeat(100);
  const bounded = evaluateFamily('openapi', {
    ...b,
    observations: [{ ...o, response: { ...o.response, text: deep } }],
  });
  expect(bounded).toContainEqual(
    expect.objectContaining({ outcome: 'unverified' }),
  );
  expect(evaluateFamily('openapi', b)).toContainEqual(
    expect.objectContaining({ outcome: 'pass' }),
  );
});
it('resolves RFC9264 relative targets and optional anchors using retained response context', () => {
  const b = readFixture('api-auth/catalog-valid'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const input = {
    ...b,
    observations: [
      {
        ...o,
        response: {
          ...o.response,
          text: JSON.stringify({
            linkset: [{ 'service-doc': [{ href: '../docs' }, { href: '' }] }],
          }),
        },
      },
    ],
  };
  expect(evaluateFamily('api-catalog', input)).toContainEqual(
    expect.objectContaining({ outcome: 'pass' }),
  );
});
it('rejects malformed understood PRM signing metadata but ignores unknown extensions', () => {
  const b = readFixture('api-auth/oauth-resource-mismatch'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  for (const d of [
    {
      resource: 'https://example.com/api',
      resource_signing_alg_values_supported: ['none'],
    },
    { resource: 'https://example.com/api', signed_metadata: { invalid: true } },
  ]) {
    expect(
      evaluateFamily('oauth-resource', {
        ...b,
        observations: [
          { ...o, response: { ...o.response, text: JSON.stringify(d) } },
        ],
      }),
    ).toContainEqual(expect.objectContaining({ outcome: 'fail' }));
  }
});
it('does not let omitted challenge proof become positive capability coverage', () => {
  const b = readFixture('api-auth/oauth-resource-mismatch'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const root = {
    ...o,
    id: 'entry',
    kind: 'http' as const,
    requestedUrl: b.surfaces[0]?.url ?? o.requestedUrl,
    response: {
      ...o.response,
      headers: [
        ...o.response.headers,
        { name: 'x-agentrail-metadata-coverage', value: 'complete' },
        { name: 'x-agentrail-challenge-coverage', value: 'incomplete' },
      ],
    },
    payload: null,
  };
  const prm = {
    ...o,
    response: { ...o.response, text: '{"resource":"https://example.com/api"}' },
  };
  expect(
    evaluateFamily('authentication', { ...b, observations: [root, prm] }),
  ).toContainEqual(expect.objectContaining({ outcome: 'unverified' }));
});
it('keeps disabled introspection unverified when a public GraphQL server returns request errors', () => {
  const b = readFixture('api-auth/introspection-401'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  expect(
    evaluateFamily('graphql', {
      ...b,
      observations: [
        {
          ...o,
          response: {
            ...o.response,
            status: 400,
            text: '{"errors":[{"message":"Introspection is disabled"}]}',
          },
        },
      ],
    }),
  ).toContainEqual(expect.objectContaining({ outcome: 'unverified' }));
});
it('enforces pinned upstream schema digests and semantic equivalence of formatted runtime copies', async () => {
  const { readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const root = new URL('../../src/specifications/api-auth/', import.meta.url);
  const lock = JSON.parse(
    readFileSync(new URL('sources.json', root), 'utf8'),
  ) as {
    sources: {
      file: string;
      sha256: string;
      consumerFile?: string;
      consumerSha256?: string;
    }[];
  };
  for (const entry of lock.sources) {
    const bytes = readFileSync(new URL(entry.file, root));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256);
    if (entry.consumerFile) {
      const runtime = readFileSync(new URL(entry.consumerFile, root));
      expect(createHash('sha256').update(runtime).digest('hex')).toBe(
        entry.consumerSha256,
      );
      expect(JSON.parse(runtime.toString())).toEqual(
        JSON.parse(bytes.toString()),
      );
    }
  }
});
it('keeps advertised catalog description references unverified until they are captured', () => {
  const b = readFixture('api-auth/catalog-valid'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const input = {
    ...b,
    observations: [
      {
        ...o,
        response: {
          ...o.response,
          text: '{"linkset":[{"anchor":"https://example.com/api","service-desc":[{"href":"https://spec.example/openapi.json"}]}]}',
        },
      },
    ],
  };
  expect(evaluateFamily('api-catalog', input)).toContainEqual(
    expect.objectContaining({ outcome: 'unverified' }),
  );
});
it('does not report a contradiction solely because a surface advertises multiple authorization servers', () => {
  const b = readFixture('api-auth/oauth-issuer-mismatch'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const md = {
    ...o,
    kind: 'protocol' as const,
    id: 'instructions',
    resourceId: 'instructions',
    payload: {
      metadata: {
        operation: 'auth.instructions',
        sourceObservationId: 'entry',
        contextUrl: 'https://example.com/',
        expectedIdentifier: null,
        advertised: true,
      },
    },
    response: {
      ...o.response,
      text: '# Authentication\n```json\n{"token_endpoint":"https://issuer.example/token"}\n```',
    },
  };
  const other = {
    ...o,
    id: 'other',
    resourceId: 'other',
    response: {
      ...o.response,
      text: '{"issuer":"https://another.example","token_endpoint":"https://another.example/token"}',
    },
  };
  expect(
    evaluateFamily('auth-md', { ...b, observations: [md, o, other] })[0]
      ?.outcome,
  ).toBe('unverified');
});

function openapiVariant(version: string, changes: Record<string, unknown>) {
  const b = readFixture('api-auth/openapi-' + version),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const base = JSON.parse(o.response.text ?? '{}') as Record<string, unknown>;
  return {
    ...b,
    observations: [
      {
        ...o,
        response: {
          ...o.response,
          text: JSON.stringify({ ...base, ...changes }),
        },
      },
    ],
  };
}
it.each(['3.1.2', '3.2.0'])(
  'preserves %s required references in response, property, and component maps',
  (version) => {
    const changes = [
      {
        paths: {
          '/x': {
            get: {
              responses: {
                default: { $ref: 'https://schemas.example/required.json' },
              },
            },
          },
        },
      },
      {
        components: {
          schemas: {
            Node: {
              properties: {
                default: { $ref: 'https://schemas.example/required.json' },
              },
            },
          },
        },
      },
      {
        components: {
          schemas: {
            'x-schema': { $ref: 'https://schemas.example/required.json' },
          },
        },
      },
    ];
    for (const change of changes)
      expect(
        evaluateFamily('openapi', openapiVariant(version, change)),
      ).toContainEqual(expect.objectContaining({ outcome: 'unverified' }));
  },
);
it.each(['3.1.2', '3.2.0'])(
  'inspects %s modern schema ref siblings and rejects captured invalid targets',
  (version) => {
    const b = openapiVariant(version, {
        components: {
          schemas: {
            Node: {
              $ref: '#/components/schemas/Other',
              properties: {
                child: { $ref: 'https://schemas.example/sibling.json' },
              },
            },
            Other: { type: 'object' },
          },
        },
      }),
      o = b.observations[0];
    if (!o) throw Error('fixture');
    expect(evaluateFamily('openapi', b)).toContainEqual(
      expect.objectContaining({ outcome: 'unverified' }),
    );
    const target = {
      ...o,
      id: 'sibling',
      resourceId: 'sibling',
      requestedUrl: 'https://schemas.example/sibling.json',
      finalUrl: 'https://schemas.example/sibling.json',
      response: { ...o.response, text: '{"type":17}' },
    };
    expect(
      evaluateFamily('openapi', {
        ...b,
        observations: [...b.observations, target],
      }),
    ).toContainEqual(expect.objectContaining({ outcome: 'fail' }));
  },
);
it.each([
  [
    'HTTP documentation',
    { service_documentation: 'http://issuer.example/docs' },
    'pass',
  ],
  [
    'HTTP policy and terms',
    {
      op_policy_uri: 'http://issuer.example/policy',
      op_tos_uri: 'http://issuer.example/terms',
    },
    'pass',
  ],
  [
    'present forbidden signing algorithm',
    { token_endpoint_auth_signing_alg_values_supported: ['none'] },
    'fail',
  ],
  [
    'present forbidden revocation algorithm',
    { revocation_endpoint_auth_signing_alg_values_supported: ['none'] },
    'fail',
  ],
  [
    'present forbidden introspection algorithm',
    { introspection_endpoint_auth_signing_alg_values_supported: ['none'] },
    'fail',
  ],
  [
    'JWT methods require algorithms',
    { token_endpoint_auth_methods_supported: ['private_key_jwt'] },
    'fail',
  ],
])('applies the RFC8414 field rule for %s', (_name, fields, outcome) => {
  const b = readFixture('api-auth/oauth-issuer-mismatch'),
    o = b.observations[0];
  if (!o) throw Error('fixture');
  const d = {
    issuer: 'https://issuer.example',
    response_types_supported: ['code'],
    authorization_endpoint: 'https://issuer.example/auth',
    token_endpoint: 'https://issuer.example/token',
    ...fields,
  };
  expect(
    evaluateFamily('oauth-server', {
      ...b,
      observations: [
        { ...o, response: { ...o.response, text: JSON.stringify(d) } },
      ],
    }),
  ).toContainEqual(expect.objectContaining({ outcome }));
});

it.each(['3.1.2', '3.2.0'])(
  'retains %s disjoint Path Item sibling references and marks overlapping fields unverified',
  (version) => {
    const b = openapiVariant(version, {
      paths: {
        '/x': {
          $ref: '#/components/pathItems/Base',
          post: {
            responses: {
              default: { $ref: 'https://schemas.example/response.json' },
            },
          },
        },
      },
      components: {
        pathItems: {
          Base: {
            get: { responses: { default: { description: 'Synthetic GET' } } },
          },
        },
      },
    });
    const o = b.observations[0];
    if (!o) throw Error('fixture');
    expect(evaluateFamily('openapi', b)).toContainEqual(
      expect.objectContaining({ outcome: 'unverified' }),
    );
    const target = {
      ...o,
      id: 'response',
      resourceId: 'response',
      requestedUrl: 'https://schemas.example/response.json',
      finalUrl: 'https://schemas.example/response.json',
      response: { ...o.response, text: '{"description":"Synthetic POST"}' },
    };
    expect(
      evaluateFamily('openapi', {
        ...b,
        observations: [...b.observations, target],
      }),
    ).toContainEqual(expect.objectContaining({ outcome: 'pass' }));
    expect(
      evaluateFamily(
        'openapi',
        openapiVariant(version, {
          paths: {
            '/x': {
              $ref: '#/components/pathItems/Base',
              get: { responses: { default: { description: 'Other GET' } } },
            },
          },
          components: {
            pathItems: {
              Base: {
                get: {
                  responses: { default: { description: 'Synthetic GET' } },
                },
              },
            },
          },
        }),
      ),
    ).toContainEqual(expect.objectContaining({ outcome: 'unverified' }));
  },
);
it('keeps OpenAPI 3.0 Reference Object schema siblings inert', () => {
  expect(
    evaluateFamily(
      'openapi',
      openapiVariant('3.0.4', {
        components: {
          schemas: {
            Node: {
              $ref: '#/components/schemas/Base',
              properties: {
                ignored: { $ref: 'https://schemas.example/ignored.json' },
              },
            },
            Base: { type: 'object' },
          },
        },
      }),
    ),
  ).toContainEqual(expect.objectContaining({ outcome: 'pass' }));
});
it.each(['3.1.2', '3.2.0'])(
  'checks %s nested schema locations without interpreting annotation data',
  (version) => {
    const nested = (schema: Record<string, unknown>) => [
      ...[
        'properties',
        'patternProperties',
        '$defs',
        'dependentSchemas',
        'definitions',
        'dependencies',
      ].map((key) => ({ [key]: { default: schema } })),
      ...[
        'additionalProperties',
        'unevaluatedProperties',
        'unevaluatedItems',
        'propertyNames',
        'contains',
        'if',
        'then',
        'else',
        'not',
        'items',
        'contentSchema',
      ].map((key) => ({ [key]: schema })),
      ...['allOf', 'anyOf', 'oneOf', 'prefixItems'].map((key) => ({
        [key]: [schema],
      })),
    ];
    for (const schema of nested({ $schema: 'https://custom.example/dialect' }))
      expect(
        evaluateFamily(
          'openapi',
          openapiVariant(version, {
            components: { schemas: { Node: schema } },
          }),
        ),
      ).toContainEqual(expect.objectContaining({ outcome: 'unverified' }));
    for (const schema of nested({
      $ref: 'https://schemas.example/required.json',
    }))
      expect(
        evaluateFamily(
          'openapi',
          openapiVariant(version, {
            components: { schemas: { Node: schema } },
          }),
        ),
      ).toContainEqual(expect.objectContaining({ outcome: 'unverified' }));
    const literal = {
      $schema: 'https://custom.example/dialect',
      $ref: 'https://schemas.example/literal.json',
    };
    expect(
      evaluateFamily(
        'openapi',
        openapiVariant(version, {
          components: {
            schemas: {
              Node: {
                default: literal,
                const: literal,
                enum: [literal],
                examples: [literal],
              },
            },
          },
        }),
      ),
    ).toContainEqual(expect.objectContaining({ outcome: 'pass' }));
    for (const schema of [true, false])
      expect(
        evaluateFamily(
          'openapi',
          openapiVariant(version, {
            components: { schemas: { Node: schema } },
          }),
        ),
      ).toContainEqual(expect.objectContaining({ outcome: 'pass' }));
    expect(
      evaluateFamily(
        'openapi',
        openapiVariant(version, {
          components: {
            examples: {
              default: { value: { $ref: 'https://public.example/business' } },
              'x-example': { $ref: '#/components/examples/default' },
            },
          },
        }),
      ),
    ).toContainEqual(expect.objectContaining({ outcome: 'pass' }));
  },
);

it('keeps unrelated collection gaps from invalidating complete API and authentication discovery', async () => {
  const { apiAuthCapabilityDefinitions } =
    await import('../../src/checks/api-auth/catalog.js');
  const b = readFixture('api-auth/openapi-3.1.2');
  const base = b.observations[0]!;
  const entry = {
    ...base,
    id: 'entry',
    kind: 'http' as const,
    requestedUrl: b.surfaces[0]!.url,
    finalUrl: b.surfaces[0]!.url,
    payload: null,
    response: {
      status: 200,
      headers: [
        { name: 'content-type', value: 'text/html' },
        { name: 'x-agentrail-metadata-coverage', value: 'complete' },
      ],
      text: '<main><h1>Home</h1></main>',
    },
  };
  const unrelated = {
    ...base,
    id: 'unrelated',
    kind: 'protocol' as const,
    requestedUrl: 'https://example.com/.well-known/ucp',
    finalUrl: 'https://example.com/.well-known/ucp',
    response: {
      ...base.response,
      headers: [{ name: 'x-agentrail-metadata-coverage', value: 'incomplete' }],
    },
    state: 'error' as const,
    reasonCode: 'collection.network_error',
    payload: {
      schemaVersion: 1,
      metadata: {
        operation: 'commerce.ucp',
        sourceObservationId: 'entry',
        contextUrl: entry.finalUrl,
        expectedIdentifier: null,
        advertised: false,
      },
    },
  };
  for (const definition of apiAuthCapabilityDefinitions) {
    const findings = evaluateFamily(definition.family, {
      ...b,
      observations: [entry, unrelated],
    });
    expect(findings[0]?.outcome).toBe('not_applicable');
    for (const operation of definition.family === 'api-description'
      ? ['api.catalog', 'api.description', 'graphql.introspection']
      : [
          'oauth.authorization-server',
          'oauth.protected-resource',
          'auth.instructions',
        ]) {
      const failedProbe = {
        ...unrelated,
        payload: {
          ...unrelated.payload,
          metadata: { ...unrelated.payload.metadata, operation },
        },
      };
      expect(
        evaluateFamily(definition.family, {
          ...b,
          observations: [entry, failedProbe],
        })[0]?.outcome,
        operation,
      ).toBe('unverified');
    }
    const incompleteEntry = {
      ...entry,
      response: {
        ...entry.response,
        headers: [
          { name: 'x-agentrail-metadata-coverage', value: 'incomplete' },
        ],
      },
    };
    expect(
      evaluateFamily(definition.family, {
        ...b,
        observations: [incompleteEntry, unrelated],
      })[0]?.outcome,
    ).toBe('unverified');
  }
});
it('stops at a JSON example too deep to walk instead of overflowing', () => {
  const deep = '{"a":'.repeat(20000) + '1' + '}'.repeat(20000);
  const parsed = parseAuthMd(
    '# Sign in\n```http\nPOST /token HTTP/1.1\nHost: example.com\n\n' +
      deep +
      '\n```\n',
  );
  expect(parsed.complete).toBe(false);
});
