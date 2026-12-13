import { z } from 'zod';
import {
  canonicalDateTimeSchema,
  cursorSchema,
} from './auth-tenancy/common.js';
import {
  JOURNEY_ACTOR_BASES,
  JOURNEY_HARNESS_STATES,
  JOURNEY_OPERATOR_VIA,
  JOURNEY_WIRE_STATES,
  journeySchema,
  journeyStepSchema,
} from './journeys.js';

const id = z.string().min(1);
const count = z.number().int().nonnegative();
export const JOURNEY_PLACEMENTS = ['proven', 'inferred', 'ambiguous'] as const;
export const JOURNEY_SIGNATURE_OUTCOMES = [
  'verified',
  'invalid',
  'directory_unreachable',
  'unsupported',
  'unchecked',
] as const;
export const JOURNEY_REGISTRATION_PHASES = [
  'created',
  'claim_completed',
  'expired',
  'revoked',
] as const;
export const JOURNEY_PROOF_CHECKS = [
  'trusted_context',
  'trace_steps_within_bound',
  'trace_duration_within_bound',
  'single_principal',
  'same_egress',
  'single_identity',
  'within_journey_span',
  'other_condition',
] as const;

type JourneyModel =
  | { name: string; basis: 'declared' }
  | { name: string; basis: 'observed'; p: number };

export const journeyModelSchema = z
  .strictObject({
    name: id,
    basis: z.enum(['declared', 'observed']),
    /** How often the named class was right on held-out runs. */
    p: z.number().min(0).max(1).optional(),
  })
  // OpenAPI 3.0 requires an explicit type alongside nullable. Keep the
  // observed/declaration invariant in the runtime contract and its output type.
  .refine(
    (model): model is JourneyModel =>
      model.basis === 'observed'
        ? model.p !== undefined
        : !Object.hasOwn(model, 'p'),
    {
      path: ['p'],
      message: 'Precision is required only for an observed model.',
    },
  )
  .nullable();

/**
 * Who built a journey's agent and how each is known. Null for a journey
 * linked before model or harness attribution was read.
 */
