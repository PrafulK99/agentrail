import { parameterSchema } from '../../src/checks/agent-interfaces/schema.js';
import { expect, it } from 'vitest';
import { evaluateFamily } from '../support/families.js';
import { readFixture } from '../support/read-fixture.js';
function inspect(
  family: string,
  fixture: string,
  mutate?: (v: Record<string, unknown>) => void,
) {
  const bundle = readFixture('agent-interfaces/' + fixture);
  const o = bundle.observations[0]!;
  if (mutate) {
    const value = JSON.parse(o.response.text!) as Record<string, unknown>;
    mutate(value);
    o.response.text = JSON.stringify(value);
  }
  return evaluateFamily(family, bundle);
}
it.each(['mcp-card', 'a2a', 'ard'])(
  'rejects malformed supported %s metadata',
  (family) => {
    const fixture = {
      'mcp-card': 'valid-card',
      a2a: 'valid-a2a',
      ard: 'valid-ard',
    }[family]!;
    expect(
      inspect(family, fixture, (v) => {
        if (family === 'ard') v.entries = [{}];
        else delete v.name;
      }),
    ).toContainEqual(expect.objectContaining({ outcome: 'fail' }));
  },
);
it.each([
  ['application/ai-catalog+json', 'pass', 'metadata.valid'],
  ['text/html', 'fail', 'metadata.invalid_media_type'],
])(
  'reads a catalog served as %s by its +json suffix',
  (type, outcome, reasonCode) => {
    const b = readFixture('agent-interfaces/valid-ard');
    b.observations[0]!.response.headers = [
      { name: 'content-type', value: type },
    ];
    expect(
      evaluateFamily('ard', b).flatMap((f) => f.assertions),
    ).toContainEqual(
      expect.objectContaining({ id: 'metadata-shape', outcome, reasonCode }),
    );
  },
);
it('leaves unknown MCP card revisions unverified', () => {
  expect(
    inspect('mcp-card', 'valid-card', (v) => {
      v.$schema =
        'https://static.modelcontextprotocol.io/schemas/v9/server-card.schema.json';
    }),
  ).not.toContainEqual(expect.objectContaining({ outcome: 'pass' }));
});
it('uses A2A interface versions and verifies security scheme references', () => {
  expect(inspect('a2a', 'valid-a2a')).toContainEqual(
    expect.objectContaining({ outcome: 'pass' }),
  );
  expect(
    inspect('a2a', 'valid-a2a', (v) => {
      v.securityRequirements = [{ schemes: { unknown: { list: [] } } }];
    }),
  ).toContainEqual(expect.objectContaining({ outcome: 'fail' }));
  expect(
    inspect('a2a', 'valid-a2a', (v) => {
      v.supportedInterfaces = [
        {
          url: 'https://example.com/a2a',
          protocolBinding: 'JSONRPC',
          protocolVersion: '0.3',
        },
      ];
    }),
  ).not.toContainEqual(expect.objectContaining({ outcome: 'pass' }));
});

