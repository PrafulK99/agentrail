import { z } from 'zod';
import {
  AGENT_READINESS_READING_STEPS,
  agentReadinessCollectorCoverageSchema,
  agentReadinessReadingStepSchema,
  agentReadinessSurfaceSchema,
} from '@agentrail/readiness-contracts';

import {
  captureRequestUrlsSchema,
  captureResultsSchema,
} from '../brand-vaults/documents.js';

/**
 * What the readiness worker, its collector container and the control plane
 * exchange, declared once and parsed at every end.
 *
 * Nothing here carries a tenant. The control plane builds the evidence prefix
 * (`<org>/<workspace>/<scan>/`) and hands it over as an opaque string, so the
 * worker stores where it is told and never names a workspace itself.
 */

const time = z.iso.datetime({ offset: true });
const workerId = z.string().min(1).max(255);

/**
 * How much room the worker has right now; a worker not asking gets nothing.
 * `claimKey` is the worker's own for this claim: sent again after a claim
 * that failed or timed out, so a claim the API committed anyway hands back
 * the work that key already took instead of claiming more. A worker deployed
 * before this sends no `claimKey`, and its claim reads as before.
 */
export const agentReadinessClaimRequestSchema = z
  .object({
    workerId,
    capacity: z.number().int().min(1),
    claimKey: z.uuid().optional(),
  })
  .strict();

/**
 * One scan. Its report is taken while the scan is still running; the API
 * ends a scan that runs far past its budget, and only then is a report
 * refused.
 */
export const agentReadinessScanAssignmentSchema = z
  .object({
    kind: z.literal('scan'),
    scanId: z.uuid(),
    surfaces: z.array(agentReadinessSurfaceSchema).min(1),
    budgetSeconds: z.number().int().positive(),
    evidencePrefix: z.string().min(1),
  })
  .strict();

/**
 * One Brand Vault capture request: the public URLs a research run needs read.
 * It runs in the same slots and
 * container as a scan; its documents are stored under `evidencePrefix`, each
 * named by its hash, and it reports on its own route.
 */
export const agentReadinessCaptureAssignmentSchema = z
  .object({
    kind: z.literal('capture'),
    captureRequestId: z.uuid(),
    urls: captureRequestUrlsSchema,
    budgetSeconds: z.number().int().positive(),
    evidencePrefix: z.string().min(1),
  })
  .strict();

/**
 * The URL kinds a capture reads as a protocol rather than as a document: an
 * MCP server's `initialize` (or `server/discover`) and `tools/list`, kept as
 * one JSON document of the results; an MCP server card, an API catalog and
 * OAuth authorization-server metadata, each asked for with its own media
 * types. Every other kind is read as a document: the page, and for a web page
 * its Markdown copy, which is kept instead when it has text; a web page whose
 * plain body has no text is rendered in Chrome.
 */
export const AGENT_READINESS_CAPTURE_PROTOCOL_KINDS = [
  'mcp_server',
  'mcp_card',
  'api_catalog',
  'oauth_discovery',
] as const;

/** What a claim hands out: scans first, then capture requests with the room left. */
export const agentReadinessAssignmentSchema = z.discriminatedUnion('kind', [
  agentReadinessScanAssignmentSchema,
  agentReadinessCaptureAssignmentSchema,
]);

export const agentReadinessClaimResponseSchema = z
  .object({ assignments: z.array(agentReadinessAssignmentSchema) })
  .strict();

/** What the worker hands the collector container in `/input/capture.json`. */
export const agentReadinessCaptureInputSchema = z
  .object({
    captureRequestId: z.uuid(),
    urls: captureRequestUrlsSchema,
    referenceTime: time,
    /** When the collector stops reading and writes what it has. */
    deadlineAt: time,
    pageConcurrency: z.number().int().positive(),
  })
  .strict();

/**
 * Where a capture's collector writes: each read document's body in a file
 * named by its SHA-256, under `documents/`, and one line per requested URL,
 * appended to `results.jsonl` (each a `captureResultSchema`) as it is read, so a collector killed midway
 * still leaves what it read.
 */
export const AGENT_READINESS_CAPTURE_FILES = {
  documents: 'documents',
  results: 'results.jsonl',
} as const;

/** How a worker says a scan ended. */
export const AGENT_READINESS_REPORT_ENDINGS = [
  'finished',
  'failed',
  'interrupted',
] as const;

/**
 * Every ending a scan can have: a worker's, plus `sign_in_required`, which
 * scoring decides when the scanned MCP server or MCP App asks for sign-in.
 */
export const AGENT_READINESS_SCAN_ENDINGS = [
  ...AGENT_READINESS_REPORT_ENDINGS,
  'sign_in_required',
] as const;