export const journeyBehaviourSchema = z
  .object({
    harness: z
      .object({ name: id, basis: z.enum(JOURNEY_ACTOR_BASES) })
      .strict()
      .nullable(),
    model: journeyModelSchema,
    /** It names one agent and its calls were made by another. */
    disagreement: z.object({ declared: id, behaved: id }).strict().nullable(),
    /**
     * Who runs the agent, where a check says: a verified signature, the
     * operator's OAuth client, or the edge platform's directory, with the
     * category it verified a bot as. Never the harness. Only with
     * `x-argus-journey-identity`, and absent for a journey linked before it.
     */
    operator: z
      .object({
        name: id.nullable(),
        via: z.enum(JOURNEY_OPERATOR_VIA),
        category: id.nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * Whether one harness was named or two showed (`harness` is null then),
     * every name it showed or said, and the versions its steps gave it. Only
     * with `x-argus-journey-identity`, and absent for a journey linked before
     * it.
     */
    harnessState: z
      .object({
        state: z.enum(JOURNEY_HARNESS_STATES),
        names: z.array(id),
        versions: z.array(id),
        /**
         * What a wire row could read of its calls: one matched, none did, or
         * none was read (no call was an MCP `POST` carrying its `Accept` and
         * header names: a source that sends none, or calls of another kind).
         * Only with `x-argus-journey-wire`, and absent for a journey linked
         * before it.
         */
        wire: z.enum(['matched', 'no_match', 'not_read']).optional(),
        /** The harness and version the matching row was measured on: the HTTP library that wrote its calls. */
        row: z
          .object({ name: id, measuredOn: id })
          .strict()
          .nullable()
          .optional(),
        /** Whether its steps also declared the harness the row named. */
        alsoDeclared: z.boolean().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * Why the wire rows named its harness or named none, whether or not one
     * was named: the MCP `POST`s that carried the `Accept` and header names a
     * row reads, how many matched one, and the harness whose row they matched
     * where one row's did. Null for a journey with no MCP `POST`. Only with
     * `x-argus-journey-wire-reading`, and absent for a journey linked before
     * it.
     */
    wireReading: z
      .object({
        state: z.enum(JOURNEY_WIRE_STATES),
        read: count,
        matched: count,
        harness: id.nullable(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type JourneyBehaviourView = z.infer<typeof journeyBehaviourSchema>;

export const journeyStepContextSchema = z
  .object({
    isAnchor: z.boolean(),
    placement: z.enum(JOURNEY_PLACEMENTS),
    viaLinkId: id.nullable(),
    layer: count,
    sourceAt: canonicalDateTimeSchema,
    receivedAt: canonicalDateTimeSchema,
    clock: z
      .object({
        offsetMs: z.number().nullable(),
        basis: z.enum([
          'reference',
          'consistent',
          'containment',
          'conflicting',
          'underdetermined',
          'unavailable',
        ]),
      })
      .strict(),
    signature: z
      .object({
        outcome: z.enum(JOURNEY_SIGNATURE_OUTCOMES),
        agent: z.string(),
      })
      .strict()
      .nullable(),
    registration: z
      .object({ phase: z.enum(JOURNEY_REGISTRATION_PHASES), groupRef: id })
      .strict()
      .nullable(),
    /** Links touching an event outside this journey, without its identifiers. */
    externalLinks: count,
  })
  .strict();
export type JourneyStepContext = z.infer<typeof journeyStepContextSchema>;

export const journeyVisualLinkSchema = z
  .object({
    /** Opaque public reference: internal link ids embed matched identifiers. */
    id,
    from: id,
    to: id,
    /** `nested_call`: an inferred link no model weighed (a server's untraced call). */
    rule: z.enum([
      'trace',
      'trace_link',
      'session',
      'marker',
      'registration',
      'inferred',
      'nested_call',
    ]),
    status: z.enum(['active', 'directional', 'downgraded']),
    causal: z.boolean(),
    checks: z.array(
      z
        .object({ name: z.enum(JOURNEY_PROOF_CHECKS), passed: z.boolean() })
        .strict(),
    ),
    estimate: z.number().min(0).max(1).nullable(),
  })
  .strict();
export type JourneyVisualLink = z.infer<typeof journeyVisualLinkSchema>;

const journeyInspectedStepSchema = journeyStepSchema.extend({
  context: journeyStepContextSchema,
});
export type InspectedJourneyStep = z.infer<typeof journeyInspectedStepSchema>;

const journeyOrderEdgeSchema = z
  .object({ from: id, to: id, basis: z.enum(['causal', 'time']) })
  .strict();
export type JourneyOrderEdge = z.infer<typeof journeyOrderEdgeSchema>;

const journeyAmbiguitySchema = z
  .object({ eventId: id, alternatives: count })
  .strict();
export type JourneyVisualAmbiguity = z.infer<typeof journeyAmbiguitySchema>;

/**
 * The current reconstruction, not a historical snapshot or browser recording:
 * what is true of the journey as a whole. Its steps are read a page at a time.
 */
export const journeyInspectionSchema = z
  .object({
    journey: journeySchema,
    behaviour: journeyBehaviourSchema.nullable(),
    visualization: z
      .object({
        /** Changes when a run replaces the journey, and its step pages with it. */
        representation: id,
        computedAt: canonicalDateTimeSchema,
        startedAt: canonicalDateTimeSchema,
        endedAt: canonicalDateTimeSchema,
        anchor: z
          .object({ eventId: id, basis: z.enum(['principal', 'earliest']) })
          .strict(),
        /** Steps across the journey that recorded a verified signature. */
        signatures: count,
        /** The journey's last registration steps, the latest last. */
        milestones: z.array(
          z
            .object({
              eventId: id,
              phase: z.enum(JOURNEY_REGISTRATION_PHASES),
              /** From its registration's creation to this claim. */
              claimMs: z.number().min(0).nullable(),
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'JourneyInspection' });
export type JourneyInspection = z.infer<typeof journeyInspectionSchema>;

/**
 * A journey's id follows its anchor, so a later run can replace it (a person
 * signed in, two journeys merged): an old link then reads the journey it
 * became.
 */
export const journeyMovedSchema = z
  .object({ movedTo: id })
  .strict()
  .meta({ id: 'JourneyMoved' });
export type JourneyMoved = z.infer<typeof journeyMovedSchema>;

export const journeyInspectionReadSchema = z.union([
  journeyInspectionSchema,
  journeyMovedSchema,
]);
export type JourneyInspectionRead = z.infer<typeof journeyInspectionReadSchema>;

/**
 * A page of a journey's steps, in the journey's order, with the evidence that
 * touches them. A link or edge reaching a step on another page comes with both
 * pages; a reader that keeps pages drops the repeats.
 */
export const journeyStepPageSchema = z
  .object({
    /** The reconstruction these steps belong to, as `/inspection` names it. */
    representation: id,
    items: z.array(journeyInspectedStepSchema),
    nextCursor: cursorSchema.nullable(),
    links: z.array(journeyVisualLinkSchema),
    edges: z.array(journeyOrderEdgeSchema),
    ambiguities: z.array(journeyAmbiguitySchema),
  })
  .strict()
  .meta({ id: 'JourneyStepPage' });
export type JourneyStepPage = z.infer<typeof journeyStepPageSchema>;
