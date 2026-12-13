import { describe, expect, it } from 'vitest';

import { attemptRequested } from '../../../src/modules/brand-vaults/attempts/attempt-events.js';
import { gettingInKind } from '../../../src/modules/brand-vaults/attempts/getting-in-task.js';
import type { SimulationInbox } from '../../../src/ports/simulation-inbox.js';
import { T0, withHarness } from '../../support/brand-attempts.js';

/**
 * Patchy runs a beta waitlist: our sign-up was refused, and the Admin then
 * pressed "I've sent the invite" (access LLD D2 line 4, §8.3). The attempt
 * service starts the next attempt with the invoke getting in sent; the
 * sandbox's task must read the invitation from the mail, not look for the
 * sign-up form again. The sandbox is the recording fake.
 */

const inbox: SimulationInbox = {
  addressOf: (id) => `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
  messagesSince: () => Promise.resolve([]),
  newestMessage: () => Promise.reject(new Error('not read here')),
  deleteMessages: () => Promise.resolve(),
};

describe('getting in after "I\'ve sent the invite"', () => {
  // Fails if someone drops the reason anywhere between the invoke and the
  // task: the service's start, the kind's build, or the ladder (the agent
  // would sign up on the website again, Patchy's waitlist twice).
  it('starts the sign-up agent told an invitation was sent', async () => {
    await withHarness(
      async ({ attempts, scope, database, fake }) => {
        const owned = { org_id: scope.orgId, workspace_id: scope.workspaceId };
        await database
          .insertInto('brand_attempts')
          .values({
            ...owned,
            kind: 'getting_in',
            surface: 'website',
            started_at: new Date(T0.getTime() - 10 * 60_000),
            ended_at: new Date(T0.getTime() - 5 * 60_000),
            result: 'stopped',
            stopped_by: 'Join the waitlist',
            report: {
              agent: {
                result: 'stopped',
                mode: null,
                stoppedReason: 'invite_or_waitlist',
                notMadeReason: null,
                stoppedBy: 'Join the waitlist',
                signedIn: null,
                signUpUrl: 'https://accounts.patchyhq.test/waitlist',
                signInUrl: null,
                method: null,
                steps: [],
                leftBehind: [],
                waitUntil: null,
              },
            },
            model: 'anthropic:claude-sonnet-5-5',
          })
          .execute();
        const opened = await attempts.open(
          scope,
          {
            kind: 'getting_in',
            role: 'signUpAgent',
            productKey: null,
            capabilityKey: null,
            surface: 'website',
          },
          'opener-run',
        );
        if (opened.kind !== 'opened') throw new Error('the attempt was held');

        await attempts.start(
          scope,
          opened.attemptId,
          attemptRequested({
            ...scope,
            attemptId: opened.attemptId,
            parentRunId: 'run-1',
            gettingIn: { reason: 'invite_sent', canSignUp: true },
          }),
        );

        const prompt = fake.starts.at(-1)?.input.prompt;
        expect(prompt).toContain('<invitation_sent>true</invitation_sent>');
        expect(prompt).toContain('<mail_waiting>false</mail_waiting>');
      },
      {
        gettingIn: (database) =>
          gettingInKind({
            database,
            tokenKey: Buffer.alloc(32, 7),
            inbox,
            now: () => T0,
          }),
      },
    );
  }, 120_000);
});
