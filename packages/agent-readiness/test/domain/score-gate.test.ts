import { expect, it } from 'vitest';
import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import { scoreScan } from '../../src/index.js';
import { noLookups } from '../support/lookups.js';
import { readFixture } from '../support/read-fixture.js';
import { siteFacts } from '../support/site-facts.js';

const GATE = ['agent-crawler-reachability', 'bot-detection', 'content-no-js'];

const scored = (bundle: CaptureBundle) => {
  const result = scoreScan({
    bundle,
    siteFacts: siteFacts(),
    checkAnswers: null,
    lookups: noLookups(),
  });
  return {
    score: result.score,
    gate: Object.fromEntries(
      result.checks
        .filter((c) => GATE.includes(c.id))
        .map((c) => [c.id, c.status]),
    ),
  };
};

/** The entry page asked again as an AI agent, and refused. */
function refusedAs(bundle: CaptureBundle, userAgent: string): Observation {
  const entry = bundle.observations.find(
    (o) => o.requestedUrl === 'https://example.com/',
  );
  if (entry?.kind !== 'http') throw new Error('the fixture has an entry page');
  return {
    ...entry,
    id: `agent:${userAgent}`,
    request: {
      ...entry.request,
      headers: [
        { name: 'accept', value: 'text/html' },
        { name: 'user-agent', value: userAgent },
      ],
    },
    response: { status: 403, headers: [], text: 'Forbidden' },
  };
}

// Fails if someone scores a scan that never asked as an AI agent (the probe's
// honest default User-Agent) as if the agents had been refused: a missing
// agent read counted as blocked fails bot-detection and
// agent-crawler-reachability and caps the score at 59 for a site no agent
// was ever turned away from. content-no-js does not depend on who asked and
// still caps.
it('caps a scan by the agent checks only when it asked as the agents', () => {
  const honest = readFixture('foundations/complete');
  const asked = scored(honest);
  expect(asked.gate['bot-detection']).not.toBe('failed');
  expect(asked.gate['agent-crawler-reachability']).not.toBe('failed');
  expect(asked.score).toBeGreaterThan(59);

  const emulated: CaptureBundle = {
    ...honest,
    observations: [
      ...honest.observations,
      ...[
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
        'Mozilla/5.0 (compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot)',
        'Claude-User',
        'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
      ].map((userAgent) => refusedAs(honest, userAgent)),
    ],
  };
  const refused = scored(emulated);
  expect(refused.gate['bot-detection']).toBe('failed');
  expect(refused.gate['agent-crawler-reachability']).toBe('failed');
  expect(refused.score).toBeLessThanOrEqual(59);

  const jsOnly = scored(readFixture('foundations/js-only'));
  expect(jsOnly.gate['content-no-js']).toBe('failed');
  expect(jsOnly.score).toBeLessThanOrEqual(59);
});
