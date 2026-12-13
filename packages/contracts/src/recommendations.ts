import { z } from 'zod';
import { workspaceParamsSchema } from './auth-tenancy/workspaces.js';

import {
  canonicalUuidSchema,
  cursorSchema,
  listSearchSchema,
  paginationQuerySchema,
} from './auth-tenancy/common.js';
import { simulationSurfaceSchema } from './simulations/closed-values.js';
import {
  simulationTestOverallResultSchema,
  simulationTestPairResultSchema,
  simulationTestResultSchema,
} from './simulations/tests.js';

/**
 * A recommendation's closed value sets and its documents:
 * the
 * last pass's counts and the facts its three lines are built from, the runs
 * behind it, the proof that a find or choose problem is true, and what set its
 * status. The pass parses every write with these schemas; the database checks
 * only each column's JSON type.
 *
 * Parity of the enums with the generated database unions is proven by
 * `agentrail/apps/api/test/contracts-database-enum-parity.test.ts`.
 */

export const RECOMMENDATION_STAGES = [
  'find',
  'choose',
  'sign_up',
  'use',
] as const;

/** Works only on some pairs is not stored: it is worked out on read (§5.1). */
export const RECOMMENDATION_WHAT_HAPPENED = [
  'blocked',
  'picked_a_competitor',
  'finished_with_extra_steps',
  'recovered',
] as const;

export const RECOMMENDATION_CAUSES = [
  'couldnt_find_it',
  'wrong_or_stale_content',
  'human_only_wall',
  'unhelpful_error',
  'missing_surface',
  'unexpected_naming',
  'our_environment',
] as const;

export const RECOMMENDATION_STATUSES = ['open', 'fixed', 'muted'] as const;

export const recommendationStageSchema = z.enum(RECOMMENDATION_STAGES);
export const recommendationWhatHappenedSchema = z.enum(
  RECOMMENDATION_WHAT_HAPPENED,
);
export const recommendationCauseSchema = z.enum(RECOMMENDATION_CAUSES);
export const recommendationStatusSchema = z.enum(RECOMMENDATION_STATUSES);

/** What happened as shown: the stored value, or works only on some pairs. */
export const recommendationShownWhatHappenedSchema = z.enum([
  ...RECOMMENDATION_WHAT_HAPPENED,
  'works_only_on_some_pairs',
]);

const count = z.number().int().min(0);

/** A pair is the run's agent model: the catalogue's id for a model × harness. */
const pairCounts = z
  .object({ agentModelId: canonicalUuidSchema, reached: count, hit: count })
  .strict()
  .refine((p) => p.hit <= p.reached, {
    message: 'A pair cannot hit more runs than reached the place.',
    path: ['hit'],
  });

/** The workflow step a use problem sits at, as the one line names it. */
const passStepSchema = z
  .object({
    workflowId: canonicalUuidSchema,
    workflowTitle: z.string().min(1),
    stepKey: z.string().min(1),
    stepTitle: z.string().min(1),
  })
  .strict();

/**
 * The last pass's counts, and the facts of one cited run the three lines and
 * the copy prompt are built from (lld.md §4.1, §9).
 */
