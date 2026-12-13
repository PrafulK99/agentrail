const TRACE = '1'.repeat(32);
const ENTRY = 'a'.repeat(16);
const CHILD = 'b'.repeat(16);
const HANDLER = 'c'.repeat(16);
const SESSION_HASH = 'd'.repeat(32);
const attributes = (
  values: Readonly<Record<string, string | boolean | number>>,
) =>
  Object.entries(values).map(([key, value]) => ({
    key,
    value:
      typeof value === 'string'
        ? { stringValue: value }
        : typeof value === 'number'
          ? { intValue: String(value) }
          : { boolValue: value },
  }));
const span = {
  traceId: TRACE,
  spanId: ENTRY,
  name: 'synthetic request',
  kind: 2,
  startTimeUnixNano: '1793743200000123456',
  endTimeUnixNano: '1793743200010000000',
};
function traces(
  spans: readonly unknown[],
  values: Readonly<Record<string, string | boolean | number>>,
) {
  return {
    resourceSpans: [
      { resource: { attributes: attributes(values) }, scopeSpans: [{ spans }] },
    ],
  };
}
const principal = {
  'agentrail.identity.verified': true,
  'agentrail.principal.kind': 'user',
  'agentrail.principal.id_hash': 'a'.repeat(32),
};
const sdkResource = {
  'service.name': 'synthetic-api',
  'agentrail.component.name': 'agentrail-node',
  'agentrail.hash_key_id': '0123456789abcdef',
};
/** One JSON-RPC request as a server SDK's transport wrapper records it. */
const transport = {
  'agentrail.step': true,
  'agentrail.step.surface': 'mcp',
  'agentrail.step.kind': 'tool.call',
  'agentrail.mcp.layer': 'transport',
  'agentrail.mcp.method': 'tools/call',
  'mcp.method.name': 'tools/call',
  'gen_ai.tool.name': 'synthetic_tool',
  'agentrail.mcp.session.id_hash': SESSION_HASH,
  'agentrail.mcp.client.name': 'synthetic-client',
  'agentrail.mcp.client.version': '1.0.0',
  'agentrail.mcp.protocol.version': '2025-06-18',
  'agentrail.mcp.request.bytes': 64,
  'agentrail.mcp.response.bytes': 128,
};
const transportSpan = {
  ...span,
  kind: 1,
  name: 'mcp.tools/call:synthetic_tool',
};
const CLI_SESSION_HASH = 'e'.repeat(32);
/** A request a customer's CLI made to its API, as a server SDK reads its x-agentrail-cli header. */
const cliRequest = {
  'http.request.method': 'POST',
  'url.full': 'https://api.example.com/v1/deployments',
  'http.response.status_code': 201,
  'agentrail.cli.name': 'acme',
  'agentrail.cli.version': '2.3.1',
  'agentrail.cli.command': 'deploy create',
  'agentrail.cli.run_id': '0193f2c4-7a1b-7c3d-8e4f-0123456789ab',
  'agentrail.cli.sequence': 3,
  'agentrail.cli.mode': 'agent',
  'agentrail.cli.session.id_hash': CLI_SESSION_HASH,
  'agentrail.cli.session.source': 'agent',
  'agentrail.cli.agent.name': 'claude-code',
  'agentrail.cli.agent.version': '2.1.325',
  'agentrail.cli.agent.evidence': 'AI_AGENT,CLAUDECODE',
  'agentrail.cli.sdk.version': '0.4.0',
};

