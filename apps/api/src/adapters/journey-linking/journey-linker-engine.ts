import {
  DEFAULT_LINKAGE_CONFIG,
  DuplicateSpanError,
  MixedTenantError,
  linkJourneys,
} from '@agentrail/journey-linker';

import {
  NO_BEHAVIOUR,
  type LinkingEngine,
  type LinkRefusal,
} from '../../ports/linking-engine.js';

/** The refusals the journey linker raises, by its errors' classes. */
function refusalOf(error: unknown): LinkRefusal | null {
  if (error instanceof MixedTenantError) return 'mixed-tenant';
  if (error instanceof DuplicateSpanError) return 'duplicate-span';
  return null;
}

/**
 * Core's engine: the journey linker (`@agentrail/journey-linker`),
 * which joins steps on explicit correlation keys alone (a trace and its
 * spans, a session, a served marker seen again, a registration). It reaches
 * no stored journey by time, so a run reopens only those sharing a key with
 * its new events; it reads no frames and no behaviour, so a journey's driver,
 * harness and model stay unknown. Linking is pure computation bounded by the
 * run's own event budget (`EVENTS_PER_RUN`), so it runs on the calling thread.
 */
export function createJourneyLinkingEngine(): LinkingEngine {
  return {
    config: DEFAULT_LINKAGE_CONFIG,
    emptyQuality: (tenant) => linkJourneys({ tenant, events: [] }).quality,
    reach: () => ({ journeys: () => [], witnesses: () => [] }),
    pageViewsOf: () => [],
    handoffCutsOf: () => new Map(),
    link: (request) => {
      try {
        const linkage = linkJourneys({
          tenant: request.tenant,
          events: request.events,
        });
        return Promise.resolve({
          kind: 'linked',
          linkage,
          drivers: [],
          behaviours: linkage.journeys.map((journey) => ({
            journeyId: journey.id,
            ...NO_BEHAVIOUR,
          })),
        });
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === null || !(error instanceof Error)) throw error;
        return Promise.resolve({
          kind: 'refused',
          refusal,
          detail: `${error.name}: ${error.message}`,
        });
      }
    },
    behaviourOf: () => NO_BEHAVIOUR,
    observedModel: () => null,
  };
}