export const recommendationLastPassSchema = z
  .object({
    pairs: z.array(pairCounts),
    daysSeen: count,
    /** For picked a competitor: each product chosen, with its count. */
    choices: z.array(
      z.object({ product: z.string().min(1), runs: count }).strict(),
    ),
    /** Per pair, runs of the ask that chose the company's product: contrast. */
    choseProduct: z.array(
      z
        .object({
          agentModelId: canonicalUuidSchema,
          runs: count,
          chose: count,
        })
        .strict(),
    ),
    step: passStepSchema.nullable(),
    /**
     * Every workflow version and step a use problem's hits came from: runs
     * of that version that reached the step, or, with no step, runs of the
     * workflow whose records show a request to the place, are the runs that
     * reached it. Empty for find and choose.
     */
    reachedBy: z.array(
      z
        .object({
          workflowId: canonicalUuidSchema,
          /**
           * The version a step key belongs to: keys are assigned by
           * position, so a key means nothing in another version. Null with
           * no step, where the run's record decides.
           */
          workflowVersionId: canonicalUuidSchema.nullable(),
          stepKey: z.string().min(1).nullable(),
        })
        .strict(),
    ),
    /** The current suggested address for a scenario-scoped recommendation. */
    displayPlace: z.string().min(1).optional(),
    productName: z.string().min(1),
    /** The topic of the ask, for a find or choose problem. */
    topic: z.string().min(1).nullable(),
    /** The user prompt of the scenario, for a find or choose problem. */
    askText: z.string().min(1).nullable().optional(),
    /** The request the cited run made at the place. */
    request: z.string().nullable(),
    /** What the product replied to it. */
    reply: z
      .object({
        status: z.number().int().nullable(),
        text: z.string().nullable(),
      })
      .strict()
      .nullable(),
    /** The agent's own words: its quoted reason against the product. */
    quote: z.string().nullable(),
    /** One concise factual sentence written from recorded run evidence by the recommendation triage model. */
    summary: z.string().min(1).nullable().optional(),
    /** True when the triage model confirmed this is not a real product problem (e.g. auth gate, telemetry, agent typo). */
    dismissed: z.boolean().optional(),
  })
  .strict()
  .superRefine((pass, context) => {
    const seen = new Set<string>();
    pass.pairs.forEach((p, index) => {
      if (seen.has(p.agentModelId)) {
        context.addIssue({
          code: 'custom',
          message: 'A pair appears once.',
          path: ['pairs', index, 'agentModelId'],
        });
      }
      seen.add(p.agentModelId);
    });
  });

/** The hitting runs of the last pass that saw the key. */
export const recommendationObservationsSchema = z
  .array(
    z
      .object({
        runId: canonicalUuidSchema,
        /** The step of the record; null when judging cited none. */
        seq: count.nullable(),
        agentModelId: canonicalUuidSchema,
      })
      .strict(),
  )
  .min(1);

/**
 * The proof that a find or choose problem is true (HLD 7.4). Ship 1 writes
 * the capability route only; route (a) is a model question measured first.
 */
export const recommendationTruthSchema = z.discriminatedUnion('route', [
  z
    .object({
      route: z.literal('capability'),
      /** Whether capabilityKey came from an attached workflow or the workflow-less matcher. */
      source: z.enum(['workflow', 'model']).optional(),
      vaultVersionId: canonicalUuidSchema,
      verdict: z.enum(['proven', 'not_proven']),
      scenarioVersionId: canonicalUuidSchema,
      capabilityKey: z.string().min(1),
      factIds: z.array(canonicalUuidSchema),
    })
    .strict(),
  z
    .object({
      route: z.literal('reason_contradicted'),
      vaultVersionId: canonicalUuidSchema,
      verdict: z.enum(['proven', 'not_proven']),
      reasons: z.array(
        z
          .object({
            runId: canonicalUuidSchema,
            quote: z.string(),
            answer: z.enum(['contradicted', 'supported', 'neither']),
            factIds: z.array(canonicalUuidSchema),
          })
          .strict(),
      ),
    })
    .strict(),
]);

/** What set the current status; who and when are in `audit_events`. */
export const recommendationStatusSetBySchema = z.discriminatedUnion('by', [
  z
    .object({ by: z.literal('pass'), runIds: z.array(canonicalUuidSchema) })
    .strict(),
  z.object({ by: z.literal('recheck'), testId: canonicalUuidSchema }).strict(),
  z.object({ by: z.literal('person') }).strict(),
]);

/** A live Brand Vault fact an edit cites, as checked when it was written. */
const editFactSchema = z.strictObject({
  id: canonicalUuidSchema,
  value: z.string().min(1),
  sourceUrl: z.url(),
  excerpt: z.string().nullable(),
});

/**
 * The edit (database design 4.3, HLD 9): the content itself, every added
 * part citing the live facts it states, or plain steps for a
 * behaviour change, which only a real preview can test. The
 * stored edit is the one tested, copied and read by agents.
 */
