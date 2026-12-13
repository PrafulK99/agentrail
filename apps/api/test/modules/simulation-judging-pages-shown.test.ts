import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildSnapshot } from '../../src/modules/brand-vaults/snapshot.js';
import { judgedEvents } from '../../src/modules/simulation-judging/judged-events.js';
import { recordFromParts } from '../../src/modules/simulation-judging/record-steps.js';
import { vaultFact, vaultFactId } from '../support/brand-vault-snapshots.js';

// The JobBoard website run of checkpoint 5 (scheduled run 01a1fe97,
// 2026-11-21): Claude Code opened jobboard.test and /gigs through the
// Playwright MCP server, and read the gig list from the page.
const stream = readFileSync(
  fileURLToPath(
    new URL(
      '../fixtures/brand-discovery/scheduled-runs/jobboard-web-find/stream.jsonl',
      import.meta.url,
    ),
  ),
  'utf8',
);
const record = recordFromParts({
  agent: 'claude-code',
  startedAt: new Date('2026-11-21T14:51:40Z'),
  stream,
  network: null,
  stateRead: null,
  files: null,
  filesBefore: null,
  simulatedUser: [],
  browserPages: null,
  browserCommands: null,
  networkComplete: true,
  browserAddress: null,
  codexSessions: [],
});

/**
 * The vault with jobboard.test the workspace's own site (JobBoard's first
 * fill), or a competitor's (Agentrail's workspace naming JobBoard as one).
 * Synthetic: only the facts the host check reads.
 */
function vault(siteOwner: 'company' | 'competitor') {
  const site = { kind: 'website', key: 'jobboard.test' } as const;
  const company =
    siteOwner === 'company'
      ? ({ kind: 'company', key: 'jobboard.test' } as const)
      : ({ kind: 'company', key: 'agentrail.co' } as const);
  const competitor = { kind: 'competitor', key: 'jobboard.test' } as const;
  const owner = siteOwner === 'company' ? company : competitor;
  return buildSnapshot({
    workspaceId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c30',
    versionId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c31',
    entities: [
      company,
      ...(siteOwner === 'company' ? [] : [competitor]),
      site,
    ].map((entity, index) => ({ id: vaultFactId(0xc00 + index), ...entity })),
    facts: [
      vaultFact(vaultFactId(0xc10), owner, 'name', { text: 'JobBoard' }),
      vaultFact(vaultFactId(0xc11), site, 'belongs_to', {}, owner),
      vaultFact(vaultFactId(0xc12), site, 'host', { host: 'jobboard.test' }),
    ],
  });
}

describe('what a browser page showed', () => {
  // Fails if someone stops reading the browser's own page snapshots: the
  // done judgement would see only the start of each page's HTML again, and
  // a job done by reading a page would read "cannot tell".
  it('keeps the gig list the /gigs page showed, without refs or link targets', () => {
    const gigs = record.pagesShown.find(
      ({ url, text }) => url === 'https://jobboard.test/gigs' && text !== '',
    );
    expect(gigs).toMatchObject({ seq: 21, title: 'Open gigs | JobBoard' });
    expect(gigs?.text).toContain('41 open gigs right now');
    expect(gigs?.text).toContain(
      'Migrate a CLI tool from JavaScript to TypeScript | $320',
    );
    expect(gigs?.text).not.toMatch(/\[ref=|\/url:/);
    // A tag chip's one word (`generic [ref=f1e25]: testing`) is page text.
    expect(gigs?.text).toContain(
      '$1 | agentrail-01a1fe74 · 2026-11-21 | testing',
    );
  });

  // Fails if someone drops the host check: a page of another company's site
  // could show the job done for this workspace.
  it.each([
    ['the workspace’s own site', 'company', 4],
    ['a competitor’s site', 'competitor', 0],
  ] as const)('gives the judge the pages of %s only', (_name, owner, pages) => {
    expect(
      judgedEvents(record, vault(owner)).filter(({ text }) =>
        text.startsWith('page '),
      ),
    ).toHaveLength(pages);
  });

  // Fails if someone writes a page's full address into its line: a query
  // can hold a token, and a cited line is stored as the run's evidence.
  it('names a page by host and path, never its query', () => {
    const withToken = {
      ...record,
      pagesShown: [
        {
          seq: 21,
          url: 'https://jobboard.test/verify?token=abc123',
          title: 'Verified | JobBoard',
          text: 'Your email is verified',
        },
      ],
    };
    const [line] = judgedEvents(withToken, vault('company'))
      .filter(({ text }) => text.startsWith('page '))
      .map(({ text }) => text);
    expect(line).toBe(
      'page jobboard.test/verify "Verified | JobBoard" -> shown Your email is verified',
    );
  });
});

// One real scheduled run per client of the same ask (argus-d1, 2026-11-21),
// each cut after the /gigs page: the browser's calls are Playwright MCP's,
// written in each client's own form.
function clientRecord(agent: string) {
  return recordFromParts({
    agent,
    startedAt: new Date('2026-11-21T16:20:00Z'),
    stream: readFileSync(
      fileURLToPath(
        new URL(
          `../fixtures/brand-discovery/scheduled-runs/jobboard-web-find-${agent}/stream.jsonl`,
          import.meta.url,
        ),
      ),
      'utf8',
    ),
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    networkComplete: true,
    browserAddress: null,
    codexSessions: [],
  });
}

describe("every client's browser", () => {
  // Fails if someone drops a client's reader: its browser and MCP calls
  // would be invisible to judging and the workflow writer, and every page
  // job of that client would read "cannot tell".
  it.each(['codex', 'grok-build', 'opencode', 'pi'])(
    '%s: the calls are Playwright MCP calls, and the gig list is a page shown',
    (agent) => {
      const record = clientRecord(agent);
      expect(
        record.steps.filter(
          (step) =>
            step.kind === 'mcp_call' &&
            step.server === 'playwright' &&
            step.tool === 'browser_navigate',
        ).length,
      ).toBeGreaterThan(0);
      expect(
        record.pagesShown.some(
          ({ url, text }) =>
            new URL(url).pathname === '/gigs' &&
            text.includes('41 open gigs right now'),
        ),
      ).toBe(true);
    },
  );

  // Fails if someone reads Cursor's MCP calls as nothing, or invents a page
  // from a call whose stream holds no result text.
  it('cursor: the calls are Playwright MCP calls, and no page is read', () => {
    const record = clientRecord('cursor');
    expect(
      record.steps.some(
        (step) =>
          step.kind === 'mcp_call' &&
          step.server === 'playwright' &&
          step.tool === 'browser_navigate' &&
          step.succeeded === true,
      ),
    ).toBe(true);
    expect(record.pagesShown).toEqual([]);
  });
});
