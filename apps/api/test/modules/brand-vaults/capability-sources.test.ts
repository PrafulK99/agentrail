import { describe, expect, it } from 'vitest';

import type {
  CurrentFact,
  EntityRef,
} from '../../../src/modules/brand-vaults/research/candidate.js';
import { capabilitySourceUrls } from '../../../src/modules/brand-vaults/research/discover.js';

const CHECK_READINESS: EntityRef = {
  kind: 'capability',
  key: 'check-agent-readiness-of-a-site',
};
const COMPARE: EntityRef = {
  kind: 'capability',
  key: 'compare-companies-on-the-agent-readiness-leaderboard',
};

function step(
  id: string,
  entity: EntityRef,
  action: string,
  url: string,
): CurrentFact {
  return {
    id,
    entity,
    attribute: 'documented_step',
    value: {
      order: 1,
      kind: 'api_call',
      action,
      surface: 'HTTP API',
      needs_person: false,
    },
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [
      {
        origin: 'model',
        url,
        captureId: null,
        privateUrl: null,
        privateSha256: null,
        simulationRunId: null,
        attemptId: null,
        attemptScope: null,
        provider: null,
        confidence: null,
        excerpt: null,
      },
    ],
  };
}

describe('a failed known-good run’s seed', () => {
  // Agentrail's live facts on prod (2026-11-10): the job was drafted from
  // its documented steps alone, with no operation, and both steps cite the
  // agent-readiness llms.txt. Its two known_good_failed research runs read
  // nothing and ended in a second.
  const facts = [
    step(
      '00000000-0000-4000-8000-0000000000b1',
      CHECK_READINESS,
      'POST https://api.agentrail.co/v1/leaderboard/scans {"url": "..."}',
      'https://www.agentrail.co/agent-readiness/llms.txt',
    ),
    step(
      '00000000-0000-4000-8000-0000000000b2',
      CHECK_READINESS,
      'GET https://api.agentrail.co/v1/leaderboard/scans/{scanId}',
      'https://www.agentrail.co/agent-readiness/llms.txt',
    ),
    step(
      '00000000-0000-4000-8000-0000000000b3',
      COMPARE,
      'GET https://api.agentrail.co/v1/leaderboard',
      'https://www.agentrail.co/agent-readiness/checker',
    ),
  ];

  // Fails if someone seeds from operation facts only again: the steps
  // question is asked over the pages the job's steps cite, and with none
  // captured the run asks nothing and publishes nothing.
  it('captures the pages the job’s documented steps cite, and no other job’s', () => {
    expect(
      capabilitySourceUrls({ capabilityKey: CHECK_READINESS.key, facts }),
    ).toEqual([
      {
        url: 'https://www.agentrail.co/agent-readiness/llms.txt',
        kind: 'capability_source',
      },
    ]);
  });
});
