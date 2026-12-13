import { BRAND_RESEARCH_TRIGGERS } from '@agentrail/contracts';
import { z } from 'zod';

/**
 * The Brand Vault's four events.
 * Each is a strict schema with `schemaVersion: 1` and both scope ids; a
 * function parses its event with `safeParse` and refuses one that does not
 * match with `EventContractError`.
 */

/**
 * Sent by `brand-vault-research` after the transaction that inserted the
 * version row commits. Generation starts on it, and reads the run's trigger
 * to know whether a person started the run (`first_fill`, `admin`), which
 * sends the setup email once generation finishes.
 */
export const VERSION_PUBLISHED = 'brand-vault/version.published';

/**
 * Asks for a research run: the weekly refresh and the daily change check, run
 * feedback, and the Brand Vault page (an Admin's re-run, a person's edit). The
 * first fill starts on `onboarding/research.requested` instead.
 */
export const RESEARCH_REQUESTED = 'brand-vault/research.requested';

/**
 * Sent by the capture report route after its transaction commits. The
 * research function waits for it by `captureRequestId` and reads the request
 * row after every wait, so a send that fails costs only the wait's timeout.
 */
export const CAPTURE_REPORTED = 'brand-vault/capture.reported';

/**
 * Asks the sandbox to read a research run's pages (capture moves to the
 * sandbox, behind its setting): sent by the research service's
 * `requestCaptures` after the request row commits.
 */
export const CAPTURE_REQUESTED = 'brand-vault/capture.requested';

/**
 * Sent after an install probe's report commits.
 * Research waits for it by `probeId` and reads the probes after every wait,
 * so a send that fails costs only the wait's timeout.
 */
export const PROBE_REPORTED = 'brand-vault/probe.reported';

/**
 * Sent by `brand-vault-research` after its run ends, ended or failed. A run
 * that found another of its workspace's runs in progress waits for it by
 * `workspaceId` and checks again after every wait, so a send that fails
 * costs only the wait's timeout.
 */
export const RESEARCH_ENDED = 'brand-vault/research.ended';

const scope = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
};

export const versionPublishedSchema = z
  .object({
    ...scope,
    versionId: z.uuid(),
    trigger: z.enum([...BRAND_RESEARCH_TRIGGERS, 'person']),
  })
  .strict();

export type VersionPublished = z.infer<typeof versionPublishedSchema>;

/**
 * The triggers this event carries: `weekly`, `change`, `admin`,
 * `run_feedback`, `person`. `first_fill`, `known_good_failed` and
 * `connection` come from their own events; `person` is event-only: an
 * Admin's edit publishes without a run row. Run feedback names the
 * product agents chose and the agent run that chose it, so what it finds
 * records that run; no other trigger carries either.
 */
export const researchRequestedSchema = z.discriminatedUnion('trigger', [
  z
    .object({
      ...scope,
      trigger: z.enum(['weekly', 'change', 'admin', 'person']),
    })
    .strict(),
  z
    .object({
      ...scope,
      trigger: z.literal('run_feedback'),
      name: z.string().trim().min(1),
      simulationRunId: z.uuid(),
      // Optional: events sent before judging read the cited sites lack it.
      citedHosts: z.array(z.string().min(1)).optional(),
    })
    .strict(),
]);

export type ResearchRequested = z.infer<typeof researchRequestedSchema>;

export const captureReportedSchema = z
  .object({ ...scope, captureRequestId: z.uuid() })
  .strict();

export type CaptureReported = z.infer<typeof captureReportedSchema>;

export const captureRequestedSchema = z
  .object({ ...scope, captureRequestId: z.uuid(), researchRunId: z.uuid() })
  .strict();

export type CaptureRequested = z.infer<typeof captureRequestedSchema>;

export const researchEndedSchema = z
  .object({ ...scope, runId: z.uuid() })
  .strict();

export type ResearchEnded = z.infer<typeof researchEndedSchema>;

/** Sends `capture.reported` after a capture report commits. */
export interface CaptureReportedPublisher {
  publish(event: {
    name: typeof CAPTURE_REPORTED;
    data: CaptureReported;
  }): Promise<void>;
}

/** The event one capture request asks its sandbox with. */
export interface CaptureRequestedEvent {
  readonly name: typeof CAPTURE_REQUESTED;
  /** One per request: Inngest drops a second send with the same id. */
  readonly id: string;
  readonly data: CaptureRequested;
}

export function captureRequestedEvent(input: {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly captureRequestId: string;
  readonly researchRunId: string;
}): CaptureRequestedEvent {
  return {
    name: CAPTURE_REQUESTED,
    id: `capture-requested-${input.captureRequestId}`,
    data: {
      schemaVersion: 1,
      orgId: input.orgId,
      workspaceId: input.workspaceId,
      captureRequestId: input.captureRequestId,
      researchRunId: input.researchRunId,
    },
  };
}

/** Sends `capture.requested` after a capture request commits, on `sandbox` only. */
export interface CaptureRequestedPublisher {
  publish(events: readonly CaptureRequestedEvent[]): Promise<void>;
}

/**
 * Sends `research.requested` from the Brand Vault page: trigger `person`
 * after an Admin's fact change commits, `admin` for a re-run.
 */
export interface ResearchRequestedPublisher {
  publish(event: {
    name: typeof RESEARCH_REQUESTED;
    data: ResearchRequested;
  }): Promise<void>;
}
