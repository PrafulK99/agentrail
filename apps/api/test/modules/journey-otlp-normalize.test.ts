import { linkJourneys } from '@agentrail/journey-linker';
import { describe, expect, it } from 'vitest';

import {
  declaredModelOf,
  normalizeOtlp,
} from '../../src/modules/journey-ingest/otlp-normalize.js';
import { OTLP_FIXTURES } from '../support/otlp-contract-fixtures.js';

const TRACE = '0123456789abcdef0123456789abcdef';
const ENTRY = '0123456789abcdef';
const CHILD = 'fedcba9876543210';

function attributes(values: Record<string, string | boolean>) {
  return Object.entries(values).map(([key, value]) => ({
    key,
    value:
      typeof value === 'string' ? { stringValue: value } : { boolValue: value },
  }));
}

function resource(
  spans: unknown[],
  extra: Record<string, string | boolean> = {},
) {
  return {
    resource: {
      attributes: attributes({ 'service.name': 'agentrail-api', ...extra }),
    },
    scopeSpans: [{ scope: { name: 'http-instrumentation' }, spans }],
  };
}

function span(spanId = ENTRY, kind = 2, extra: Record<string, unknown> = {}) {
  return {
    traceId: TRACE,
    spanId,
    name: 'GET /v1/workspaces',
    kind,
    startTimeUnixNano: '1793743200000123456',
    endTimeUnixNano: '1793743200010000000',
    attributes: attributes({
      'http.request.method': 'GET',
      'url.full':
        'https://api.agentrail.test/v1/workspaces?token=omit&h=marker',
      'user_agent.original': 'test-agent',
      'user.id': 'unverified-person',
    }),
    ...extra,
  };
}