export const agentReadinessReportSchema = z
  .object({
    workerId,
    scanId: z.uuid(),
    ending: z.enum(AGENT_READINESS_REPORT_ENDINGS),
    /**
     * What ended the scan, as the customer reads it: the worker's own fixed
     * sentence. What the collector or Docker said is in the worker's log and
     * Sentry, never here.
     */
    endingCause: z.string().min(1),
    endedAt: time,
    /** Absent when the collector did not end by itself. */
    coverage: agentReadinessCollectorCoverageSchema.shape.coverage.optional(),
    /** What ran: the image by digest, and what the collector said of itself. */
    ran: z
      .object({
        collectorImage: z.string().min(1),
        collectionVersion: z.string().min(1).nullable(),
        chromeVersion: z.string().min(1).nullable(),
      })
      .strict(),
    /** Every object stored under the evidence prefix. */
    evidence: z.array(
      z
        .object({
          key: z.string().min(1),
          byteCount: z.string().regex(/^\d{1,19}$/),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
        })
        .strict(),
    ),
  })
  .strict();

/** `lost`: the API already ended the scan, so its report is refused. */
export const agentReadinessReportResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('recorded') }).strict(),
  z.object({ kind: z.literal('replayed') }).strict(),
  z.object({ kind: z.literal('lost') }).strict(),
]);

/**
 * How a worker says what a capture read: one result per URL it reached,
 * read or not. Every document read is stored, under the prefix it was handed,
 * before the report is sent. `failure` says the capture ended for our reason
 * -- the collector could not start, broke, or was stopped -- with the fixed
 * sentence for it; absent, the collector ended by itself and the results are
 * the whole report. Without it, a collector that never started reported an
 * empty list, which research read as pages that could not be read
 * (parcelbox.example's competitors, 2026-11-09).
 */
export const agentReadinessCaptureReportSchema = z
  .object({
    workerId,
    captureRequestId: z.uuid(),
    results: captureResultsSchema,
    failure: z
      .object({
        ending: z.enum(['failed', 'interrupted']),
        cause: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * `replayed`: the request already ended with this worker's results (its first
 * answer was lost on the way back). `lost`: the request ended without them
 * (silent past its budget, or its run failed), so the report is refused.
 */
export const agentReadinessCaptureReportResponseSchema =
  agentReadinessReportResponseSchema;

/**
 * Every step a public scan can reach, in order: its states, the collector's
 * reading steps between `reading` and `scoring`, and scoring's own between
 * `scoring` and `ended`. A step that did not happen is never reached:
 * `developer_checks` is only for a developer product, `summary` not when the
 * site needs sign-in.
 */
export const AGENT_READINESS_SCAN_STEPS = [
  'waiting',
  'reading',
  ...AGENT_READINESS_READING_STEPS,
  'scoring',
  'product_facts',
  'developer_checks',
  'lookups',
  'checks',
  'summary',
  'ended',
] as const;

export const agentReadinessScanStepSchema = z.enum(AGENT_READINESS_SCAN_STEPS);

/** A reading step the worker forwards from its collector, as it begins. */
export const agentReadinessStageSchema = z
  .object({ scanId: z.uuid(), step: agentReadinessReadingStepSchema })
  .strict();

/**
 * `not_recorded`: a workspace scan, whose steps are not kept. `lost`: the
 * scan is no longer running, so its step is refused, as a late report is.
 */
export const agentReadinessStageResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('recorded') }).strict(),
  z.object({ kind: z.literal('not_recorded') }).strict(),
  z.object({ kind: z.literal('lost') }).strict(),
]);

export type AgentReadinessClaimRequest = z.infer<
  typeof agentReadinessClaimRequestSchema
>;
export type AgentReadinessAssignment = z.infer<
  typeof agentReadinessAssignmentSchema
>;
export type AgentReadinessScanAssignment = z.infer<
  typeof agentReadinessScanAssignmentSchema
>;
export type AgentReadinessCaptureAssignment = z.infer<
  typeof agentReadinessCaptureAssignmentSchema
>;
export type AgentReadinessCaptureInput = z.infer<
  typeof agentReadinessCaptureInputSchema
>;
export type AgentReadinessCaptureReport = z.infer<
  typeof agentReadinessCaptureReportSchema
>;
export type AgentReadinessCaptureReportResponse = z.infer<
  typeof agentReadinessCaptureReportResponseSchema
>;
export type AgentReadinessReportEnding =
  (typeof AGENT_READINESS_REPORT_ENDINGS)[number];
export type AgentReadinessScanEnding =
  (typeof AGENT_READINESS_SCAN_ENDINGS)[number];
export type AgentReadinessReport = z.infer<typeof agentReadinessReportSchema>;
export type AgentReadinessReportResponse = z.infer<
  typeof agentReadinessReportResponseSchema
>;
export type AgentReadinessScanStep =
  (typeof AGENT_READINESS_SCAN_STEPS)[number];
export type AgentReadinessStage = z.infer<typeof agentReadinessStageSchema>;
export type AgentReadinessStageResponse = z.infer<
  typeof agentReadinessStageResponseSchema
>;
