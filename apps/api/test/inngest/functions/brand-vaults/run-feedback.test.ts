import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import {
  createBrandVaultRunFeedbackFunction,
  UNLISTED_PRODUCT_CHOSEN,
} from '../../../../src/inngest/functions/brand-vaults/run-feedback.js';

const SCOPE = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};

describe('brand-vault-run-feedback', () => {
  // Fails if someone drops `citedHosts` between judging's event and the
  // research request: it is optional on both, so a lost field would read as
  // "no site cited" and several same-named competitors would get no credit.
  it('passes the cited sites on to research', async () => {
    const fn = createBrandVaultRunFeedbackFunction(
      new Inngest({
        id: 'brand-vault-run-feedback-test',
        logger: pino({ enabled: false }),
      }),
    );
    const { ctx, error } = await new InngestTestEngine({
      function: fn,
    }).execute({
      events: [
        {
          name: UNLISTED_PRODUCT_CHOSEN,
          data: {
            schemaVersion: 1,
            ...SCOPE,
            runId: '019a0000-0000-7000-8000-0000000000e1',
            versionId: '019a0000-0000-7000-8000-0000000000c1',
            name: 'AgentCheck',
            citedHosts: ['agentcheck-dev.test'],
          },
        },
      ],
      steps: [{ id: 'request-research', handler: () => ({ ids: ['e1'] }) }],
    });

    expect(error).toBeUndefined();
    const sent = ctx.step.sendEvent.mock.calls.map(
      (call) => call[1] as { name: string; data: Record<string, unknown> },
    );
    expect(sent.map(({ name }) => name)).toEqual([
      'brand-vault/research.requested',
    ]);
    expect(sent[0]?.data).toMatchObject({
      trigger: 'run_feedback',
      name: 'AgentCheck',
      citedHosts: ['agentcheck-dev.test'],
    });
  });
});