describe('OTLP journey normalization', () => {
  // Fails if the request's model outranks a valid response model.
  it('prefers the bounded response model identifier', () => {
    expect(
      declaredModelOf(
        new Map([
          ['gen_ai.response.model', ' example/gpt-6.1 '],
          ['gen_ai.request.model', 'gpt-6'],
        ]),
      ),
    ).toBe('example/gpt-6.1');
  });

  // Fails if an invalid response identifier suppresses valid request/SDK fallbacks.
  it('falls back through request, Vercel AI SDK, and OpenInference model attributes', () => {
    expect(
      declaredModelOf(
        new Map([
          ['gen_ai.response.model', 'this is not a model identifier'],
          ['gen_ai.request.model', 'gpt-6'],
        ]),
      ),
    ).toBe('gpt-6');
    expect(
      declaredModelOf(new Map([['ai.model.id', 'claude-sonnet-5-5']])),
    ).toBe('claude-sonnet-5-5');
    expect(
      declaredModelOf(new Map([['llm.model_name', 'gemini-3.8-flash']])),
    ).toBe('gemini-3.8-flash');
    expect(
      declaredModelOf(
        new Map<string, string | boolean>([
          ['gen_ai.response.model', 'x'.repeat(129)],
          ['gen_ai.request.model', true],
        ]),
      ),
    ).toBeUndefined();
  });

  // Fails if OTLP normalization stops emitting bounded model declarations on
  // entries and supporting spans, or retains raw prompt content.
  it('emits bounded model fields on wire entries and supporting spans without retaining prompt text', () => {
    const batch = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: [
          resource([
            span(ENTRY, 2, {
              attributes: attributes({
                'gen_ai.response.model': 'example-model',
                'gen_ai.input.messages': 'prompt-content',
              }),
            }),
            span(CHILD, 3, {
              parentSpanId: ENTRY,
              attributes: attributes({
                'gen_ai.request.model': 'example-model',
              }),
            }),
          ]),
        ],
      },
    });
    expect(batch.events).toHaveLength(1);
    expect(batch.spans).toHaveLength(2);
    expect(batch.events.map(({ event }) => event.actor.model)).toEqual([
      'example-model',
    ]);
    expect(batch.spans.map((record) => record.model)).toEqual([
      'example-model',
      'example-model',
    ]);
    expect(JSON.stringify(batch)).not.toContain('prompt-content');
  });

  it('keeps explicit approximate location on the entry without retaining a raw client address', () => {
    const batch = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: [
          resource([
            span(ENTRY, 2, {
              attributes: attributes({
                'agentrail.client.location.country': 'DE',
                'agentrail.client.location.city': 'Berlin',
                'client.address': '203.0.113.20',
              }),
            }),
          ]),
        ],
      },
    });
    expect(batch.events[0]?.event.actor.location).toMatchObject({
      country: 'DE',
      city: 'Berlin',
      region: null,
      source: 'source',
    });
    expect(JSON.stringify(batch)).not.toContain('203.0.113.20');
  });
  // Fails if an entry event absorbs whichever children happened to share its batch.
  it('keeps entry identity and payload independent of export batching', () => {
    const entry = span();
    const internal = span(CHILD, 3, { parentSpanId: ENTRY });
    const together = normalizeOtlp({
      signal: 'traces',
      request: { resourceSpans: [resource([internal, entry])] },
    });
    const alone = normalizeOtlp({
      signal: 'traces',
      request: { resourceSpans: [resource([entry])] },
    });
    expect(together.spans).toHaveLength(2);
    expect(together.events).toEqual(alone.events);
    expect(together.events).toHaveLength(1);
    expect(together.events[0]).toMatchObject({
      event: {
        id: `otel:${TRACE}:${ENTRY}`,
        clock: 'backend',
        start: 1793743200000.1235,
        span: { parentSpanId: null, publicEntry: true, subtreeSpanIds: [] },
        principal: null,
        http: { host: 'api.agentrail.test', path: '/v1/workspaces?h=marker' },
      },
      hashKeyId: null,
    });
    expect(JSON.stringify(together)).not.toContain('unverified-person');
    expect(JSON.stringify(together)).not.toContain('token=omit');
  });

  // Fails if the first resource's hash-key ID is stamped on another resource.
  it('preserves each resource hash key and requires explicit verified identity', () => {
    const batch = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: ['0000000000000001', '0000000000000002'].map(
          (hashKeyId, index) =>
            resource(
              [
                span(index === 0 ? ENTRY : CHILD, 2, {
                  attributes: attributes({
                    'agentrail.identity.verified': true,
                    'agentrail.principal.kind': 'user',
                    'agentrail.principal.id_hash': 'a'.repeat(32),
                  }),
                }),
              ],
              {
                'agentrail.component.name':
                  index === 0 ? 'agentrail-node' : 'agentrail-go',
                'agentrail.component.version': '0.1.0',
                'agentrail.hash_key_id': hashKeyId,
                'agentrail.capture.surfaces': index === 0 ? 'http,mcp' : 'http',
              },
            ),
        ),
      },
    });
    expect(batch.events.map((entry) => entry.hashKeyId)).toEqual([
      '0000000000000001',
      '0000000000000002',
    ]);
    expect(batch.events.map((entry) => entry.event.principal)).toEqual([
      {
        kind: 'user',
        id: 'a'.repeat(32),
        actingUserId: null,
      },
      { kind: 'user', id: 'a'.repeat(32), actingUserId: null },
    ]);
    expect(batch.spans.map((record) => record.surfaces)).toEqual([
      ['http', 'mcp'],
      ['http'],
    ]);
  });

  // Fails if source records can claim a hashed identity under an unnamed key.
  it('rejects verified identity without a resource hashing key', () => {
    expect(() =>
      normalizeOtlp({
        signal: 'traces',
        request: {
          resourceSpans: [
            resource(
              [
                span(ENTRY, 2, {
                  attributes: attributes({
                    'agentrail.identity.verified': true,
                    'agentrail.principal.kind': 'user',
                    'agentrail.principal.id_hash': 'a'.repeat(32),
                  }),
                }),
              ],
              { 'agentrail.component.name': 'agentrail-node' },
            ),
          ],
        },
      }),
    ).toThrow(/hash key/iu);
  });

  // Fails if an SDK identity claim becomes verified merely from a generic user.id.
  it('retains span links and never promotes generic identity attributes', () => {
    const batch = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: [
          resource([
            span(ENTRY, 5, {
              links: [{ traceId: 'f'.repeat(32), spanId: CHILD }],
            }),
          ]),
        ],
      },
    });
    expect(batch.events[0]?.event).toMatchObject({
      principal: null,
      emittedBy: 'other',
      span: {
        kind: 'consumer',
        links: [{ traceId: 'f'.repeat(32), spanId: CHILD }],
      },
    });
    const unverifiedSdk = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: [
          resource(
            [
              span(ENTRY, 2, {
                attributes: attributes({
                  'agentrail.identity.verified': false,
                  'agentrail.principal.kind': 'user',
                  'agentrail.principal.id_hash': 'a'.repeat(32),
                }),
              }),
            ],
            {
              'agentrail.component.name': 'agentrail-node',
              'agentrail.hash_key_id': '0000000000000001',
            },
          ),
        ],
      },
    });
    expect(unverifiedSdk.events[0]?.event.principal).toBeNull();
  });

  // Fails if a supported backend SDK's milestone is treated as ordinary supporting ancestry.
  it.each(['agentrail-node', 'agentrail-go', 'agentrail-python'])(
    'admits explicit milestones from %s',
    (componentName) => {
      const batch = normalizeOtlp({
        signal: 'traces',
        request: {
          resourceSpans: [
            resource(
              [
                span(ENTRY, 1, {
                  attributes: attributes({
                    'agentrail.step': true,
                    'agentrail.step.surface': 'mcp',
                    'agentrail.step.kind': 'tool.call',
                  }),
                }),
              ],
              { 'agentrail.component.name': componentName },
            ),
          ],
        },
      });
      expect(batch.events).toHaveLength(1);
      expect(batch.events[0]?.event).toMatchObject({
        surface: 'mcp',
        kind: 'tool.call',
        emittedBy: 'argus',
      });
    },
  );
  // Fails if an arbitrary OTel producer can assert Agentrail milestone/identity semantics.
  it('keeps unknown producer claims outside SDK evidence', () => {
    const batch = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: [
          resource(
            [
              span(ENTRY, 1, {
                attributes: attributes({ 'agentrail.step': true }),
              }),
              span(CHILD, 2, {
                attributes: attributes({
                  'agentrail.identity.verified': true,
                  'agentrail.principal.kind': 'user',
                  'agentrail.principal.id_hash': 'a'.repeat(32),
                }),
              }),
            ],
            {
              'agentrail.component.name': 'other-sdk',
              'agentrail.hash_key_id': '0000000000000001',
            },
          ),
        ],
      },
    });
    expect(batch.events).toHaveLength(1);
    expect(batch.events[0]?.event).toMatchObject({
      emittedBy: 'other',
      principal: null,
    });
  });

  // Fails if malformed IDs/times/service identity reach stored proof input.
  it.each([
    { traceId: '0'.repeat(32) },
    { spanId: 'bad-span' },
    { startTimeUnixNano: 1793743200000123456 },
    { endTimeUnixNano: '1793743200000000000' },
  ])('rejects invalid span evidence: %j', (patch) => {
    expect(() =>
      normalizeOtlp({
        signal: 'traces',
        request: {
          resourceSpans: [resource([span(ENTRY, 2, patch)])],
        },
      }),
    ).toThrow();
  });

  it('rejects a populated resource that names no service', () => {
    expect(() =>
      normalizeOtlp({
        signal: 'traces',
        request: {
          resourceSpans: [{ scopeSpans: [{ spans: [span()] }] }],
        },
      }),
    ).toThrow(/service.name/iu);
  });

  // Fails if raw log text, unknown fields or credentials bypass the allowlist.
  it('keeps exact log correlation and error metadata with message text opt-in', () => {
    const record = {
      timeUnixNano: '1793743200000123456',
      traceId: TRACE,
      spanId: CHILD,
      severityNumber: 17,
      severityText: 'ERROR',
      body: { stringValue: 'selected message' },
      attributes: attributes({
        'error.type': 'DownstreamUnavailable',
        authorization: 'synthetic-value-not-for-export',
        'agentrail.log.id': 'log-1',
      }),
    };
    const batch = (bodyAllowed: boolean) =>
      normalizeOtlp({
        signal: 'logs',
        request: {
          resourceLogs: [
            {
              resource: {
                attributes: attributes({ 'service.name': 'agentrail-api' }),
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      ...record,
                      attributes: [
                        ...record.attributes,
                        ...attributes({
                          'agentrail.log.body_allowed': bodyAllowed,
                        }),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
    expect(batch(false).events).toEqual([]);
    expect(batch(false).logs[0]).toMatchObject({
      recordId: 'log-1',
      traceId: TRACE,
      spanId: CHILD,
      severityNumber: 17,
      errorType: 'DownstreamUnavailable',
      body: null,
    });
    expect(batch(true).logs[0]?.body).toBe('selected message');
    expect(JSON.stringify(batch(true))).not.toContain('synthetic-value');
    const longUnselected = normalizeOtlp({
      signal: 'logs',
      request: {
        resourceLogs: [
          {
            resource: {
              attributes: attributes({ 'service.name': 'agentrail-api' }),
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    ...record,
                    body: { stringValue: 'x'.repeat(5_000) },
                    attributes: [
                      ...record.attributes,
                      ...attributes({ 'db.statement': 'x'.repeat(5_000) }),
                      {
                        key: 'unused.numeric_value',
                        value: { doubleValue: 'NaN' },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(longUnselected.logs[0]).toMatchObject({
      body: null,
      errorType: 'DownstreamUnavailable',
    });
  });

  // Fails if canonical log fingerprints depend on attribute/grouping order.
  it('deduplicates ordinary logs without inventing journey events', () => {
    const log = {
      observedTimeUnixNano: '1793743200000000000',
      severityNumber: 9,
    };
    const batch = normalizeOtlp({
      signal: 'logs',
      request: {
        resourceLogs: [
          {
            resource: {
              attributes: attributes({ 'service.name': 'agentrail-api' }),
            },
            scopeLogs: [
              {
                logRecords: [
                  log,
                  { ...log, timeUnixNano: '0' },
                  {
                    timeUnixNano: '0',
                    observedTimeUnixNano: '0',
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(batch.logs[0]?.recordId).toBe(batch.logs[1]?.recordId);
    expect(batch.logs[0]).toMatchObject({ traceId: null, spanId: null });
    expect(batch.logs[2]?.timestamp).toBeNull();
    expect(batch.events).toEqual([]);
  });
});

// Fails if performance attribute presence bypasses its type contract and creates a fake step.
it('rejects wrongly typed or incomplete performance annotations on every span kind', () => {
  for (const kind of [1, 2, 3, 5]) {
    for (const plugin of [
      { 'agentrail.plugin.invocation_id': 'invocation-1' },
      { 'agentrail.plugin.binding_id': '22222222-2222-4222-8222-222222222222' },
    ]) {
      expect(() =>
        normalizeOtlp({
          signal: 'traces',
          request: {
            resourceSpans: [
              resource([
                span(ENTRY, kind, {
                  attributes: attributes({
                    'agentrail.operation.namespace_id':
                      '11111111-1111-4111-8111-111111111111',
                    'agentrail.operation.hash': 'a'.repeat(64),
                    'agentrail.environment': 'production',
                    'agentrail.workflow.role': 'start',
                    'agentrail.workflow.event_name': 'job.started',
                    ...plugin,
                  }),
                }),
              ]),
            ],
          },
        }),
      ).toThrow();
    }
    for (const key of [
      'agentrail.operation.namespace_id',
      'agentrail.plugin.binding_id',
      'agentrail.workflow.event_name',
      'agentrail.plugin.invocation_id',
    ]) {
      for (const value of [
        { intValue: '42' },
        { boolValue: true },
        { arrayValue: { values: [] } },
      ]) {
        expect(() =>
          normalizeOtlp({
            signal: 'traces',
            request: {
              resourceSpans: [
                resource([span(ENTRY, kind, { attributes: [{ key, value }] })]),
              ],
            },
          }),
        ).toThrow();
      }
    }
    expect(() =>
      normalizeOtlp({
        signal: 'traces',
        request: {
          resourceSpans: [
            resource([
              span(ENTRY, kind, {
                attributes: attributes({
                  'agentrail.environment': 'production',
                }),
              }),
            ]),
          ],
        },
      }),
    ).toThrow();
  }
});

describe("a server SDK's MCP session", () => {
  // Fails if someone drops the day from an SDK MCP session's id: a client
  // that holds one session open and never goes idle would be one journey
  // without end, reopened by every run until the run budget refuses it.
  it('ends at the UTC day, as a consent session does', () => {
    const day = 24 * 60 * 60 * 1000;
    const midnight = Math.ceil(1793743200000 / day) * day;
    const every = 20 * 60_000;
    const calls = (3 * day) / every;
    const nanos = (ms: number) => String(BigInt(ms) * 1_000_000n);
    const batch = normalizeOtlp({
      signal: 'traces',
      request: {
        resourceSpans: [
          resource(
            Array.from({ length: calls }, (_, index) =>
              span((index + 1).toString(16).padStart(16, '0'), 1, {
                traceId: (index + 1).toString(16).padStart(32, '0'),
                startTimeUnixNano: nanos(midnight + index * every),
                endTimeUnixNano: nanos(midnight + index * every + 100),
                attributes: attributes({
                  'agentrail.step': true,
                  'agentrail.step.surface': 'mcp',
                  'agentrail.step.kind': 'tool.call',
                  'agentrail.mcp.layer': 'transport',
                  'agentrail.mcp.method': 'tools/call',
                  'agentrail.mcp.session.id_hash': 'd'.repeat(32),
                }),
              }),
            ),
            {
              'agentrail.component.name': 'agentrail-node',
              'agentrail.hash_key_id': '0123456789abcdef',
            },
          ),
        ],
      },
    });
    const events = batch.events.map((entry) => ({
      ...entry.event,
      tenant: 'lab',
      observedAt: entry.event.start,
      hashKeyId: entry.hashKeyId,
    }));
    expect(new Set(events.map((event) => event.session?.id)).size).toBe(3);
    const linked = linkJourneys({ tenant: 'lab', events });
    expect(linked.journeys.map((journey) => journey.events.length)).toEqual([
      72, 72, 72,
    ]);
  });
});

describe("a server SDK's MCP error code", () => {
  // Fails if someone lets a code past the 32-bit column through: the insert
  // would fail as a 500, and every resend of the export with it.
  it('refuses a JSON-RPC error code no MCP answer carries', () => {
    const fixture = OTLP_FIXTURES.accepted.find(
      (item) => item.name === 'sdk-mcp-jsonrpc-error',
    );
    if (fixture === undefined) throw new Error('no such fixture');
    const withCode = (code: string) =>
      JSON.parse(
        JSON.stringify(fixture).replace(
          '"intValue":"-32602"',
          `"intValue":"${code}"`,
        ),
      ) as typeof fixture;
    expect(normalizeOtlp(withCode('-32602')).events).toHaveLength(1);
    expect(() => normalizeOtlp(withCode('2147483648'))).toThrow(
      /jsonrpc\.error_code/u,
    );
  });
});

describe("a CLI's requests, as a server SDK read its header", () => {
  const fixture = OTLP_FIXTURES.accepted.find(
    (item) => item.name === 'sdk-cli-request',
  );
  if (fixture === undefined) throw new Error('no such fixture');
  /**
   * The fixture's request, with these span ids, start and resource
   * component, each on a trace of its own: two runs of the CLI share no
   * trace, so only their session can join them.
   */
  const request = (
    spanId: string,
    startMs: number,
    run: string,
    component = 'agentrail-node',
  ) =>
    JSON.parse(
      JSON.stringify(fixture.request)
        .replaceAll(`"${'1'.repeat(32)}"`, `"${spanId.padStart(32, '0')}"`)
        .replace('"aaaaaaaaaaaaaaaa"', `"${spanId}"`)
        .replace('"1793743200000123456"', `"${startMs}000000"`)
        .replace('"1793743200010000000"', `"${startMs + 10}000000"`)
        .replace('0193f2c4-7a1b-7c3d-8e4f-0123456789ab', run)
        .replace('"agentrail-node"', `"${component}"`),
    ) as typeof fixture.request;
  const linked = (requests: (typeof fixture.request)[]) => {
    const events = requests
      .flatMap(
        (item) => normalizeOtlp({ signal: 'traces', request: item }).events,
      )
      .map((entry) => ({
        ...entry.event,
        tenant: 'lab',
        observedAt: entry.event.start,
        hashKeyId: entry.hashKeyId,
      }));
    return {
      events,
      linkage: linkJourneys({ tenant: 'lab', events }),
    };
  };
  const start = 1793743200000;

  // Fails if someone drops the CLI's session from the step: an agent's
  // second run of the CLI, a minute later, would be a journey of its own.
  it("joins two runs in one agent's session into one journey", () => {
    const { events, linkage } = linked([
      request(
        '0000000000000001',
        start,
        '0193f2c4-7a1b-7c3d-8e4f-000000000001',
      ),
      request(
        '0000000000000002',
        start + 60_000,
        '0193f2c4-7a1b-7c3d-8e4f-000000000002',
      ),
    ]);
    expect(
      events.map((event) => [event.cli?.command, event.hashKeyId]),
    ).toEqual([
      ['deploy create', '0123456789abcdef'],
      ['deploy create', '0123456789abcdef'],
    ]);
    expect(linkage.journeys.map((journey) => journey.events.length)).toEqual([
      2,
    ]);
    expect(linkage.links).toMatchObject([
      { rule: 'session', status: 'active' },
    ]);
  });

  // Fails if someone takes CLI facts from any producer: a customer's own
  // OpenTelemetry setup could name sessions that join journeys.
  it("takes a CLI's facts from Agentrail's server SDKs alone", () => {
    const { events } = linked([
      request(
        '0000000000000001',
        start,
        '0193f2c4-7a1b-7c3d-8e4f-000000000001',
        'opentelemetry-js',
      ),
    ]);
    expect(events).toMatchObject([{ session: null, surface: 'http' }]);
    expect(events[0]?.cli).toBeUndefined();
  });

  // Fails if someone refuses an export for a CLI's own words: one CLI
  // version with a bug would lose every step its server sent with it.
  it('keeps the request as a step when what the CLI said is outside the limits', () => {
    const outside = OTLP_FIXTURES.accepted.find(
      (item) => item.name === 'sdk-cli-request-outside-limits',
    );
    if (outside === undefined) throw new Error('no such fixture');
    const [entry] = normalizeOtlp(outside).events;
    expect(entry?.event).toMatchObject({ surface: 'http', session: null });
    expect(entry?.event.cli).toBeUndefined();
    expect(entry?.event.redactions).toContainEqual({
      field: 'cli',
      reason: 'outside_limits',
    });
  });
});

describe("a CLI request's session hash", () => {
  // Fails if someone refuses an export for a CLI's malformed session, or
  // takes it: one CLI with a bug would lose every step its server sent, or
  // name a session no keyed hash could be.
  it('is not taken, and is named, when it is no keyed hash', () => {
    const fixture = OTLP_FIXTURES.accepted.find(
      (item) => item.name === 'sdk-cli-request',
    );
    if (fixture === undefined) throw new Error('no such fixture');
    const broken = JSON.parse(
      JSON.stringify(fixture).replace(`"${'e'.repeat(32)}"`, '"not-a-hash"'),
    ) as typeof fixture;
    const [entry] = normalizeOtlp(broken).events;
    expect(entry?.event.session).toBeNull();
    expect(entry?.event.cli?.command).toBe('deploy create');
    expect(entry?.event.redactions).toContainEqual({
      field: 'cli.session',
      reason: 'outside_limits',
    });
  });
});
