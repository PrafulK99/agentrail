import type {
  ClockOffset,
  Journey,
  Link,
  LinkageConfig,
  Linkage,
  LinkageEvent,
} from '@agentrail/capture-schema';
import type {
  JourneyHarnessRule,
  JourneyStepDriver,
  JourneyStepDriverRule,
  JourneyWireState,
} from '@agentrail/contracts';

/**
 * The linking job reads a workspace's pending
 * calls and the journeys they reopen, hands the window to the engine, and
 * stores the journeys, their members, coverage and revisions in one
 * transaction. The engine decides only which events are one journey and
 * what it can say of them. The default engine joins steps on explicit
 * correlation keys. An extension can supply another implementation
 * through `ApiExtension.linkingEngine`.
 */

/** Which of an engine's layers a link runs: its proofs alone, or all of them. */
export type LinkLayer = 'proofs' | 'inference';

/**
 * Input an engine refuses to read, by name. `too-large` is input it could
 * not link within its own limits; the job shortens the window and asks again.
 */
export const LINK_REFUSALS = [
  'mixed-tenant',
  'duplicate-span',
  'duplicate-served-marker',
  'invalid-served-marker',
  'too-large',
] as const;
export type LinkRefusal = (typeof LINK_REFUSALS)[number];

/** One page view's frames, as a collector stored them. */
export interface PageFrames {
  readonly page: string;
  /** Read by the engine itself, which refuses anything but frames. */
  readonly frames: unknown;
}

export interface LinkRequest {
  readonly tenant: string;
  readonly events: readonly LinkageEvent[];
  /** Signed-in steps the run did not reopen, which an engine may read beside them. */
  readonly witnesses: readonly LinkageEvent[];
  readonly layer: LinkLayer;
  /** Whether the workspace turned on the engine's address-only layer. */
  readonly streamLayer: boolean;
  /** The frames of the window's page views (`pageViewsOf`). */
  readonly frames?: readonly PageFrames[];
}

/** Who drove one browser step, where its frames say. */
export interface StepDriverRead {
  readonly eventId: string;
  readonly driver: JourneyStepDriver;
  readonly rule: JourneyStepDriverRule;
  /** A model's probability that software drove it; null where none scored it. */
  readonly p: number | null;
}

/** A model a journey's flow was read as, and how sure the read is. */
export interface ModelRead {
  readonly name: string;
  readonly p: number;
  readonly flowKey: string;
}

/** How many MCP requests carried what a harness's signature reads, and what matched. */
export interface WireRead {
  readonly state: JourneyWireState;
  readonly read: number;
  readonly matched: number;
  readonly harness: string | null;
}

/**
 * What a journey's steps show of who built its agent. An engine that reads
 * none of it says so with every field null (`NO_BEHAVIOUR`).
 */
export interface JourneyBehaviour {
  readonly harness: {
    readonly kind: 'named';
    readonly name: string;
    readonly rule: JourneyHarnessRule;
    readonly measuredOn: string;
    readonly evidenceEventIds: readonly string[];
  } | null;
  /** Two harnesses' signatures on one journey: each one's name, no verdict. */
  readonly mixed: readonly string[] | null;
  readonly wire: WireRead | null;
  readonly model: ModelRead | null;
}

export const NO_BEHAVIOUR: JourneyBehaviour = {
  harness: null,
  mixed: null,
  wire: null,
  model: null,
};

/** One journey's behaviour, by the journey's id. */
export interface JourneyBehaviourRead extends JourneyBehaviour {
  readonly journeyId: string;
}

export type LinkOutcome =
  | {
      readonly kind: 'linked';
      readonly linkage: Linkage;
      readonly drivers: readonly StepDriverRead[];
      /** One per journey of the linkage. */
      readonly behaviours: readonly JourneyBehaviourRead[];
    }
  | {
      readonly kind: 'refused';
      readonly refusal: LinkRefusal;
      /** The engine's own error, name and message, for the logs. */
      readonly detail: string;
    };

/** Links one window; an engine may run it on a thread of its own. */
export type Linker = (request: LinkRequest) => Promise<LinkOutcome>;

/** A stretch of source time a stored journey must touch to be reopened. */
export interface ReopenRange {
  readonly fromMs: number;
  readonly toMs: number;
}

/**
 * Where a run looks, beyond shared keys, for the journeys and signed-in steps
 * its new events could change. An engine that joins on keys alone reaches
 * nothing by time, and answers no ranges.
 */
export interface ReopenReach {
  /** Where stored journeys a new event could join without a shared key lie. */
  journeys(newEvents: readonly LinkageEvent[]): ReopenRange[];
  /** Where the signed-in steps an engine reads beside the window lie. */
  witnesses(
    newEvents: readonly LinkageEvent[],
    heldEvents: readonly LinkageEvent[],
  ): ReopenRange[];
}

/** Where one page view's frames may change hands, on its tab's clock. */
export interface FrameHandoffs {
  /** Every WebMCP tool call's time on the tab, sorted. */
  readonly times: readonly number[];
  /** The first of `times` at or after the page was viewed. */
  readonly from: number;
}

export interface LinkingEngine {
  /** The thresholds a run that links nothing records (a skipped call). */
  readonly config: LinkageConfig;
  /** What the engine reports of a window with no events. */
  emptyQuality(tenant: string): Linkage['quality'];
  reach(options: { readonly streamLayer: boolean }): ReopenReach;
  /** The page views among these events whose frames the engine reads. */
  pageViewsOf(events: readonly LinkageEvent[]): string[];
  /** Where each framed page view's frames may change hands. */
  handoffCutsOf(
    events: readonly LinkageEvent[],
    framedPages: ReadonlySet<string>,
  ): Map<string, FrameHandoffs>;
  readonly link: Linker;
  /**
   * What a stored journey's proven steps show of who built its agent, read
   * again from its detail (a relabel): as `link` read it when it linked.
   */
  behaviourOf(input: {
    readonly journey: Journey;
    readonly links: readonly Link[];
    readonly events: readonly LinkageEvent[];
    readonly clockOffsets: readonly ClockOffset[];
  }): JourneyBehaviour;
  /**
   * The model a journey's proven steps show, where its harness is named and
   * the behaviour read named none: an engine without a reference names none.
   */
  observedModel(input: {
    readonly provenEvents: readonly LinkageEvent[];
    readonly clockOffsets: readonly ClockOffset[];
    readonly harness: string;
  }): ModelRead | null;
}
