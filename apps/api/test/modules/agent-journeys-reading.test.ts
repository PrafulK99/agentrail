import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { journeyRecordSchema } from '../../src/modules/agent-journeys/journey-record.js';
import { readJourney } from '../../src/modules/agent-journeys/journey-reading.js';

/**
 * What a journey shows, read from records the production recorder captured
 * in real sandboxes (fixtures/agent-journeys/README.md). Each row is one
 * step as the page would show it: what was asked, how it was found, how it
 * ended, the format and kinds, and every status the network saw.
 */

const record = (name: string) =>
  journeyRecordSchema.parse(
    JSON.parse(
      readFileSync(
        new URL(`../fixtures/agent-journeys/${name}.json`, import.meta.url),
        'utf8',
      ),
    ),
  );

const shown = (name: string, domain: string) => {
  const reading = readJourney(record(name), domain);
  return {
    steps: reading.steps.map((step) =>
      step.kind === 'search'
        ? `search "${step.query}" ${String(step.results.length)} results`
        : [
            step.url,
            step.found,
            step.outcome,
            step.format ?? '-',
            step.kinds.join('+') || '-',
            step.hops.map((hop) => String(hop.status)).join('>') || '-',
          ].join(' | '),
    ),
    facts: reading.facts,
    answered: reading.ended?.answered,
    agent: `${reading.agentVersion ?? '?'} ${reading.model ?? '?'}`,
  };
};

describe('reading a journey', () => {
  it('follows a redirect on the same host, and finds pages in a search', () => {
    expect(shown('calcom-api-docs', 'cal.test')).toStrictEqual({
      steps: [
        'search "cal.test API documentation authentication" 10 results',
        'https://cal.test/docs/api-reference/v2 | search_result | loaded | markdown | docs | 307>200',
        'https://cal.test/docs/api-reference/v2/introduction.md | search_result | loaded | markdown | docs | 200',
      ],
      facts: {
        openedOwnSite: true,
        pageKinds: ['docs'],
        firstFailedStep: null,
      },
      answered: true,
      agent: '2.1.283 claude-haiku-4-5-20251001',
    });
  });

  it('counts an address the agent wrote in the same turn as typed', () => {
    expect(shown('instantly-api-docs', 'instantly.test').steps).toStrictEqual([
      'search "Instantly instantly.test API documentation authentication" 10 results',
      'https://developer.instantly.test/getting-started/authorization.md | search_result | loaded | markdown | docs | 200',
      'https://developer.instantly.test | typed | loaded | markdown | docs | 200',
    ]);
  });

  it('shows a journey that never opened the company site as such', () => {
    expect(shown('payflow-understand', 'payflow.example')).toMatchObject({
      steps: [
        'search "Payflow company what does it do who is it for" 10 results',
      ],
      facts: { openedOwnSite: false, pageKinds: [], firstFailedStep: null },
      answered: true,
    });
  });

  it('hands back a redirect to another host, fails a 404, and finds linked pages', () => {
    expect(shown('edge-cases', 'mailer.test')).toStrictEqual({
      steps: [
        'https://developer.cal.test | typed | sent_elsewhere | - | - | 308',
        'https://mailer.test/vs | typed | failed | - | - | 404',
        'https://mailer.test | task | loaded | markdown | homepage | 200',
        'https://cal.test/docs | page_link | loaded | markdown | - | 307>200',
        'https://mailer.test/pricing | page_link | loaded | markdown | pricing | 200',
      ],
      facts: {
        openedOwnSite: true,
        pageKinds: ['homepage', 'pricing'],
        firstFailedStep: 1,
      },
      answered: true,
      agent: '2.1.283 claude-haiku-4-5-20251001',
    });
  });

  // Fails if someone compares hosts with their port again: the same record
  // with the pricing page served on mailer.test:8443 is still the company's
  // own site, so it is still a pricing page (one site, two spellings).
  it('reads a page on its own site whatever port served it', () => {
    const text = readFileSync(
      new URL('../fixtures/agent-journeys/edge-cases.json', import.meta.url),
      'utf8',
    ).replaceAll(
      'https://mailer.test/pricing',
      'https://mailer.test:8443/pricing',
    );
    const reading = readJourney(
      journeyRecordSchema.parse(JSON.parse(text)),
      'mailer.test',
    );
    expect(reading.facts.pageKinds).toEqual(['homepage', 'pricing']);
  });

  // Fails if someone reads a page the site never answered (no DNS record,
  // a refused connection) as still pending once the tool has returned.
  it('fails a page whose host could not be reached', () => {
    expect(shown('unreachable-host', 'mailer.test')).toMatchObject({
      steps: [
        'https://docs.journey-lab-host-that-does-not-exist.test | typed | failed | - | - | null',
        'https://mailer.test/vs | typed | failed | - | - | 404',
      ],
      facts: { openedOwnSite: false, pageKinds: [], firstFailedStep: 0 },
    });
  });
});
