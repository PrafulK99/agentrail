import { z } from 'zod';
import { supportReferenceSchema } from '@agentrail/contracts';

import type { LinkAttempt } from './service.js';
import type { JourneyLinkingService } from '../../ports/journey-linking.js';
import { LINK_REFUSALS } from '../../ports/linking-engine.js';

/**
 * Sent after an ingest call that added events or frames commits. The
 * collector does not know who listens; the linking job does, and links the
 * workspace after a fixed window for collecting arrivals.
 */
export const JOURNEY_EVENTS_ARRIVED = 'journey-linking/events.arrived';

export const journeyEventsArrivedSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
  })
  .strict();

export type JourneyEventsArrived = z.infer<typeof journeyEventsArrivedSchema>;

/** Separate from arrival admission so a saved fallback can run immediately. */
export const JOURNEY_LINKING_CONTINUATION =
  'journey-linking/continuation.requested';

const linkAttemptSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('whole'), maxCalls: z.number().int().positive() })
    .strict(),
  z.object({ kind: z.literal('proofs-only'), callId: z.uuid() }).strict(),
  z
    .object({
      kind: z.literal('skip'),
      callId: z.uuid(),
      refusal: z.enum(LINK_REFUSALS),
      detail: z.string(),
    })
    .strict(),
]) satisfies z.ZodType<LinkAttempt>;

export const journeyLinkingContinuationSchema =
  journeyEventsArrivedSchema.extend({
    attempt: linkAttemptSchema.nullable(),
  });

/**
 * Triggers a durable background ClickHouse cutover (settled-journey backfill,
 * parity verification, `clickhouse_settled` flip, and raw-pipeline mode
 * transitions) for one workspace. Re-emitted by the function itself to chain
 * runs across Inngest's step limit for multi-million-row workspaces.
 */
export const JOURNEY_LINKING_CLICKHOUSE_CUTOVER =
  'journey-linking/clickhouse-cutover.requested';

export const journeyLinkingClickHouseCutoverSchema =
  journeyEventsArrivedSchema.extend({
    operator: supportReferenceSchema,
    ticket: supportReferenceSchema.nullable().optional(),
    batchSize: z.number().int().min(1).max(10_000).optional(),
    batchesPerStep: z.number().int().min(1).max(200).optional(),
    throttleMs: z.number().int().min(0).max(60_000).optional(),
    sampleSize: z.number().int().min(0).max(1_000).optional(),
  });

export type JourneyLinkingClickHouseCutover = z.infer<
  typeof journeyLinkingClickHouseCutoverSchema
>;

/**
 * Fans out one `JOURNEY_LINKING_CLICKHOUSE_CUTOVER` event per live workspace
 * of an active organization not yet on `clickhouse` + `clickhouse_settled`.
 */
export const JOURNEY_LINKING_CLICKHOUSE_CUTOVER_ALL =
  'journey-linking/clickhouse-cutover-all.requested';

export const journeyLinkingClickHouseCutoverAllSchema = z
  .object({
    schemaVersion: z.literal(1),
    operator: supportReferenceSchema,
    ticket: supportReferenceSchema.nullable().optional(),
    batchSize: z.number().int().min(1).max(10_000).optional(),
    batchesPerStep: z.number().int().min(1).max(200).optional(),
    throttleMs: z.number().int().min(0).max(60_000).optional(),
    sampleSize: z.number().int().min(0).max(1_000).optional(),
  })
  .strict();

export type JourneyLinkingClickHouseCutoverAll = z.infer<
  typeof journeyLinkingClickHouseCutoverAllSchema
>;

const relabelCursorSchema = z.discriminatedUnion('phase', [
  z
    .object({ phase: z.literal('pg'), after: z.string().min(1).nullable() })
    .strict(),
  z
    .object({
      phase: z.literal('settled'),
      after: z.string().min(1).nullable(),
    })
    .strict(),
]);

/**
 * Triggers a durable background relabel of one workspace's stored journeys
 * (both PostgreSQL and ClickHouse settled rows). Re-emitted with `cursor` to
 * chain runs across Inngest's step limit for large workspaces.
 */
export const JOURNEY_LINKING_RELABEL = 'journey-linking/relabel.requested';

export const journeyLinkingRelabelSchema = journeyEventsArrivedSchema.extend({
  dryRun: z.boolean().optional(),
  pagesPerStep: z.number().int().min(1).max(50).optional(),
  throttleMs: z.number().int().min(0).max(60_000).optional(),
  cursor: relabelCursorSchema.optional(),
});

export type JourneyLinkingRelabel = z.infer<typeof journeyLinkingRelabelSchema>;

/**
 * Fans out one `JOURNEY_LINKING_RELABEL` event per workspace holding stored
 * journeys (PostgreSQL or ClickHouse settled).
 */
export const JOURNEY_LINKING_RELABEL_ALL =
  'journey-linking/relabel-all.requested';

export const journeyLinkingRelabelAllSchema = z
  .object({
    schemaVersion: z.literal(1),
    dryRun: z.boolean().optional(),
    pagesPerStep: z.number().int().min(1).max(50).optional(),
    throttleMs: z.number().int().min(0).max(60_000).optional(),
  })
  .strict();

export type JourneyLinkingRelabelAll = z.infer<
  typeof journeyLinkingRelabelAllSchema
>;

/** Asks for a workspace to be linked: capture's port, as linking names it. */
export type JourneyLinkRequests = JourneyLinkingService;
