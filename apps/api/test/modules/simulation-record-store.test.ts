import { BlobStoreConfigurationError } from '@agentrail/blob-storage';
import { describe, expect, it } from 'vitest';

import { openSimulationRecordStore } from '../../src/modules/simulations/index.js';
import type { Telemetry } from '../../src/observability/reporter.js';

/**
 * A record store this process cannot use is a setting a person has to fix:
 * no retry will, so it is logged at `error` and reported, and the API starts
 * without it.
 */
describe('a simulation record store that cannot be opened', () => {
  // Fails if someone logs it at `warn` again, or stops reporting it.
  it.each([
    {
      setting: 'a relative folder',
      options: { recordRoot: 'records', recordStorageProfile: 'local' },
    },
    {
      setting: 'a bucket named without its region',
      options: {
        recordRoot: '/unused',
        recordStorageProfile: 'local',
        recordBucket: 'argus-records',
      },
    },
  ])('is logged at error and reported, for $setting', async ({ options }) => {
    const logged: { level: string; fields: unknown }[] = [];
    const reported: unknown[] = [];
    const telemetry: Telemetry = {
      captureException: (error) => {
        reported.push(error);
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    };

    const store = await openSimulationRecordStore(
      options,
      {
        error: (fields: unknown) => {
          logged.push({ level: 'error', fields });
        },
      },
      telemetry,
    );

    expect(store).toBeUndefined();
    expect(logged).toEqual([
      {
        level: 'error',
        fields: expect.objectContaining({
          err: expect.any(BlobStoreConfigurationError) as unknown,
        }) as unknown,
      },
    ]);
    expect(reported).toEqual([expect.any(BlobStoreConfigurationError)]);
  });
});
