import { describe, expect, it } from 'vitest';

import {
  toolSnapshots,
  type ConnectorInspectionInput,
} from '../../../src/modules/connector-inspections/scoring/inspection.js';
import { scoreConnectorInspection } from '../../../src/modules/connector-inspections/scoring/score.js';

const SERVER = 'https://mcp.example.com/mcp';
const ISSUER = 'https://auth.example.com';

type Tool = Record<string, unknown>;

/** A server that signed in and listed `tools`, with every page reachable. */
function inspection(
  tools: readonly Tool[],
  overrides: Partial<ConnectorInspectionInput> = {},
): ConnectorInspectionInput {
  const pages = {
    website: 'https://example.com/',
    support: 'https://example.com/support',
    privacy: 'https://example.com/privacy',
    terms: 'https://example.com/terms',
  };
  return {
    platform: 'claude',
    serverUrl: SERVER,
    credential: 'login',
    capturedAt: '2026-11-12T10:00:00.000Z',
    pages,
    report: {
      outcome: 'inspected',
      challenge: {
        status: 401,
        headers: [
          {
            name: 'WWW-Authenticate',
            value: `Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"`,
          },
        ],
      },
      metadata: [
        {
          url: 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
          status: 200,
          body: JSON.stringify({
            resource: SERVER,
            authorization_servers: [ISSUER],
          }),
        },
        {
          url: `${ISSUER}/.well-known/oauth-authorization-server`,
          status: 200,
          body: JSON.stringify({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
            code_challenge_methods_supported: ['S256'],
          }),
        },
      ],
      registration: { kind: 'registered', status: 201 },
      mcp: [
        {
          method: 'initialize',
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'example', version: '1.0.0' },
            instructions: 'Use these tools for orders.',
          },
        },
        { method: 'tools/list', result: { tools } },
      ],
      pages: [
        ...Object.values(pages),
        'https://mcp.example.com/.well-known/openai-apps-challenge',
      ].map((url) => ({ url, status: 200, nonEmpty: true })),
    },
    ...overrides,
  };
}

const wellMade = (name: string, extra: Tool = {}): Tool => ({
  name,
  title: 'A tool',
  description: 'Does one thing.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  annotations: { readOnlyHint: true, destructiveHint: false },
  ...extra,
});

function stateOf(input: ConnectorInspectionInput, id: string) {
  return scoreConnectorInspection(input).find((r) => r.id === id)?.state;
}

