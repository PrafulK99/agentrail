import {
  logSummarySchema,
  projectTelemetry,
  telemetryProjectionSchema,
  type StoredTelemetryLogSummary,
  type StoredTelemetrySpan,
  type TelemetryProjection,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import { InvariantViolationError } from '../../errors/index.js';

export {
  logSummarySchema,
  projectTelemetry,
  telemetryProjectionSchema,
  type StoredTelemetryLogSummary,
  type StoredTelemetrySpan,
  type TelemetryProjection,
};

/** Index once; splitting a run into many journeys must not rescan its records. */
export function telemetryByJourney(
  projection: TelemetryProjection,
  baseEvents: readonly LinkageEvent[],
  placements: ReadonlyMap<string, { readonly journeyId: string }>,
): Map<string, TelemetryProjection> {
  const byJourney = new Map<string, TelemetryProjection>();
  const byTrace = new Map<string, Set<TelemetryProjection>>();
  for (const event of projection.events) {
    const placement = placements.get(event.id);
    if (placement === undefined)
      throw new InvariantViolationError(
        'A telemetry projection event has no linked placement.',
      );
    const held = byJourney.get(placement.journeyId) ?? {
      schemaVersion: 1,
      events: [],
      logs: [],
      diagnostics: [],
    };
    held.events.push(event);
    byJourney.set(placement.journeyId, held);
  }
  const journeyOf = (eventId: string) => {
    const placement = placements.get(eventId);
    const journey =
      placement === undefined ? undefined : byJourney.get(placement.journeyId);
    if (journey === undefined)
      throw new InvariantViolationError(
        'A telemetry record has no linked journey.',
      );
    return journey;
  };
  for (const event of baseEvents) {
    if (event.span === null) continue;
    const journeys =
      byTrace.get(event.span.traceId) ?? new Set<TelemetryProjection>();
    journeys.add(journeyOf(event.id));
    byTrace.set(event.span.traceId, journeys);
  }
  for (const log of projection.logs) {
    journeyOf(log.eventId).logs.push(log);
  }
  for (const diagnostic of projection.diagnostics)
    for (const journey of byTrace.get(diagnostic.traceId) ?? [])
      journey.diagnostics.push(diagnostic);
  return byJourney;
}