it.each([
  'valid',
  'mention',
  'clipped',
  'duplicate',
  'preflight',
  'unsupported',
  'invalid-schema',
  'asset-incomplete',
  'script-incomplete',
  'empty-incomplete',
  'structure-incomplete',
  'earlier-incomplete',
])(
  'evaluates retained WebMCP %s facts without inferring registration history',
  (scenario) => {
    const b = readFixture('agent-interfaces/valid-card');
    const o = b.observations[0]!;
    o.kind = 'browser';
    const declaration = {
      name: 'search',
      description: 'Find public items',
      complete: true,
    };
    const runtimeIncomplete = [
      'asset-incomplete',
      'script-incomplete',
      'empty-incomplete',
    ].includes(scenario);
    if (
      runtimeIncomplete ||
      ['structure-incomplete', 'earlier-incomplete'].includes(scenario)
    ) {
      o.state = 'truncated';
      o.reasonCode = 'browser.coverage_incomplete';
    }
    o.payload = {
      schemaVersion: 2,
      profile: 'agentrail-cft-153.0.8010.36-linux64-v1',
      browserVersion: '153.0.8010.36',
      representationProfile: 'agentrail-browser-direct-v1',
      restrictions: ['frames', 'non-get'],
      webmcp: {
        state:
          scenario === 'unsupported'
            ? 'unsupported'
            : runtimeIncomplete
              ? 'incomplete'
              : 'supported',
        api: 'document.modelContext',
        revision: '2026-09-09-experimental',
        reasonCode: null,
      },
      tools: ['mention', 'empty-incomplete'].includes(scenario)
        ? []
        : [
            {
              name: 'search',
              description: 'Find public items',
              inputSchemaJson: JSON.stringify(
                scenario === 'invalid-schema'
                  ? { type: 'object', required: 17 }
                  : {
                      type: 'object',
                      properties: { query: { type: 'string' } },
                      required: ['query'],
                    },
              ),
              origin: 'https://example.com',
              active: true,
            },
          ],
      variants: [
        {
          mode: 'rendered',
          documentUrl: o.finalUrl,
          baseUrl: o.finalUrl,
          status: 200,
          bodySha256: null,
          policySha256: null,
          structure: {
            text: 'We support WebMCP',
            headings: [],
            landmarks: 1,
            controls: [],
            complete: !['preflight', 'structure-incomplete'].includes(scenario),
          },
          declarations: ['mention', 'empty-incomplete'].includes(scenario)
            ? []
            : scenario === 'clipped'
              ? [{ ...declaration, complete: false }]
              : scenario === 'duplicate'
                ? [declaration, declaration]
                : [declaration],
          reasonCodes:
            scenario === 'preflight'
              ? ['browser.preflight_unsupported']
              : scenario === 'asset-incomplete'
                ? ['http.browser_media_unsupported']
                : runtimeIncomplete
                  ? ['browser.requests_pending']
                  : [],
        },
      ],
      requests: [],
      reasonCodes:
        runtimeIncomplete ||
        ['structure-incomplete', 'earlier-incomplete'].includes(scenario)
          ? ['browser.coverage_incomplete']
          : [],
    };
    const findings = evaluateFamily('webmcp', b);
    if (
      [
        'asset-incomplete',
        'script-incomplete',
        'structure-incomplete',
      ].includes(scenario)
    ) {
      expect(findings[0]!.assertions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'metadata-shape', outcome: 'pass' }),
          expect.objectContaining({
            id: 'metadata-consistency',
            outcome: 'unverified',
          }),
        ]),
      );
    }
    if (scenario === 'empty-incomplete')
      expect(
        findings[0]!.assertions.every((a) => a.outcome === 'unverified'),
      ).toBe(true);
    if (['valid', 'earlier-incomplete'].includes(scenario))
      expect(findings).toContainEqual(
        expect.objectContaining({ outcome: 'pass' }),
      );
    else if (['duplicate', 'invalid-schema'].includes(scenario))
      expect(findings).toContainEqual(
        expect.objectContaining({ outcome: 'fail' }),
      );
    else
      expect(findings).not.toContainEqual(
        expect.objectContaining({ outcome: 'pass' }),
      );
  },
);

it('compares card identity only with observed runtime metadata at its exact advertised endpoint', () => {
  const b = readFixture('agent-interfaces/valid-card');
  const card = b.observations[0]!;
  b.observations = [
    ...b.observations,
    {
      ...card,
      kind: 'protocol',
      id: 'runtime',
      resourceId: 'runtime',
      requestedUrl: 'https://example.com/mcp',
      finalUrl: 'https://example.com/mcp',
      payload: {
        metadata: {
          operation: 'mcp.runtime',
          sourceObservationId: card.id,
          contextUrl: card.finalUrl,
          expectedIdentifier: null,
          advertised: true,
        },
        mcp: {
          schemaVersion: 1,
          version: '2026-07-28',
          complete: true,
          results: [
            {
              method: 'server/discover',
              result: {
                _meta: {
                  'io.modelcontextprotocol/serverInfo': {
                    name: 'com.example/other',
                    version: '1',
                  },
                },
              },
            },
          ],
        },
      },
    },
  ];
  expect(evaluateFamily('mcp-card', b)).toContainEqual(
    expect.objectContaining({ outcome: 'fail' }),
  );
});

it('labels advertised legacy discovery as a compatibility hint without requiring publication', () => {
  const b = readFixture('agent-interfaces/valid-ard');
  const o = b.observations[0]!;
  o.payload = {
    metadata: {
      operation: 'ard.manifest',
      sourceObservationId: 'entry',
      contextUrl: o.finalUrl,
      expectedIdentifier: null,
      advertised: true,
      discoveryHint: 'legacy-ai-catalog',
    },
  };
  expect(evaluateFamily('ard', b).flatMap((f) => f.assertions)).toContainEqual(
    expect.objectContaining({
      id: 'discovery-hint',
      reasonCode: 'ard.legacy_compatibility_hint',
      outcome: 'not_applicable',
    }),
  );
});