describe('connector rules', () => {
  it('fails a tool name longer than 64 characters', () => {
    const long = `get_${'x'.repeat(61)}`;
    expect(long).toHaveLength(65);
    expect(stateOf(inspection([wellMade(long)]), 'tool-name-length')).toBe(
      'failed',
    );
    expect(
      stateOf(inspection([wellMade(long.slice(0, 64))]), 'tool-name-length'),
    ).toBe('passed');
  });

  it('flags a tool taking a method beside a path as a catch-all', () => {
    const passthrough = wellMade('call_service', {
      inputSchema: {
        type: 'object',
        properties: { method: { type: 'string' }, path: { type: 'string' } },
      },
    });
    expect(stateOf(inspection([passthrough]), 'tool-catch-all')).toBe('failed');
    expect(stateOf(inspection([wellMade('get_order')]), 'tool-catch-all')).toBe(
      'passed',
    );
  });

  it('fails a server that answers MCP over plain HTTP', () => {
    const plain = inspection([wellMade('get_order')], {
      serverUrl: 'http://mcp.example.com/mcp',
    });
    expect(stateOf(plain, 'mcp-server')).toBe('failed');
    expect(stateOf(inspection([wellMade('get_order')]), 'mcp-server')).toBe(
      'passed',
    );
  });

  it('asks each directory for its own tool hints', () => {
    // Claude asks for readOnlyHint or destructiveHint.
    const readOnlyOnly = wellMade('get_order', {
      annotations: { readOnlyHint: true },
    });
    expect(stateOf(inspection([readOnlyOnly]), 'mcp-tool-annotations')).toBe(
      'passed',
    );
    // ChatGPT asks for all three, each true or false.
    const chatgpt = { platform: 'chatgpt' as const };
    expect(
      stateOf(
        inspection([wellMade('get_order')], chatgpt),
        'mcp-tool-annotations',
      ),
    ).toBe('failed');
    expect(
      stateOf(
        inspection(
          [
            wellMade('get_order', {
              annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                openWorldHint: false,
              },
            }),
          ],
          chatgpt,
        ),
        'mcp-tool-annotations',
      ),
    ).toBe('passed');
  });

  it('warns about a list_* tool with no readOnlyHint', () => {
    const unhinted = wellMade('list_orders', { annotations: {} });
    const results = scoreConnectorInspection(inspection([unhinted]));
    expect(results.find((r) => r.id === 'tool-descriptions-match')).toEqual(
      expect.objectContaining({
        state: 'warning',
        detail: 'list_orders reads by its name but has no readOnlyHint.',
      }),
    );
  });

  it('scores a signed-in server against the readiness MCP and OAuth checks', () => {
    const results = scoreConnectorInspection(
      inspection([wellMade('get_order')]),
    );
    const passed = results.filter((r) => r.state === 'passed').map((r) => r.id);
    expect(passed).toEqual(
      expect.arrayContaining([
        'mcp-server',
        'mcp-tool-annotations',
        'mcp-auth-mechanism',
        'mcp-oauth-metadata',
        'mcp-pkce-s256',
        'client-registration',
        'public-pages',
      ]),
    );
    // Claude has no domain verification file; ChatGPT has no title rule.
    expect(results.map((r) => r.id)).not.toContain('domain-verification');
    expect(
      scoreConnectorInspection(
        inspection([wellMade('get_order')], { platform: 'chatgpt' }),
      ).map((r) => r.id),
    ).not.toContain('tool-titles');
  });

  it('reads resource metadata the challenge names outside the well-known path', () => {
    const input = inspection([wellMade('get_order')]);
    const named = 'https://mcp.example.com/oauth/resource';
    const [resource, ...rest] = input.report.metadata;
    if (!resource) throw new Error('the fixture reads resource metadata');
    const elsewhere: ConnectorInspectionInput = {
      ...input,
      report: {
        ...input.report,
        challenge: {
          status: 401,
          headers: [
            {
              name: 'WWW-Authenticate',
              value: `Bearer resource_metadata="${named}"`,
            },
          ],
        },
        metadata: [{ ...resource, url: named }, ...rest],
      },
    };
    expect(stateOf(elsewhere, 'mcp-oauth-metadata')).toBe('passed');
  });

  it('cannot check the tools when signing in stopped', () => {
    const input = inspection([wellMade('get_order')]);
    const stopped = scoreConnectorInspection({
      ...input,
      report: { ...input.report, outcome: 'second_factor', mcp: null },
    });
    expect(stopped.find((r) => r.id === 'tool-titles')).toEqual(
      expect.objectContaining({
        state: 'couldnt_check',
        detail:
          'Signing in asked for a second factor, so the tools were not read.',
      }),
    );
  });

  // Fails if someone passes a client metadata document or a stored client
  // the runner only held: an authorization server that cannot read the
  // document fails the sign-in, and the rule would still say it accepted it.
  it('claims a held client accepted only once a signed-in session opened', () => {
    const input = inspection([wellMade('get_order')]);
    for (const kind of ['client_metadata_document', 'stored'] as const) {
      const registration = { kind, status: null };
      const signedIn = {
        ...input,
        report: { ...input.report, registration },
      };
      const failed = {
        ...input,
        report: {
          ...input.report,
          registration,
          outcome: 'sign_in_failed' as const,
          mcp: null,
        },
      };
      expect(stateOf(signedIn, 'client-registration')).toBe('passed');
      expect(stateOf(failed, 'client-registration')).toBe('couldnt_check');
    }
  });

  it('judges no tool rule on a tools list the runner did not read to its last page', () => {
    const input = inspection([wellMade('get_order')]);
    const [handshake, firstPage] = input.report.mcp ?? [];
    if (!handshake || !firstPage) throw new Error('the fixture lists tools');
    const cut = scoreConnectorInspection({
      ...input,
      report: {
        ...input.report,
        // A later page answered with an error: the last page read still
        // names the next one.
        mcp: [
          handshake,
          {
            method: 'tools/list',
            result: { ...firstPage.result, nextCursor: 'p2' },
          },
        ],
      },
    });
    const toolRules = cut
      .filter((r) => r.id.startsWith('tool-') || r.id.startsWith('mcp-tool-'))
      .map((r) => [r.id, r.state]);
    expect(toolRules).toEqual(
      expect.arrayContaining([
        ['tool-titles', 'couldnt_check'],
        ['mcp-tool-annotations', 'couldnt_check'],
      ]),
    );
    expect(toolRules.every(([, state]) => state === 'couldnt_check')).toBe(
      true,
    );
    // The handshake was read whole, so it is still judged.
    expect(cut.find((r) => r.id === 'mcp-server')?.state).toBe('passed');
  });

  it('says a page the vault names was not read when the check ran out of time', () => {
    const input = inspection([wellMade('get_order')]);
    const timedOut = scoreConnectorInspection({
      ...input,
      report: { ...input.report, outcome: 'time_limit', pages: [] },
    });
    expect(timedOut.find((r) => r.id === 'public-pages')).toEqual(
      expect.objectContaining({
        state: 'couldnt_check',
        detail: 'The check did not get to read the support and privacy pages.',
      }),
    );
  });
});

describe('tool snapshots', () => {
  const digestOf = (inputSchema: unknown) =>
    toolSnapshots(
      inspection([wellMade('get_order', { inputSchema })]).report.mcp,
    )?.[0]?.inputSchemaSha256;

  // Fails if the input schema is hashed as the server ordered its keys: the
  // same schema sent in another order reads as an input change, and Admins
  // are emailed about a change that is not one.
  it('digests an input schema the same whatever order its keys come in', () => {
    const schema = {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        note: { type: 'string' },
      },
      required: ['id', 'note'],
    };
    const reordered = {
      required: ['id', 'note'],
      properties: {
        note: { type: 'string' },
        id: { minLength: 1, type: 'string' },
      },
      type: 'object',
    };
    expect(digestOf(reordered)).toBe(digestOf(schema));
    // An array's order is part of the schema.
    expect(digestOf({ ...schema, required: ['note', 'id'] })).not.toBe(
      digestOf(schema),
    );
  });
});
