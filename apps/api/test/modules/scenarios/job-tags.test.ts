import type { WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { jobTagSlugs } from '../../../src/modules/scenarios/job-tags.js';

type Step = WorkflowContent['steps'][number];
type Match = Step['alternatives'][number]['match'];

const install: Match = {
  kind: 'package_install',
  registry: 'npm',
  package: 'mailer',
};
const send: Match = {
  kind: 'request',
  method: 'POST',
  host: 'api.mailer.test',
  path: '/emails',
};

function contentOf(steps: readonly (readonly Match[])[]): WorkflowContent {
  return {
    // Version 1 content as the reader returns it.
    schemaVersion: 2,
    job: null,
    writtenFrom: null,
    steps: steps.map((matches, index) => ({
      key: `step-${index}`,
      title: `Step ${index}`,
      cites: ['01a1e7c7-3fc3-7381-a2b5-c572c9b9a84d'],
      alternatives: matches.map((match, at) => ({
        key: `step-${index}-${at}`,
        surface: 'api',
        match,
      })),
    })),
    results: [],
    claimKeys: [],
    seed: [],
  };
}

describe('the seeded tags a job ask gets', () => {
  // Fails if someone makes one install step decide the Stage, or stops
  // counting a step whose package install is only one of its alternatives.
  it('is Installation only when more than half the steps install the product, Integration otherwise', () => {
    expect(jobTagSlugs(contentOf([[install], [send]]))).toEqual([
      'intent_implement',
      'stage_integration',
    ]);
    expect(
      jobTagSlugs(contentOf([[send, install], [install], [send]])),
    ).toEqual(['intent_implement', 'stage_installation']);
  });
});
