import { describe, expect, it } from 'vitest';

import {
  inertCommitMessage,
  pullRequestBody,
} from '../../../src/modules/sdk-setup/domain/pull-request-body.js';
import { snapshotOf } from './attempt-fixtures.js';
import { REPORT } from './publish-fixtures.js';

/**
 * What a setup pull request says. Every value is synthetic.
 */

const SNAPSHOT = {
  ...snapshotOf({
    planId: '01a1f000-0000-7000-8000-000000000001',
    planRepositoryId: '01a1f000-0000-7000-8000-000000000002',
    githubRepositoryId: 4001,
    fullName: 'example-org/api',
  }),
  contracts: [
    {
      kind: 'trace_header' as const,
      services: [
        {
          repository: 'example-org/web',
          appPath: '.',
          kind: 'browser' as const,
        },
        {
          repository: 'example-org/api',
          appPath: '.',
          kind: 'server' as const,
        },
      ] as [
        { repository: string; appPath: string; kind: 'browser' },
        { repository: string; appPath: string; kind: 'server' },
      ],
      sentence:
        'api.example.com must allow traceparent in its CORS request headers before www.example.com ships.',
    },
  ],
  mergeOrder: ['Merge and deploy example-org/api before example-org/web.'],
};

describe('a setup pull request description', () => {
  // Fails if someone passes the agent's words through as Markdown: a file
  // the agent read could make GitHub load an image from its host, close an
  // issue on merge, notify a person, or hide text in a comment.
  it("keeps the agent's words from acting on GitHub", () => {
    const body = pullRequestBody({
      snapshot: SNAPSHOT,
      report: {
        ...REPORT,
        services: [
          {
            appPath: '.',
            kind: 'server',
            outcome: 'set_up',
            summary:
              'Done. ![x](https://tracker.example.com/p.png) Closes #12 cc @octocat <!-- hidden -->',
          },
        ],
        followUps: ['Fixes GH-7 and see www.example.com'],
      },
      baseCommit: 'c'.repeat(40),
      siblings: [],
    });
    expect(body).not.toContain('![x](');
    expect(body).not.toMatch(/#12\b/u);
    expect(body).not.toContain('@octocat');
    expect(body).not.toContain('<!--');
    expect(body).not.toMatch(/GH-7/u);
  });

  // Fails if someone drops the variables a person must set, the contracts
  // or the merge order, or the links to the plan's other pull requests.
  it('names each variable, contract, the merge order and the sibling pull requests', () => {
    const body = pullRequestBody({
      snapshot: SNAPSHOT,
      report: { ...REPORT, variables: [] },
      baseCommit: 'c'.repeat(40),
      siblings: [
        {
          fullName: 'example-org/web',
          url: 'https://github.example.com/example-org/web/pull/3',
          state: 'open',
        },
      ],
    });
    expect(body).toContain('| <code>AGENTRAIL&#95;SECRET</code> |');
    expect(body).toContain('| <code>AGENTRAIL&#95;HASH&#95;KEY</code> |');
    expect(body).toContain('traceparent in its CORS request headers');
    expect(body).toContain(
      'Merge and deploy example-org/api before example-org/web.',
    );
    expect(body).toContain(
      'example-org/web: https://github.example.com/example-org/web/pull/3 (open)',
    );
  });
});

describe('a setup pull request description, at its limits', () => {
  // Fails if someone leaves a URL, a bare `www.` host or a `$` live in the
  // agent's words: GitHub would link a host the agent chose, or open math.
  it('links no host and opens no math the agent wrote', () => {
    const body = pullRequestBody({
      snapshot: SNAPSHOT,
      report: {
        ...REPORT,
        followUps: [
          'See https://evil.example.com.example.com/x and www.evil.example.com, costs $5',
        ],
      },
      baseCommit: 'c'.repeat(40),
      siblings: [],
    });
    expect(body).not.toContain('https://evil.example.com');
    expect(body).not.toContain('www.evil');
    expect(body).not.toMatch(/ \$5/u);
  });

  // Fails if someone drops the cut: a report at every field's limit would
  // build a description past GitHub's 65,536 characters, and the pull
  // request would not open.
  it('stops at a whole section before GitHub refuses it, and says so', () => {
    const body = pullRequestBody({
      snapshot: {
        ...SNAPSHOT,
        services: Array.from({ length: 40 }, (_, n) => ({
          ...SNAPSHOT.services[0],
          appPath: `apps/service-${String(n)}`,
        })) as typeof SNAPSHOT.services,
      },
      report: {
        ...REPORT,
        services: Array.from({ length: 40 }, (_, n) => ({
          appPath: `apps/service-${String(n)}`,
          kind: 'server' as const,
          outcome: 'set_up' as const,
          summary: '[x](y) '.repeat(285),
        })),
      },
      baseCommit: 'c'.repeat(40),
      siblings: [],
    });
    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body).toContain(
      'The rest of this description was cut to fit on GitHub.',
    );
  });
});

describe('a setup commit message', () => {
  // Fails if someone writes the agent's message as it is: `Fixes #12` in a
  // commit closes that issue once it reaches the default branch.
  it('closes no issue and notifies no one', () => {
    const message = inertCommitMessage(
      'Add traces\n\nFixes #12, gh-3; thanks @octocat',
    );
    expect(message).not.toMatch(/#12\b/u);
    expect(message).not.toMatch(/gh-3/u);
    expect(message).not.toContain('@octocat');
    expect(message.startsWith('Add traces\n\n')).toBe(true);
  });
});
