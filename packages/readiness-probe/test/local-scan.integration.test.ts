import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { scoreScan, unansweredLookups } from '@agentrail/agent-readiness';
import {
  READINESS_SITE_FACTS,
  type ReadinessSiteFacts,
} from '@agentrail/readiness-contracts';
import { collectSite } from '../src/collect.js';
import { guardedNetwork } from '../src/network.js';
import { localUrlPolicy } from '../src/url-policy.js';
import { HONEST_AGENT_NAME, PROBE_VERSION } from '../src/user-agents.js';

// An HTTP-only scan loads no browser: were playwright-core imported anywhere
// on its path, this mock would throw and the scan with it.
vi.mock('playwright-core', () => {
  throw new Error('an HTTP-only scan loaded playwright-core');
});

const HOME = `<!doctype html><html lang="en"><head><title>Example shop</title>
<meta name="description" content="A small shop that sells example goods to people and agents."></head>
<body><header><nav><a href="/about">About</a> <a href="/pricing">Pricing</a></nav></header>
<main><h1>Example shop</h1><p>${'We sell example goods, shipped anywhere. '.repeat(20)}</p></main>
</body></html>`;

let server: Server;
let origin: string;
const userAgents: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    userAgents.push(request.headers['user-agent'] ?? '');
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(HOME);
    } else if (path === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('User-agent: *\nAllow: /\n');
    } else if (path === '/llms.txt') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('# Example shop\n\n> Example goods.\n\n- [About](/about)\n');
    } else {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** A local scan asks no model: every site fact is left undecided. */
const undecided: ReadinessSiteFacts = {
  version: 1,
  facts: Object.fromEntries(
    READINESS_SITE_FACTS.map((fact) => [
      fact,
      { status: 'undecided', cause: 'not asked', agentsRefused: false },
    ]),
  ) as ReadinessSiteFacts['facts'],
};

// Fails if someone makes a local scan send an agent's User-Agent by default,
// refuses a dev server on its own port, loads Chrome for an HTTP-only scan,
// or lets the checks it never asked as an agent cost it points.
it('scans a server on 127.0.0.1 over HTTP alone, naming itself, and scores it', async () => {
  const policy = localUrlPolicy({ primaryTarget: `${origin}/` });
  const { bundle, coverage } = await collectSite({
    surfaces: [{ id: 'website', kind: 'website', url: `${origin}/` }],
    deadlineAt: Date.now() + 60_000,
    network: guardedNetwork(policy),
    urlPolicy: policy,
  });
  expect(coverage).toBe('done');

  // Every request the server saw named the probe; none asked as an agent.
  const honest = `${HONEST_AGENT_NAME}/${PROBE_VERSION} (+https://www.agentrail.co/docs/guides/agent-readiness)`;
  expect(userAgents.length).toBeGreaterThan(3);
  expect(new Set(userAgents)).toEqual(new Set([honest]));
  const home = bundle.observations.find(
    (o) => o.kind === 'http' && o.requestedUrl === `${origin}/`,
  );
  expect(home).toMatchObject({ state: 'complete', response: { status: 200 } });

  const result = scoreScan({
    bundle,
    siteFacts: undecided,
    checkAnswers: null,
    lookups: unansweredLookups(
      { domain: '127.0.0.1', brand: 'example' },
      'not looked up: scanned on this machine',
    ),
  });
  expect(result.score).toEqual(expect.any(Number));
  // The checks that judge how a site treats named agents had no agent read:
  // neither counts nor caps.
  const agentChecks = result.checks.filter((c) =>
    ['bot-detection', 'agent-crawler-reachability'].includes(c.id),
  );
  expect(agentChecks).toHaveLength(2);
  for (const check of agentChecks) expect(check.status).not.toBe('failed');
});