export const recommendationEditSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('content'),
    vaultVersionId: canonicalUuidSchema,
    targets: z
      .array(
        z.discriminatedUnion('change', [
          /** A page or response that exists: passages swapped into it. */
          z.strictObject({
            change: z.literal('passages'),
            method: z.string().min(1),
            url: z.url(),
            /** The Brand Vault capture the writer read: the baseline. */
            capturedSha256: z.string().regex(/^[0-9a-f]{64}$/u),
            passages: z
              .array(
                z.strictObject({
                  before: z.string().min(1),
                  after: z.string(),
                  factIds: z.array(canonicalUuidSchema).min(1),
                }),
              )
              .min(1),
          }),
          /** An address agents asked for that answered 404 or 410. */
          z.strictObject({
            change: z.literal('new_file'),
            method: z.string().min(1),
            url: z.url(),
            contentType: z.string().min(1),
            body: z.string().min(1),
            factIds: z.array(canonicalUuidSchema).min(1),
          }),
        ]),
      )
      .min(1),
    facts: z.array(editFactSchema).min(1),
  }),
  z.strictObject({
    kind: z.literal('steps'),
    steps: z.string().min(1),
    needsRealPreview: z.literal(true),
  }),
]);

export type RecommendationStage = z.infer<typeof recommendationStageSchema>;
export type RecommendationWhatHappened = z.infer<
  typeof recommendationWhatHappenedSchema
>;
export type RecommendationShownWhatHappened = z.infer<
  typeof recommendationShownWhatHappenedSchema
>;
export type RecommendationCause = z.infer<typeof recommendationCauseSchema>;
export type RecommendationStatus = z.infer<typeof recommendationStatusSchema>;
export type RecommendationLastPass = z.infer<
  typeof recommendationLastPassSchema
>;
export type RecommendationObservations = z.infer<
  typeof recommendationObservationsSchema
>;
export type RecommendationTruth = z.infer<typeof recommendationTruthSchema>;
export type RecommendationStatusSetBy = z.infer<
  typeof recommendationStatusSetBySchema
>;
export type RecommendationEdit = z.infer<typeof recommendationEditSchema>;

const recommendationStageFilterSchema = z.enum(['find', 'choose', 'use']);

/** Filter the Recommendations list. Use includes sign-up. */
export const recommendationListQuerySchema = paginationQuerySchema
  .extend({
    status: recommendationStatusSchema.optional(),
    q: listSearchSchema.optional(),
    stage: recommendationStageFilterSchema.optional(),
    /**
     * Add each item's `hitRuns`. Opt-in, so a caller that reads the list
     * with a strict schema written before the field gets the shape it knows.
     */
    includeHitRuns: z.stringbool().optional(),
  })
  .strict();
export const recommendationParamsSchema = workspaceParamsSchema
  .extend({ recommendationId: canonicalUuidSchema })
  .strict();

/** The three lines and what sits beside them. */
export const recommendationSummarySchema = z
  .object({
    id: canonicalUuidSchema,
    status: recommendationStatusSchema,
    cameBack: z.boolean(),
    whatHappened: recommendationShownWhatHappenedSchema,
    /** For works only on some pairs: how the failing pairs failed. */
    failedAs: recommendationWhatHappenedSchema.nullable(),
    /** A competitor pick on an ask that named the company's product. */
    switched: z.boolean(),
    /** Null until it is decided; the screen then shows no cause label. */
    cause: recommendationCauseSchema.nullable(),
    stage: recommendationStageSchema,
    surface: simulationSurfaceSchema,
    headline: z.string(),
    line: z.string(),
    affects: z.string(),
    /** The user ask behind a find or choose recommendation, when available. */
    askText: z.string().nullable().optional(),
    mutedReason: z.string().nullable(),
    lastSeenAt: z.iso.datetime(),
    /**
     * The last pass's runs that hit the problem, of the runs that reached
     * its place, over every pair: the list's Impact column. Sent only on a
     * list read with `includeHitRuns=true`.
     */
    hitRuns: z.strictObject({ hit: count, reached: count }).optional(),
    /** The newest test or Recheck; null: Not tested. */
    test: z
      .strictObject({
        recheck: z.boolean(),
        running: z.boolean(),
        /** Null while nothing is judged, and for a Recheck. */
        overall: simulationTestOverallResultSchema.nullable(),
      })
      .nullable(),
  })
  .strict()
  .meta({ id: 'RecommendationSummary' });

const namedPair = z
  .object({
    agentModelId: canonicalUuidSchema,
    name: z.string(),
    reached: count,
    hit: count,
  })
  .strict();

