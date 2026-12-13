import type { DatabaseExecutor } from '@agentrail/db';

import type { RawEventStore } from '../../ports/raw-event-store.js';
import * as linking from './postgres-linking.js';
import * as readers from './postgres-readers.js';

/**
 * The raw store as PostgreSQL holds it: the tables capture writes, read
 * through the executor it is made with, so a caller's transaction (a
 * linking run's repeatable-read snapshot) covers every read.
 */
export function createPostgresRawStore(
  executor: DatabaseExecutor,
): RawEventStore {
  return {
    callCounts: (scope, calls) => linking.callCounts(executor, scope, calls),
    eventsOfCalls: (scope, input) =>
      linking.eventsOfCalls(executor, scope, input),
    memberEvents: (scope, input) =>
      linking.memberEvents(executor, scope, input),
    witnessSteps: (scope, input) =>
      linking.witnessSteps(executor, scope, input),
    framedPagesOfCalls: (scope, input) =>
      linking.framedPagesOfCalls(executor, scope, input),
    frameBatchFacts: (scope, input) =>
      linking.frameBatchFacts(executor, scope, input),
    framesOfBatches: (scope, input) =>
      linking.framesOfBatches(executor, scope, input),
    framesOfPages: (scope, input) =>
      linking.framesOfPages(executor, scope, input),
    countTelemetrySpans: (scope, traceIds) =>
      linking.countTelemetrySpans(executor, scope, traceIds),
    telemetrySpans: (scope, traceIds) =>
      linking.telemetrySpans(executor, scope, traceIds),
    telemetryLogSummaries: (scope, traceIds, knownSpans) =>
      linking.telemetryLogSummaries(executor, scope, traceIds, knownSpans),
    telemetryRecords: (scope, spans) =>
      linking.telemetryRecords(executor, scope, spans),
    eventCountsBySurfaceSince: (scope, since) =>
      linking.eventCountsBySurfaceSince(executor, scope, since),
    eventsByIds: (scope, eventIds) =>
      readers.eventsByIds(executor, scope, eventIds),
    browserMemberEvents: (scope, input) =>
      readers.browserMemberEvents(executor, scope, input),
    journeyStepEvents: (scope, journeyIds) =>
      readers.journeyStepEvents(executor, scope, journeyIds),
    settledEntryIds: (scope, eventIds, settledBefore) =>
      readers.settledEntryIds(executor, scope, eventIds, settledBefore),
    journeyFacts: (scope, journeyId) =>
      readers.journeyFacts(executor, scope, journeyId),
    journeyStepPlaces: (scope, input) =>
      readers.journeyStepPlaces(executor, scope, input),
    evidencePage: (scope, attempt, cursor, limit) =>
      readers.evidencePage(executor, scope, attempt, cursor, limit),
    heldEvidence: (scope, eventIds) =>
      readers.heldEvidence(executor, scope, eventIds),
    matchEventsOfCalls: async (scope, callIds) => ({
      events: await readers.matchEventsOfCalls(executor, scope, callIds),
      deadLetteredCallIds: [],
    }),
    callsInSpan: (scope, input) => readers.callsInSpan(executor, scope, input),
    sourceCallsAfter: (scope, input) =>
      readers.sourceCallsAfter(executor, scope, input),
    mcpEventsOf: (scope, calls) =>
      readers.mcpEventsOf(
        executor,
        scope,
        calls.map(({ id }) => id),
      ),
    workspacesWithToolCallSteps: () =>
      readers.workspacesWithToolCallSteps(executor),
    toolCallStepsAfter: (scope, after, limit) =>
      readers.toolCallStepsAfter(executor, scope, after, limit),
  };
}
