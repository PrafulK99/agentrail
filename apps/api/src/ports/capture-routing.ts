import type { RawPipelineMode } from './raw-pipeline.js';

/**
 * Where an accepted capture call goes:
 *
 * - `persist`: written to PostgreSQL in the call's transaction, and nowhere
 *   else.
 * - `persist-then-queue`: written to PostgreSQL, then, after the commit, put
 *   on the raw-event queue for the warehouse.
 * - `queue-only`: put on the raw-event queue alone; the ingest worker stores
 *   it.
 */
export type CaptureDestination =
  'persist' | 'persist-then-queue' | 'queue-only';

/** Decides, from a workspace's raw pipeline mode, where its capture goes. */
export interface CaptureRouting {
  destinationOf(mode: RawPipelineMode): CaptureDestination;
}