it.each([
  ['2026-07-28', 'initialize'],
  ['2025-11-25', 'server/discover'],
])(
  'contains an impossible %s/%s captured method profile as a finding',
  (version, method) => {
    const b = readFixture('agent-interfaces/valid-card');
    const o = b.observations[0]!;
    o.payload = {
      metadata: {
        operation: 'mcp.runtime',
        sourceObservationId: 'entry',
        contextUrl: o.finalUrl,
        expectedIdentifier: null,
        advertised: true,
      },
      mcp: {
        schemaVersion: 1,
        version,
        complete: true,
        results: [{ method, result: {} }],
      },
    };
    expect(evaluateFamily('mcp-runtime', b)).toContainEqual(
      expect.objectContaining({ outcome: 'fail' }),
    );
  },
);

it.each(
  ['server/discover', 'tools/list'].flatMap((method) =>
    ['input_required', 'future_unknown'].map((resultType) => ({
      method,
      resultType,
    })),
  ),
)(
  'does not certify captured modern $method/$resultType metadata',
  ({ method, resultType }) => {
    const b = readFixture('agent-interfaces/valid-card');
    const o = b.observations[0]!;
    o.payload = {
      metadata: {
        operation: 'mcp.runtime',
        sourceObservationId: 'entry',
        contextUrl: o.finalUrl,
        expectedIdentifier: null,
        advertised: true,
      },
      mcp: {
        schemaVersion: 1,
        version: '2026-07-28',
        complete: true,
        results: [
          {
            method: 'server/discover',
            result: {
              resultType:
                method === 'server/discover' ? resultType : 'complete',
              supportedVersions: ['2026-07-28'],
              capabilities: method === 'tools/list' ? { tools: {} } : {},
              ttlMs: 0,
              cacheScope: 'public',
            },
          },
          ...(method === 'tools/list'
            ? [
                {
                  method,
                  result: {
                    resultType,
                    tools: [],
                    ttlMs: 0,
                    cacheScope: 'public',
                  },
                },
              ]
            : []),
        ],
      },
    };
    expect(
      evaluateFamily('mcp-runtime', b).flatMap((f) => f.assertions),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          outcome: 'unverified',
          reasonCode:
            resultType === 'input_required'
              ? 'mcp.unsupported_input_required'
              : 'mcp.unsupported_result_type',
        }),
      ]),
    );
  },
);
it('rejects simultaneous A2A OAuth flow selections but permits absent and single selections', () => {
  const authorizationCode = {
    authorizationUrl: 'https://example.com/authorize',
    tokenUrl: 'https://example.com/token',
    scopes: {},
  };
  const clientCredentials = {
    tokenUrl: 'https://example.com/token',
    scopes: {},
  };
  for (const flows of [
    {},
    { authorizationCode: null },
    { authorizationCode },
    { clientCredentials },
    { authorizationCode, clientCredentials: null },
    { authorizationCode, clientCredentials },
  ]) {
    const findings = inspect('a2a', 'valid-a2a', (v) => {
      v.securitySchemes = { oauth: { oauth2SecurityScheme: { flows } } };
    });
    expect(findings).toContainEqual(
      expect.objectContaining({
        outcome:
          Object.values(flows).filter((v) => v !== null).length === 2
            ? 'fail'
            : 'pass',
      }),
    );
  }
});
it.each([
  'properties',
  '$defs',
  'patternProperties',
  'dependentSchemas',
  'items',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
  'contentSchema',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'allOf',
  'anyOf',
  'oneOf',
  'prefixItems',
])('keeps references in JSON Schema %s unverified', (slot) => {
  const ref = { $ref: 'https://schemas.example/external' };
  const value = [
    'properties',
    '$defs',
    'patternProperties',
    'dependentSchemas',
  ].includes(slot)
    ? { x: ref }
    : ['allOf', 'anyOf', 'oneOf', 'prefixItems'].includes(slot)
      ? [ref]
      : ref;
  expect(parameterSchema({ type: 'object', [slot]: value })).toBe(
    'agent.unsupported_schema_reference',
  );
});
it('treats reference-shaped default and example values as inert parameter data', () => {
  expect(
    parameterSchema({
      type: 'object',
      default: { $ref: 'https://example.com/data' },
      examples: [
        {
          dependentSchemas: { x: { $dynamicRef: 'https://example.com/data' } },
        },
      ],
    }),
  ).toBeNull();
});
it.each(['trustManifest', 'TrustManifest'])(
  'checks identity semantics for ARD %s',
  (key) => {
    for (const [identity, reasonCode] of [
      ['https://wrong.example/', 'ard.identity_mismatch'],
      ['did:example:123', 'ard.unsupported_identity'],
      ['https://example.com/', null],
    ] as const) {
      const findings = inspect('ard', 'valid-ard', (v) => {
        v.entries = [
          {
            identifier: 'urn:air:example.com:x',
            displayName: 'x',
            type: 'text/plain',
            data: {},
            [key]: { identity },
          },
        ];
      }).flatMap((f) => f.assertions);
      expect(findings).toContainEqual(
        expect.objectContaining({
          id: 'metadata-consistency',
          ...(reasonCode ? { reasonCode } : { outcome: 'pass' }),
        }),
      );
    }
  },
);
it('rejects conflicting dual ARD trust declarations and accepts equivalent declarations', () => {
  for (const conflicting of [false, true]) {
    const findings = inspect('ard', 'valid-ard', (v) => {
      v.entries = [
        {
          identifier: 'urn:air:example.com:x',
          displayName: 'x',
          type: 'text/plain',
          data: {},
          trustManifest: { identity: 'https://example.com/' },
          TrustManifest: {
            identity: conflicting
              ? 'https://wrong.example/'
              : 'https://example.com/',
          },
        },
      ];
    }).flatMap((f) => f.assertions);
    expect(findings).toContainEqual(
      expect.objectContaining({
        id: 'metadata-consistency',
        ...(conflicting
          ? { reasonCode: 'ard.conflicting_trust_manifests', outcome: 'fail' }
          : { outcome: 'pass' }),
      }),
    );
  }
});

