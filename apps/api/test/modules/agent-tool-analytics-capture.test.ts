import type { LinkageEvent } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { callOf } from '../../src/modules/agent-tool-analytics/capture.js';

function baseHttpEvent(overrides: Partial<LinkageEvent> = {}): LinkageEvent {
  return {
    schemaVersion: 1,
    id: 'evt-1',
    tenant: 'org-1',
    observedAt: 1_765_195_200_500,
    hashKeyId: null,
    start: 1_765_195_200_000,
    end: 1_765_195_200_120,
    clock: 'backend',
    emittedBy: 'argus',
    surface: 'http',
    kind: 'http.request',
    actor: {
      egress: null,
      userAgent: 'curl/8.7.1',
      client: null,
      clientVersion: null,
      protocol: null,
      accept: 'application/json',
      fetchMetadata: null,
      network: null,
      signature: null,
      verifiedBot: null,
      transport: null,
    },
    principal: null,
    registration: null,
    session: null,
    span: {
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: '0123456789abcdef',
      parentSpanId: null,
      kind: 'server',
      publicEntry: true,
      subtreeSpanIds: [],
      links: [],
    },
    resource: {
      serviceName: 'api.example.com',
      serviceInstanceId: null,
    },
    http: {
      method: 'POST',
      host: 'api.example.com',
      path: '/v1/orders?dryRun=true',
      status: 201,
      location: null,
      contentType: 'application/json',
      linksOut: [],
      tool: null,
      requestBytes: 120,
      responseBytes: 340,
    },
    markers: { served: [], seen: [] },
    content: null,
    webmcp: null,
    cli: null,
    redactions: [],
    ...overrides,
  };
}

describe('agent-tool-analytics capture', () => {
  it('captures agentrail-cli-sdk events on the cli tab with command, version and harness', () => {
    const event = baseHttpEvent({
      actor: {
        ...baseHttpEvent().actor,
        userAgent: 'node-fetch/3.3.2',
      },
      session: { id: 'cli:hash:2026-12-08', previousId: null },
      cli: {
        name: 'acme-cli',
        version: '2.4.1',
        command: 'orders create',
        run: '01a1012c-353a-7308-b0b7-7a0cb7671c4a',
        sequence: 1,
        mode: 'agent',
        sessionFrom: 'agent',
        agent: 'claude-code',
        agentVersion: '1.0.0',
        evidence: ['CLAUDECODE'],
        sdkVersion: '0.3.0',
      },
    });

    const row = callOf({ event }, true);
    expect(row).toMatchObject({
      surface: 'cli',
      method: 'POST',
      name: 'orders create',
      clientName: 'acme-cli',
      clientVersion: '2.4.1',
      clientClass: 'cli',
      harness: 'claude-code',
      outcome: 'ok',
    });
  });

  it('falls back to the HTTP route when an agentrail-cli-sdk event has no command and skips non-public-entry cli spans', () => {
    const sdkCli = {
      name: 'acme-cli',
      version: null,
      command: null,
      run: '01a1012c-353a-7308-b0b7-7a0cb7671c4a',
      sequence: 2,
      mode: 'interactive' as const,
      sessionFrom: 'run' as const,
      agent: null,
      agentVersion: null,
      evidence: [],
      sdkVersion: '0.3.0',
    };

    const row = callOf({ event: baseHttpEvent({ cli: sdkCli }) }, true);
    expect(row).toMatchObject({
      surface: 'cli',
      method: 'POST',
      name: '/v1/orders',
      clientName: 'acme-cli',
      clientVersion: null,
      clientClass: 'cli',
    });

    const originCli = callOf(
      {
        event: baseHttpEvent({
          cli: sdkCli,
          span: {
            traceId: '0123456789abcdef0123456789abcdef',
            spanId: '0123456789abcdef',
            parentSpanId: 'fedcba9876543210',
            kind: 'server',
            publicEntry: false,
            subtreeSpanIds: [],
            links: [],
          },
        }),
      },
      true,
    );
    expect(originCli).toBeNull();
  });

  it('captures programmatic public-entry HTTP and edge API calls on the api tab and classifies scanners', () => {
    const edgeApi = callOf(
      {
        event: baseHttpEvent({
          surface: 'edge',
          span: null,
          http: {
            method: 'GET',
            host: 'api.example.com',
            path: '/v1/items?limit=10',
            status: 400,
            location: null,
            contentType: 'application/json',
            linksOut: [],
            tool: null,
            requestBytes: 0,
            responseBytes: 85,
          },
        }),
      },
      true,
    );

    expect(edgeApi).toMatchObject({
      surface: 'api',
      method: 'GET',
      name: '/v1/items',
      outcome: 'error',
      httpStatus: 400,
      clientClass: 'agent',
    });

    const scannerApi = callOf(
      {
        event: baseHttpEvent({
          actor: {
            ...baseHttpEvent().actor,
            userAgent: 'zgrab/0.x',
          },
        }),
      },
      true,
    );
    expect(scannerApi).toMatchObject({
      surface: 'api',
      clientClass: 'scanner',
    });
  });

  it('skips browser traffic, HTML/Markdown pages, discovery paths, MCP pass-throughs and non-public-entry spans on api', () => {
    const browserFetch = callOf(
      {
        event: baseHttpEvent({
          surface: 'edge',
          span: null,
          actor: {
            ...baseHttpEvent().actor,
            fetchMetadata: { site: 'same-origin', mode: 'cors', dest: 'empty' },
          },
        }),
      },
      true,
    );
    expect(browserFetch).toBeNull();

    const htmlPage = callOf(
      {
        event: baseHttpEvent({
          surface: 'edge',
          span: null,
          http: {
            ...baseHttpEvent().http!,
            method: 'GET',
            path: '/pricing',
            contentType: 'text/html; charset=utf-8',
          },
        }),
      },
      true,
    );
    expect(htmlPage).toBeNull();

    const llmsTxt = callOf(
      {
        event: baseHttpEvent({
          surface: 'edge',
          span: null,
          http: {
            ...baseHttpEvent().http!,
            method: 'GET',
            path: '/llms.txt',
            contentType: 'text/plain',
          },
        }),
      },
      true,
    );
    expect(llmsTxt).toBeNull();

    const discovery = callOf(
      {
        event: baseHttpEvent({
          kind: 'http.discovery',
          http: {
            ...baseHttpEvent().http!,
            method: 'GET',
            path: '/.well-known/oauth-authorization-server',
          },
        }),
      },
      true,
    );
    expect(discovery).toBeNull();

    const originSpan = callOf(
      {
        event: baseHttpEvent({
          span: {
            traceId: '0123456789abcdef0123456789abcdef',
            spanId: '0123456789abcdef',
            parentSpanId: 'fedcba9876543210',
            kind: 'server',
            publicEntry: false,
            subtreeSpanIds: [],
            links: [],
          },
        }),
      },
      true,
    );
    expect(originSpan).toBeNull();
  });
});
