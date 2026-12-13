import type { VerifiedExternalAuthEvent } from '../../ports/external-auth.js';
import type { RecordedAuthEvent } from '../../ports/journey-recorder.js';

/**
 * The registration phases the journey engine has, by the WorkOS event that
 * begins each. WorkOS's other agent events (a claim attempted, a credential
 * issued, a token refreshed, an organization switched) name no phase, and a
 * refresh every hour would keep a registration's journey from ever settling.
 */
const REGISTRATION_PHASES: Partial<
  Record<
    VerifiedExternalAuthEvent['eventType'],
    Extract<RecordedAuthEvent, { kind: 'agent.registration' }>['phase']
  >
> = {
  'agent.registration.created': 'created',
  'agent.registration.claim.completed': 'claim_completed',
};

/**
 * The journey step a WorkOS event is, if it is one: a registration's
 * creation or claim, or a person's sign-in. That sign-in is the one auth
 * event a person's session gives: their requests are never recorded. An
 * operator signed in as someone is not that person, so it is no step.
 */
export function journeyStepOf(
  event: VerifiedExternalAuthEvent,
): RecordedAuthEvent | null {
  const { resource, externalEventId: id } = event;
  const at = event.createdAt.getTime();
  if (!('resourceType' in resource)) return null;
  if (resource.resourceType === 'agent_registration') {
    const phase = REGISTRATION_PHASES[event.eventType];
    return phase === undefined
      ? null
      : {
          kind: 'agent.registration',
          id,
          at,
          registration: resource.externalAuthId,
          phase,
          claimedBy: resource.externalUserId ?? null,
        };
  }
  if (event.eventType !== 'session.created' || resource.impersonator !== null)
    return null;
  return {
    kind: 'session.created',
    id,
    at,
    userId: resource.externalUserId,
    address: resource.ipAddress,
    userAgent: resource.userAgent,
  };
}
