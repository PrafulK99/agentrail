import { describe, expect, it } from 'vitest';

import { loadAttemptRecord } from '../../../src/modules/brand-vaults/attempts/attempt-record.js';
import { RecordNotStoredError } from '../../../src/modules/simulation-judging/record-loading.js';
import { withHarness } from '../../support/brand-attempts.js';

/**
 * An attempt's record read in judging's shape. The reads of real records are
 * added with I1's three captured attempts (Mailer, AcmeBot, ShopCo); until then
 * this proves only what needs no record: an attempt that stored no stream
 * has no record, as a run that stored none has none.
 */

describe('loadAttemptRecord', () => {
  it('says an attempt that started and stored no stream has no record', async () => {
    await withHarness(async ({ attempts, scope, store, database }) => {
      const opened = await attempts.open(
        scope,
        {
          kind: 'job',
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: 'send-email',
          surface: 'api',
        },
        'opener-run',
      );
      if (opened.kind !== 'opened') throw new Error('held');
      await attempts.start(scope, opened.attemptId);
      await expect(
        loadAttemptRecord(
          {
            database,
            store,
            storageProfile: 'records',
          },
          scope,
          opened.attemptId,
        ),
      ).rejects.toBeInstanceOf(RecordNotStoredError);
    });
  });
});