export const recommendationDetailSchema = recommendationSummarySchema
  .extend({
    place: z.string(),
    daysSeen: count,
    pairs: z.array(namedPair),
    choices: z.array(z.object({ product: z.string(), runs: count }).strict()),
    choseProduct: z.array(
      z
        .object({
          agentModelId: canonicalUuidSchema,
          name: z.string(),
          runs: count,
          chose: count,
        })
        .strict(),
    ),
    /** For a find or choose problem: the live capability that proves it true. */
    proof: z
      .object({
        capabilityKey: z.string(),
        factIds: z.array(canonicalUuidSchema),
      })
      .strict()
      .nullable(),
    runs: z.array(
      z
        .object({
          runId: canonicalUuidSchema,
          seq: count.nullable(),
          name: z.string(),
        })
        .strict(),
    ),
    /** Copy prompt for your coding agent: the tested fix once a test helped, else evidence only. */
    prompt: z.string(),
    /** Null until an edit passed every check. */
    edit: recommendationEditSchema.nullable(),
    /** The newest test or Recheck in full, with each pair's name. */
    newestTest: z
      .strictObject({
        id: canonicalUuidSchema,
        recheck: z.boolean(),
        running: z.boolean(),
        runsPerSide: z.number().int().positive(),
        result: simulationTestResultSchema
          .extend({
            pairs: z.array(
              simulationTestPairResultSchema.extend({ name: z.string() }),
            ),
          })
          .nullable(),
      })
      .nullable(),
    /** Measured after you ship, once the page changed. */
    afterShipping: z
      .strictObject({
        placeChangedAt: z.iso.datetime(),
        pairs: z.array(
          z.strictObject({
            agentModelId: canonicalUuidSchema,
            name: z.string(),
            before: z.strictObject({ done: count, runs: count }),
            after: z.strictObject({ done: count, runs: count }),
            finish: z.enum(['helped', 'worse', 'no_clear_change']),
            steps: z.enum(['helped', 'worse', 'no_clear_change']).nullable(),
            tokens: z.enum(['helped', 'worse', 'no_clear_change']).nullable(),
            /** Models or agent versions that changed between the windows. */
            changes: z.array(
              z.strictObject({
                from: z.string(),
                to: z.string(),
                on: z.iso.datetime(),
              }),
            ),
          }),
        ),
      })
      .nullable(),
    /**
     * What a person can start now (HLD 4.3): the runs one press
     * spends, or null when it is not offered.
     */
    actions: z.strictObject({
      runTest: count.nullable(),
      addRuns: count.nullable(),
      recheck: count.nullable(),
    }),
  })
  .strict()
  .meta({ id: 'RecommendationDetail' });

/** The Recheck and the number of runs it launched. */
export const recommendationTestStartedSchema = z
  .strictObject({ testId: canonicalUuidSchema, runs: count })
  .meta({ id: 'RecommendationTestStarted' });
export type RecommendationTestStarted = z.infer<
  typeof recommendationTestStartedSchema
>;

export const recommendationMuteReasonSchema = z.string().trim().min(1);

export const recommendationMuteBodySchema = z
  .strictObject({ reason: recommendationMuteReasonSchema.optional() })
  .optional();

export const recommendationsBadgeResponseSchema = z.object({
  open: z.number().int().nonnegative(),
});

export type RecommendationsBadgeResponse = z.infer<
  typeof recommendationsBadgeResponseSchema
>;

export const recommendationListResponseSchema = z
  .strictObject({
    items: z.array(recommendationSummarySchema),
    nextCursor: cursorSchema.nullable(),
    counts: z.strictObject({
      status: z.record(recommendationStatusSchema, count),
      stage: z.record(recommendationStageFilterSchema, count),
    }),
  })
  .meta({ id: 'RecommendationListResponse' });
export type RecommendationListQuery = z.infer<
  typeof recommendationListQuerySchema
>;
export type RecommendationSummary = z.infer<typeof recommendationSummarySchema>;
export type RecommendationDetail = z.infer<typeof recommendationDetailSchema>;
export type RecommendationMuteBody = z.infer<
  typeof recommendationMuteBodySchema
>;
export type RecommendationListResponse = z.infer<
  typeof recommendationListResponseSchema
>;