/** Synthetic shared receiver/SDK vectors; no customer payloads or credentials. */
export const OTLP_FIXTURES = {
  accepted: [
    {
      name: 'ordinary-http-and-supporting-span',
      signal: 'traces',
      request: traces(
        [span, { ...span, spanId: CHILD, parentSpanId: ENTRY, kind: 3 }],
        { 'service.name': 'synthetic-api' },
      ),
      expected: {
        spans: 2,
        events: [
          { id: `otel:${TRACE}:${ENTRY}`, surface: 'http', principal: null },
        ],
        logs: [],
      },
    },
    {
      // A callback wrapper alone, as SDKs before the transport wrapper send it.
      name: 'sdk-verified-mcp-milestone',
      signal: 'traces',
      request: traces(
        [
          {
            ...span,
            kind: 1,
            name: 'mcp.tools/call:synthetic_tool',
            attributes: attributes({
              ...principal,
              'agentrail.step': true,
              'agentrail.step.surface': 'mcp',
              'agentrail.step.kind': 'tool.call',
              'agentrail.mcp.client.name': 'synthetic-client',
            }),
          },
        ],
        sdkResource,
      ),
      expected: {
        spans: 1,
        events: [
          {
            surface: 'mcp',
            kind: 'tool.call',
            principal: { kind: 'user', id: 'a'.repeat(32) },
            actor: { client: 'synthetic-client' },
            session: null,
            content: null,
          },
        ],
        logs: [],
      },
    },
    {
      // The transport wrapper's span is the step; the callback inside it is
      // its child and no step of its own, so one call is counted once.
      name: 'sdk-mcp-transport-with-handler',
      signal: 'traces',
      request: traces(
        [
          { ...transportSpan, attributes: attributes(transport) },
          {
            ...span,
            kind: 1,
            spanId: HANDLER,
            parentSpanId: ENTRY,
            name: 'mcp.tools/call:synthetic_tool',
            attributes: attributes({
              'agentrail.mcp.layer': 'handler',
              'agentrail.mcp.method': 'tools/call',
              'mcp.method.name': 'tools/call',
              'gen_ai.tool.name': 'synthetic_tool',
            }),
          },
        ],
        sdkResource,
      ),
      expected: {
        spans: 2,
        events: [
          {
            id: `otel:${TRACE}:${ENTRY}`,
            surface: 'mcp',
            kind: 'tool.call',
            // The hash and the UTC day of the span's start.
            session: { id: `mcp:${SESSION_HASH}:20760`, previousId: null },
            content: {
              jsonrpcId: null,
              isError: null,
              progressToken: null,
              capabilities: null,
              errorCode: null,
            },
            actor: {
              client: 'synthetic-client',
              clientVersion: '1.0.0',
              protocol: '2025-06-18',
            },
          },
        ],
        logs: [],
        mcp: [
          {
            layer: 'transport',
            method: 'tools/call',
            errorCode: null,
            isError: null,
            requestBytes: 64,
            responseBytes: 128,
          },
        ],
        payloads: [null],
      },
    },
    {
      // A request the server answered with a JSON-RPC error: its code, and
      // the span's ERROR status.
      name: 'sdk-mcp-jsonrpc-error',
      signal: 'traces',
      request: traces(
        [
          {
            ...transportSpan,
            status: { code: 2 },
            attributes: attributes({
              ...transport,
              'agentrail.mcp.jsonrpc.error_code': -32602,
              'error.type': 'McpJsonRpcError',
            }),
          },
        ],
        sdkResource,
      ),
      expected: {
        spans: 1,
        events: [
          {
            surface: 'mcp',
            content: { isError: null, errorCode: -32602 },
          },
        ],
        logs: [],
        mcp: [
          {
            layer: 'transport',
            method: 'tools/call',
            errorCode: -32602,
            isError: null,
            requestBytes: 64,
            responseBytes: 128,
          },
        ],
        payloads: [null],
      },
    },
    {
      // A tool whose result said it failed, with payload capture on: the
      // content as the SDK's redact hook let it through, whole, and the
      // flag an SDK sets when one payload alone could not fit an export.
      name: 'sdk-mcp-tool-error-with-payload',
      signal: 'traces',
      request: traces(
        [
          {
            ...transportSpan,
            status: { code: 2 },
            attributes: attributes({
              ...transport,
              'agentrail.mcp.result.is_error': true,
              'error.type': 'tool_error',
              'agentrail.mcp.request.payload':
                '{"name":"synthetic_tool","arguments":{"q":"[redacted]"}}',
              'agentrail.mcp.response.payload':
                '{"content":[{"type":"text","text":"synthetic fail',
              'agentrail.mcp.response.truncated': true,
            }),
          },
        ],
        sdkResource,
      ),
      expected: {
        spans: 1,
        events: [
          { surface: 'mcp', content: { isError: true, errorCode: null } },
        ],
        logs: [],
        mcp: [
          {
            layer: 'transport',
            method: 'tools/call',
            errorCode: null,
            isError: true,
            requestBytes: 64,
            responseBytes: 128,
          },
        ],
        payloads: [
          {
            request: '{"name":"synthetic_tool","arguments":{"q":"[redacted]"}}',
            response: '{"content":[{"type":"text","text":"synthetic fail',
            requestTruncated: false,
            responseTruncated: true,
          },
        ],
      },
    },
    {
      name: 'sdk-cli-request',
      signal: 'traces',
      request: traces(
        [{ ...span, attributes: attributes(cliRequest) }],
        sdkResource,
      ),
      expected: {
        spans: 1,
        events: [
          {
            surface: 'http',
            kind: 'http.request',
            // The keyed hash of the CLI's session, on the UTC day the span started.
            session: { id: `cli:${CLI_SESSION_HASH}:20760`, previousId: null },
            http: { method: 'POST', path: '/v1/deployments', status: 201 },
            cli: {
              name: 'acme',
              version: '2.3.1',
              command: 'deploy create',
              run: '0193f2c4-7a1b-7c3d-8e4f-0123456789ab',
              sequence: 3,
              mode: 'agent',
              sessionFrom: 'agent',
              agent: 'claude-code',
              agentVersion: '2.1.325',
              evidence: ['AI_AGENT', 'CLAUDECODE'],
              sdkVersion: '0.4.0',
            },
          },
        ],
        logs: [],
      },
    },
    {
      // A CLI's own words outside what an event holds are not taken, and
      // named; the request is still a step.
      name: 'sdk-cli-request-outside-limits',
      signal: 'traces',
      request: traces(
        [
          {
            ...span,
            attributes: attributes({
              ...cliRequest,
              'agentrail.cli.mode': 'robot',
            }),
          },
        ],
        sdkResource,
      ),
      expected: {
        spans: 1,
        events: [
          {
            surface: 'http',
            session: null,
            redactions: [
              { field: 'attributes', reason: 'attribute_allowlist' },
              { field: 'cli', reason: 'outside_limits' },
            ],
          },
        ],
        logs: [],
      },
    },
    {
      name: 'correlated-log-without-message-consent',
      signal: 'logs',
      request: {
        resourceLogs: [
          {
            resource: {
              attributes: attributes({ 'service.name': 'synthetic-api' }),
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    traceId: TRACE,
                    spanId: CHILD,
                    timeUnixNano: '1793743200000123456',
                    severityNumber: 17,
                    body: {
                      stringValue: 'Synthetic message not selected for export.',
                    },
                    attributes: attributes({
                      'error.type': 'SyntheticFailure',
                    }),
                  },
                ],
              },
            ],
          },
        ],
      },
      expected: {
        spans: 0,
        events: [],
        logs: [
          {
            traceId: TRACE,
            spanId: CHILD,
            severityNumber: 17,
            errorType: 'SyntheticFailure',
            body: null,
          },
        ],
      },
    },
  ],
  refused: [
    { name: 'missing-service', signal: 'traces', request: traces([span], {}) },
    {
      name: 'zero-span-id',
      signal: 'traces',
      request: traces([{ ...span, spanId: '0'.repeat(16) }], {
        'service.name': 'synthetic-api',
      }),
    },
    {
      name: 'mcp-session-hash-without-key-id',
      signal: 'traces',
      request: traces(
        [{ ...transportSpan, attributes: attributes(transport) }],
        {
          'service.name': 'synthetic-api',
          'agentrail.component.name': 'agentrail-node',
        },
      ),
    },
    {
      name: 'mcp-unknown-layer',
      signal: 'traces',
      request: traces(
        [
          {
            ...transportSpan,
            attributes: attributes({
              ...transport,
              'agentrail.mcp.layer': 'gateway',
            }),
          },
        ],
        sdkResource,
      ),
    },
    {
      name: 'cli-session-hash-without-key-id',
      signal: 'traces',
      request: traces([{ ...span, attributes: attributes(cliRequest) }], {
        'service.name': 'synthetic-api',
        'agentrail.component.name': 'agentrail-node',
      }),
    },
    {
      name: 'verified-hash-without-key-id',
      signal: 'traces',
      request: traces([{ ...span, attributes: attributes(principal) }], {
        'service.name': 'synthetic-api',
        'agentrail.component.name': 'agentrail-node',
      }),
    },
  ],
} as const;
