import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it, vi } from 'vitest';

import { createAuthEventService } from '../../src/modules/auth-events/index.js';
import { createJourneySends } from '../../src/plugins/journey-recorder.js';
import type { VerifiedExternalAuthEvent } from '../../src/ports/external-auth.js';

const registered: VerifiedExternalAuthEvent = {
  externalEventId: 'event_registered',
  eventType: 'agent.registration.created',
  createdAt: new Date('2026-11-02T00:30:00.000Z'),
  resource: {
    resourceType: 'agent_registration',
    externalAuthId: 'registration_1',
    updatedAt: new Date('2026-11-02T00:30:00.000Z'),
  },
};

function serviceWith(recordAuth: () => Promise<void>) {
  const reported: Error[] = [];
  const sends = createJourneySends((error) => {
    reported.push(error);
  });
  const publish = vi.fn(() => Promise.resolve({ acceptedEventId: 'accepted' }));
  const service = createAuthEventService({
    database: {} as DatabaseRuntime['db'],
    externalAuth: { verifyWebhook: () => Promise.resolve(registered) },
    publisher: { publish },
    recordJourneyStep: (step) => {
      sends.send(() => {
        expect(step.kind).toBe('agent.registration');
        return recordAuth();
      });
    },
  });
  return { service, sends, reported, publish };
}

describe('recording an auth event as a journey step', () => {
  // Fails if someone lets a recording that failed reach the webhook: WorkOS
  // would see an error for an event the API had already taken, and send it
  // again, or stops reporting it, so the journeys lose steps with no sign.
  it('never fails the webhook, and reports what failed', async () => {
    const { service, sends, reported, publish } = serviceWith(() =>
      Promise.reject(new TypeError('the collector client broke')),
    );

    await expect(
      service.receiveWebhook({
        payload: new Uint8Array(),
        signature: 'signed',
      }),
    ).resolves.toEqual({ acknowledged: true, ignored: false });
    await sends.drained();

    expect(publish).toHaveBeenCalledOnce();
    expect(reported).toEqual([
      expect.objectContaining({
        name: 'JourneyRecordingFailedError',
        cause: expect.objectContaining({
          message: 'the collector client broke',
        }) as unknown,
      }),
    ]);
  });
});
