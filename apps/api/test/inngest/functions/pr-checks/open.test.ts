import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { createPrCheckOpenFunction } from '../../../../src/inngest/functions/pr-checks/open.js';
import {
  PR_CHANGED,
  type PrChangedData,
  type PrCheckService,
} from '../../../../src/modules/pr-checks/index.js';

/**
 * `pr-check-open` for an installation that does not grant Checks write (as
 * the hosted app does today): mailer-node
 * #1193 opened ready.
 */

const data: PrChangedData = {
  schemaVersion: 1,
  orgId: '01900000-0000-7000-8000-0000000000a0',
  workspaceId: '01900000-0000-7000-8000-0000000000b0',
  installationId: '61234567',
  prKey: '61234567-650221443-1193',
  repository: {
    id: 650221443,
    owner: 'mailer',
    name: 'mailer-node',
    fullName: 'mailer/mailer-node',
    defaultBranch: 'canary',
  },
  trigger: 'pull_request',
  action: 'opened',
  pullRequest: {
    number: 1193,
    headSha: '1e4377d0000000000000000000000000000000aa',
    baseRef: 'canary',
    title: 'feat(domains): add forge activation methods',
  },
};

describe('a PR check where the installation does not grant Checks write', () => {
  // Fails if someone lets the run go on to find its target or write a
  // check run after the open ended for want of Checks write (GitHub's 403
  // would reach Sentry on every pull request), or drops the log line, so
  // an installation whose PR checks never act leaves no trace.
  it('ends after the open step, writing nothing, with one info line', async () => {
    const info = vi.fn();
    const inngest = new Inngest({
      id: 'pr-check-test',
      logger: { info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    });
    const checks: Partial<PrCheckService> = {
      open: vi.fn(() =>
        Promise.resolve({ kind: 'checks_not_granted' as const }),
      ),
      target: vi.fn(() => Promise.reject(new Error('not called'))),
      createCheckRun: vi.fn(() => Promise.reject(new Error('not called'))),
    };
    const engine = new InngestTestEngine({
      function: createPrCheckOpenFunction(inngest, checks as PrCheckService),
      events: [{ name: PR_CHANGED, data }],
    });

    const { result } = await engine.execute();

    expect(result).toEqual({ kind: 'checks_not_granted' });
    expect(checks.target).not.toHaveBeenCalled();
    expect(checks.createCheckRun).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      { installationId: '61234567', repositoryId: 650221443, prNumber: 1193 },
      'PR check not opened: the GitHub installation does not grant Checks write',
    );
  });
});
