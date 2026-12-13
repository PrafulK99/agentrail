import type { z } from 'zod';
import type { AuthenticatedIngestSource } from '../modules/journey-ingest/ingest-service.js';
import type { NormalizedTelemetryBatch } from '../modules/journey-ingest/otlp-schema.js';
export interface OtlpSourcePolicy {
  accepts(kind: AuthenticatedIngestSource['kind']): boolean;
  validate(
    kind: AuthenticatedIngestSource['kind'],
    batch: NormalizedTelemetryBatch,
  ): void;
}
import type {
  BrowserWire,
  EventsWire,
} from '../modules/journey-ingest/ingest-service.js';
import type { OtlpObservedSpan } from '../modules/journey-ingest/otlp-schema.js';
import type {
  JourneyBrowserCall,
  JourneyBrowserResult,
  JourneyIngestRequest,
} from '../modules/journey-ingest/schema.js';

/** The workspace a capture call was accepted for. */
export interface CaptureTenant {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * What an extension adds to capture, after a call is stored.
 * Core captures without one; the hosted product hands in its capture observer
 * through its API extension. Neither method ever fails the call: a failure
 * is reported inside, and the call is answered as stored.
 */
export interface CaptureSchemas {
  readonly events: z.ZodType<JourneyIngestRequest>;
  readonly browser: z.ZodType<JourneyBrowserCall>;
  readonly browserResult: z.ZodType<JourneyBrowserResult>;
  eventForStorage(
    event: JourneyIngestRequest['events'][number],
  ): JourneyIngestRequest['events'][number];
}

export interface CaptureObserver {
  readonly schemas?: CaptureSchemas;
  readonly sourcePolicy?: OtlpSourcePolicy;
  /** Extra component names accepted as backend SDK and hosted MCP telemetry senders. */
  readonly extraOtlpComponents?: ReadonlySet<string>;
  /** Observes a stored events call (a server SDK or the edge), in the background. */
  observeEvents(input: {
    readonly tenant: CaptureTenant;
    readonly request: JourneyIngestRequest;
    readonly receivedAt: Date;
    readonly wire: EventsWire;
  }): void;
  /**
   * Issues a stored browser call's actor token and observes the call, in
   * the background. Answers the token the page keeps, or none.
   */
  observeBrowser(input: {
    readonly tenant: CaptureTenant;
    readonly call: JourneyBrowserCall;
    /** The caller's address, as the collector saw it. */
    readonly address: string;
    /** The caller's address, hashed with the workspace's key. */
    readonly egress: string;
    readonly receivedAt: Date;
    readonly wire: BrowserWire;
  }): Promise<Readonly<Record<string, string>>>;
  /**
   * Validates raw OTLP spans before storage and returns post-store work, if
   * any. Runs synchronously before raw storage so malformed extension
   * attributes are refused before anything is written.
   */
  prepareOtlp?(input: {
    readonly tenant: CaptureTenant;
    readonly spans: readonly OtlpObservedSpan[];
    readonly receivedAt: Date;
  }): (() => Promise<void>) | undefined;
}
