import { brandVaultSnapshotSchema } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  siteOf,
  siteOwnersOf,
  surfaceOf,
} from '../../src/modules/simulations/journey-sites.js';
import { productMcpServerAt } from '../../src/modules/simulations/mcp-calls.js';

/**
 * Whose site a journey's page is on and which surface each step used, from
 * a Brand Vault version. Labelled example content, not a captured version:
 * Agentrail as the workspace, with its website, docs, API and MCP server,
 * and Amplitude as its competitor, the pair a real preference run compared
 * (prod run 01a20723, 2026-11-22).
 */
let id = 0;
const fact = <Value>(value: Value) => ({
  id: `0194a1d8-0000-7000-8000-${String((id += 1)).padStart(12, '0')}`,
  status: 'accepted' as const,
  value,
});
const owner = {
  capabilities: [],
  plans: [],
  access_paths: [],
  markers: [],
  claims: [],
  situations: [],
};

const snapshot = brandVaultSnapshotSchema.parse({
  schemaVersion: 2,
  workspaceId: '0194a1d8-0000-7000-8000-0000000000a1',
  versionId: '0194a1d8-0000-7000-8000-0000000000a2',
  company: {
    key: 'agentrail.co',
    facts: { name: [fact({ text: 'Agentrail' })] },
    surfaces: [
      {
        kind: 'website',
        key: 'www.agentrail.co',
        facts: { host: [fact({ host: 'www.agentrail.co' })] },
      },
      {
        kind: 'api',
        key: 'api.agentrail.co',
        facts: { host: [fact({ host: 'api.agentrail.co' })] },
      },
      {
        kind: 'mcp_server',
        key: 'https://mcp.agentrail.co/mcp',
        facts: {
          server_name: [fact({ name: 'Agentrail MCP' })],
          host: [fact({ host: 'mcp.agentrail.co', path: '/mcp' })],
        },
      },
    ],
    ...owner,
  },
  products: [
    {
      key: 'agentrail',
      facts: { name: [fact({ text: 'Agentrail' })] },
      surfaces: [],
      ...owner,
    },
  ],
  competitors: [
    {
      key: 'amplitude.test',
      competes_with: [fact({ why: 'Analytics for product teams' })],
      facts: {
        name: [fact({ text: 'Amplitude' })],
        host: [fact({ host: 'amplitude.test' })],
      },
      surfaces: [],
    },
  ],
});
const AMPLITUDE_ID = '01a1f000-0000-7000-8000-00000000a001';
const POSTHOG_ID = '01a1f000-0000-7000-8000-00000000a002';
const owners = siteOwnersOf(
  snapshot,
  new Map([
    ['amplitude.test', AMPLITUDE_ID],
    ['posthog.test', POSTHOG_ID],
  ]),
  null,
);

describe('whose site a page is on', () => {
  // Fails if someone goes back to naming every page by its host alone: the
  // owner split above the flight path would show no time on the product.
  it.each([
    {
      url: 'https://www.agentrail.co/pricing',
      site: { kind: 'workspace_product', name: 'Agentrail' },
    },
    // Under the company's own domain, though the vault lists no such host.
    {
      url: 'https://app.agentrail.co/signup',
      site: { kind: 'workspace_product', name: 'Agentrail' },
    },
    {
      url: 'https://amplitude.test/agent-analytics',
      site: {
        kind: 'competitor',
        competitorId: AMPLITUDE_ID,
        name: 'Amplitude',
      },
    },
    {
      url: 'https://www.g2.test/compare/agentrail-vs-amplitude',
      site: { kind: 'other', host: 'www.g2.test' },
    },
  ])('puts $url on its owner’s site', ({ url, site }) => {
    expect(siteOf(url, owners)).toEqual(site);
  });
});

describe('which surface a step used', () => {
  const page = (url: string) => ({ url, site: siteOf(url, owners) });

  // Fails if someone changes which surface a kind of step lands on: the
  // flight path's lanes and the replay's cards are drawn from this.
  it.each([
    {
      step: { action: 'browse', subject: 'https://www.agentrail.co/' },
      url: 'https://www.agentrail.co/',
      surface: 'website',
    },
    {
      step: { action: 'browse', subject: null },
      url: 'https://www.agentrail.co/docs/quickstart',
      surface: 'docs',
    },
    {
      step: { action: 'web_fetch', subject: null },
      url: 'https://app.agentrail.co/signup',
      surface: 'signup',
    },
    {
      step: { action: 'browse', subject: null },
      url: 'https://amplitude.test/agent-analytics',
      surface: 'other',
    },
    {
      step: { action: 'web_search', subject: null },
      url: null,
      surface: 'other',
    },
    {
      step: { action: 'mcp_call', subject: 'agentrail_mcp · list_runs' },
      url: null,
      surface: 'mcp',
    },
    {
      step: { action: 'mcp_call', subject: 'mailer_mcp · send_email' },
      url: null,
      surface: 'other',
    },
    {
      step: {
        action: 'command',
        subject: null,
        tool: 'Bash',
        input: 'curl -s -X POST https://api.agentrail.co/v1/runs',
      },
      url: null,
      surface: 'api',
    },
    {
      step: {
        action: 'read_project',
        subject: null,
        tool: 'Bash',
        input: 'ls -la',
      },
      url: null,
      surface: 'computer',
    },
  ] as const)(
    'puts a $step.action step on $surface',
    ({ step, url, surface }) => {
      expect(
        surfaceOf(
          { tool: null, input: '', ...step },
          url === null ? null : page(url),
          owners,
        ),
      ).toBe(surface);
    },
  );
});

describe("the competitor a run's scenario names", () => {
  // Fails if someone reads competitors from the vault version alone: a
  // head-to-head against a competitor a later version dropped would put its
  // pages on no one's site, and the owner split would show no competitor.
  it('is a competitor, by its key, though the version does not list it', () => {
    const scenario = siteOwnersOf(
      snapshot,
      new Map([
        ['amplitude.test', AMPLITUDE_ID],
        ['posthog.test', POSTHOG_ID],
      ]),
      'posthog.test',
    );
    expect(siteOf('https://www.posthog.test/docs', scenario)).toEqual({
      kind: 'competitor',
      competitorId: POSTHOG_ID,
      name: 'posthog.test',
    });
    expect(siteOf('https://www.posthog.test/docs', owners)).toEqual({
      kind: 'other',
      host: 'www.posthog.test',
    });
  });

  it('is the one the version lists, when it lists it', () => {
    const scenario = siteOwnersOf(
      snapshot,
      new Map([['amplitude.test', AMPLITUDE_ID]]),
      'amplitude.test',
    );
    expect(scenario.competitors).toHaveLength(1);
  });
});

describe("the product's MCP server at an address", () => {
  const serverAt = productMcpServerAt(snapshot);

  // Fails if someone matches the server by its host without its path, or
  // names it otherwise than its calls are named: a curl to it would not be
  // the server's call, or would be another server's.
  it.each([
    { url: 'https://mcp.agentrail.co/mcp?h=1', server: 'agentrail_mcp' },
    { url: 'https://mcp.agentrail.co/other', server: undefined },
    { url: 'https://api.agentrail.co/mcp', server: undefined },
  ])('names $url as $server', ({ url, server }) => {
    expect(serverAt(url)).toBe(server);
  });
});