it('leaves a modern input-required envelope without ordinary discovery fields unverified', () => {
  const b = readFixture('agent-interfaces/valid-card');
  const o = b.observations[0]!;
  o.payload = {
    metadata: {
      operation: 'mcp.runtime',
      sourceObservationId: 'entry',
      contextUrl: o.finalUrl,
      expectedIdentifier: null,
      advertised: true,
    },
    mcp: {
      schemaVersion: 1,
      version: '2026-07-28',
      complete: true,
      results: [
        {
          method: 'server/discover',
          result: { resultType: 'input_required', requestState: {} },
        },
      ],
    },
  };
  expect(
    evaluateFamily('mcp-runtime', b).flatMap((f) => f.assertions),
  ).toContainEqual(
    expect.objectContaining({
      outcome: 'unverified',
      reasonCode: 'mcp.unsupported_input_required',
    }),
  );
});

it.each(['definitions', 'dependencies'])(
  'retains unresolved references in the 2020-12 compatibility %s slot',
  (slot) => {
    expect(
      parameterSchema({
        type: 'object',
        [slot]: { x: { $ref: 'https://schemas.example/compatibility' } },
      }),
    ).toBe('agent.unsupported_schema_reference');
  },
);
it('handles compatibility schema references while leaving dependency name arrays inert', () => {
  expect(
    parameterSchema({ type: 'object', dependencies: { x: ['literal'] } }),
  ).toBeNull();
  expect(
    parameterSchema({
      type: 'object',
      $recursiveRef: 'https://schemas.example/recursive',
    }),
  ).toBe('agent.unsupported_schema_reference');
});
it('reads a skill folder whose name has a broken escape as a mismatch, not a broken frontmatter', () => {
  const b = readFixture('agent-interfaces/valid-skill');
  b.observations[0]!.finalUrl = 'https://example.com/ex%ZZample/SKILL.md';
  const parts = evaluateFamily('agent-skills', b)[0]?.assertions ?? [];
  expect(parts.find((a) => a.id === 'metadata-shape')).toMatchObject({
    outcome: 'pass',
  });
  expect(parts.find((a) => a.id === 'metadata-consistency')).toMatchObject({
    reasonCode: 'skill.package_name_mismatch',
  });
});
