import { z } from 'zod';
import {
  AGENT_READINESS_COVERAGES,
  READINESS_GRADES,
  agentReadinessFindingSchema,
  agentReadinessObservationSchema,
  agentReadinessOutcomeSchema,
  agentReadinessSurfaceSchema,
  readinessCheckStatusSchema,
  readinessLayerSchema,
  readinessMethodSchema,
  readinessRelationshipSchema,
  readinessScanKindSchema,
} from '@agentrail/readiness-contracts';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  cursorSchema,
  listSearchSchema,
  paginationQuerySchema,
  pageNumberResponseSchema,
  paginatedResponseSchema,
} from '../auth-tenancy/common.js';
import { AGENT_READINESS_SCAN_ENDINGS } from './scans.js';

/**
 * What a member reads about a workspace's scans, and the few things a member
 * or admin does to them.
 *
 * A scan is `waiting` until a worker takes it, `running` until the worker
 * reports, `scoring` while a finished scan is scored, and `ended` with one of
 * four endings. Only a scan that ended `finished` has a score; one that ended
 * `sign_in_required` was of an MCP server or MCP App that asks for sign-in.
 */
export const AGENT_READINESS_SCAN_STATES = [
  'waiting',
  'running',
  'scoring',
  'ended',
] as const;

/** How a scan was started: by the schedule, "Scan now", or saving settings. */
export const AGENT_READINESS_SCAN_TRIGGERS = [
  'scheduled',
  'scan_now',
  'settings_saved',
] as const;

export const agentReadinessScanStateSchema = z.enum(
  AGENT_READINESS_SCAN_STATES,
);
export const agentReadinessScanTriggerSchema = z.enum(
  AGENT_READINESS_SCAN_TRIGGERS,
);

export const agentReadinessWorkspaceParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AgentReadinessWorkspaceParams' });

export const agentReadinessScanParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, scanId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AgentReadinessScanParams' });

export const agentReadinessEvidenceParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    scanId: canonicalUuidSchema,
    evidenceId: z.string().min(1).max(8_192),
  })
  .strict()
  .meta({ id: 'AgentReadinessEvidenceParams' });

export const agentReadinessScanSchema = z
  .object({
    id: canonicalUuidSchema,
    state: agentReadinessScanStateSchema,
    /** Set once the worker reports; a scan being scored already says `finished`. */
    ending: z.enum(AGENT_READINESS_SCAN_ENDINGS).nullable(),
    /** In the words of whatever ended the scan. */
    endingCause: z.string().min(1).nullable(),
    trigger: agentReadinessScanTriggerSchema,
    /** A whole number, present only when the scan ended `finished`. */
    score: z.number().int().min(0).max(100).nullable(),
    /** The score's grade; null exactly when the score is. */
    grade: z.enum(READINESS_GRADES).nullable(),
    /** How far the collector got; null when it did not end by itself. */
    coverage: z.enum(AGENT_READINESS_COVERAGES).nullable(),
    /** The URLs the scan was given, fixed when a worker took it; empty before that. */
    surfaces: z.array(agentReadinessSurfaceSchema),
    createdAt: canonicalDateTimeSchema,
    claimedAt: canonicalDateTimeSchema.nullable(),
    endedAt: canonicalDateTimeSchema.nullable(),
  })
  .strict()
  .meta({ id: 'AgentReadinessScan' });

/** A cursor page of scans: what agents read through `readiness_list_scans`. */
export const agentReadinessScanListResponseSchema = paginatedResponseSchema(
  agentReadinessScanSchema,
  'AgentReadinessScanList',
);

/** One numbered page of the scan history, with the workspace's scan count. */
export const agentReadinessScanPageSchema = pageNumberResponseSchema(
  agentReadinessScanSchema,
  'AgentReadinessScanPage',
);

/** A finding, addressed `<scanId>:<index>` so a fix prompt can name it. */
export const agentReadinessScanFindingSchema = agentReadinessFindingSchema
  .extend({
    findingId: z.string().regex(/^[0-9a-f-]{36}:\d{1,7}$/),
    resourceUrl: z
      .url({ protocol: /^https?$/ })
      .max(2_048)
      .nullable(),
  })
  .meta({ id: 'AgentReadinessScanFinding' });

const fixStepSchema = z
  .object({
    steps: z.string().min(1),
    reference: z.url(),
    caveat: z.string().min(1),
  })
  .strict();

/**
 * A check as the readiness page shows it: what the scan recorded, plus its
 * name, what it looks at, its detail sentence and fix steps, worked out on
 * read from the check's id and the reason the scan recorded.
 */
export const agentReadinessScanCheckSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    layer: readinessLayerSchema,
    tier: z.enum(['required', 'recommended', 'emerging']),
    /** Emerging and beta checks run and show, but never count. */
    label: z.enum(['emerging', 'beta']).nullable(),
    /** A bonus check adds what it earns and never lowers the score. */
    bonus: z.boolean(),
    whatWeChecked: z.string().min(1),
    status: readinessCheckStatusSchema,
    earned: z.number().nonnegative(),
    points: z.number().int().nonnegative(),
    /** How many points the score would gain if this check passed. */
    fixGain: z.number().int().nonnegative().nullable(),
    detail: z.string().min(1),
    fix: z.array(fixStepSchema),
    /** The ids of this check's findings in `findings`. */
    findingIds: z.array(z.string().min(1)),
  })
  .strict()
  .meta({ id: 'AgentReadinessScanCheck' });

/** One of the earlier check families: shown as "Other checks", never counted. */
export const agentReadinessOtherCheckSchema = z
  .object({
    id: z.string().min(1),
    /** Null when the engine no longer has the family. */
    name: z.string().min(1).nullable(),
    fix: z.array(fixStepSchema),
  })
  .strict()
  .meta({ id: 'AgentReadinessOtherCheck' });

/**
 * A scan and, once it is scored, its result. Not-applicable checks are left
 * out of the score; under method 3 a couldn't-check whose read failed counts
 * at none of its points (method 2 left every couldn't-check out).
 */
export const agentReadinessScanDetailSchema = z
  .object({
    scan: agentReadinessScanSchema,
    result: z
      .object({
        method: readinessMethodSchema,
        scanKind: readinessScanKindSchema,
        score: z.number().int().min(0).max(100),
        grade: z.enum(READINESS_GRADES),
        /**
         * One sentence on the strongest layer and the biggest misses, written
         * from this scan's own results when it was scored; null when it could
         * not be written.
         */
        summary: z.string().min(1).nullable(),
        layers: z.array(
          z
            .object({
              id: readinessLayerSchema,
              weight: z.number().int().positive(),
              /** The layer's result on its weight, a whole number; null when it had no possible points (N/A). */
              score: z.number().int().nonnegative().nullable(),
              earned: z.number().nonnegative(),
              possible: z.number().nonnegative(),
            })
            .strict(),
        ),
        checks: z.array(agentReadinessScanCheckSchema),
        otherChecks: z.array(agentReadinessOtherCheckSchema),
        findings: z.array(agentReadinessScanFindingSchema),
        pageCoverage: z
          .object({
            captured: z.number().int().nonnegative(),
            found: z.number().int().nonnegative(),
            complete: z.number().int().nonnegative(),
            incomplete: z.number().int().nonnegative(),
            rendered: z.number().int().nonnegative(),
          })
          .strict(),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .meta({ id: 'AgentReadinessScanDetail' });

/**
 * A page by its URL, or a resource with none (a DNS record, a protocol) by
 * its id.
 */
const mappedAddress = {
  url: z
    .url({ protocol: /^https?$/ })
    .max(2_048)
    .nullable(),
  /** Set only when there is no URL. */
  resourceId: z.string().min(1).max(8_192).nullable(),
};

export const agentReadinessResourceMapFiltersSchema = z
  .object({
    host: z.string().trim().min(1).optional(),
    fetched: z.boolean().optional(),
    q: listSearchSchema.optional(),
  })
  .strict();

export const agentReadinessResourceMapQuerySchema = paginationQuerySchema
  .extend({
    ...agentReadinessResourceMapFiltersSchema.shape,
    fetched: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .meta({ id: 'AgentReadinessResourceMapQuery' });

export type AgentReadinessResourceMapQuery = z.output<
  typeof agentReadinessResourceMapQuerySchema
>;

/**
 * A scan's pages and what each links to, a page of rows at a time. The scan
 * requests a URL in several ways (as HTML, in a browser, as JSON), and each
 * way is a resource of its own; a row is one URL, with every link any of
 * them made, each once. Rows come in URL order, then the resources with no
 * URL by id.
 */
export const agentReadinessResourceMapSchema = z
  .object({
    items: z.array(
      z
        .object({
          ...mappedAddress,
          /**
           * Whether the scan got an answer for it, a 404 included. False when
           * it was only named, held back (another site, a path robots.txt
           * disallows), still queued when the time ran out, or never answered.
           */
          fetched: z.boolean(),
          links: z.array(
            z
              .object({
                ...mappedAddress,
                relation: readinessRelationshipSchema.shape.relation,
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    nextCursor: cursorSchema.nullable(),
    /** Search totals before the host, fetched and cursor filters. */
    counts: z
      .object({
        all: z.number().int().nonnegative(),
        fetched: z.number().int().nonnegative(),
        notFetched: z.number().int().nonnegative(),
      })
      .strict(),
    /** Groups after search and the fetched filter, sorted by host. */
    hosts: z.array(
      z
        .object({
          host: z.string().min(1),
          pages: z.number().int().nonnegative(),
          fetched: z.number().int().nonnegative(),
        })
        .strict(),
    ),
    /** How many rows match all filters, before pagination. */
    total: z.number().int().nonnegative(),
    /** False when the scan did not reach every page it found. */
    graphComplete: z.boolean(),
  })
  .strict()
  .meta({ id: 'AgentReadinessResourceMap' });

/** One observation, whole: what was requested and what came back. */
export const agentReadinessEvidenceSchema = agentReadinessObservationSchema;

export const agentReadinessComparisonQuerySchema = z
  .object({ from: canonicalUuidSchema, to: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AgentReadinessComparisonQuery' });

/** The resource's URL, from the scan the row was read from. */
const comparedResourceUrlSchema = z
  .url({ protocol: /^https?$/ })
  .max(2_048)
  .nullable();

/** The check's name in the current engine; null when it no longer has it. */
const comparedCheckNameSchema = z.string().min(1).nullable();

const comparedFindingSchema = z
  .object({
    checkId: z.string().min(1),
    checkName: comparedCheckNameSchema,
    checkVersion: z.string().min(1),
    resourceId: z.string().min(1),
    resourceUrl: comparedResourceUrlSchema,
    outcome: agentReadinessOutcomeSchema,
    reasonCode: z.string().min(1),
  })
  .strict();

const comparedCheckStateSchema = z
  .object({
    status: readinessCheckStatusSchema,
    earned: z.number().nonnegative(),
  })
  .strict();

/**
 * Two scored scans. Scored by the same method, they compare check by check
 * and finding by finding; scored by different methods, they say so, give
 * both scores and compare only the earlier families' findings, which both
 * have. A finding is one check on one resource; a pair of findings is
 * compared only when the check's version is the same in both, otherwise it
 * is listed as not compared.
 */
export const agentReadinessComparisonSchema = z
  .object({
    from: canonicalUuidSchema,
    to: canonicalUuidSchema,
    /** The scans were given different website URLs. */
    targetsDiffer: z.boolean(),
    /** The scans were scored by different methods: no check is compared. */
    methodsDiffer: z.boolean(),
    fromScore: z.number().int().min(0).max(100),
    toScore: z.number().int().min(0).max(100),
    /** Checks whose status or points changed; empty when the methods differ. */
    checkChanges: z.array(
      z
        .object({
          checkId: z.string().min(1),
          checkName: comparedCheckNameSchema,
          from: comparedCheckStateSchema,
          to: comparedCheckStateSchema,
        })
        .strict(),
    ),
    appeared: z.array(comparedFindingSchema),
    disappeared: z.array(comparedFindingSchema),
    changed: z.array(
      z
        .object({
          checkId: z.string().min(1),
          checkName: comparedCheckNameSchema,
          checkVersion: z.string().min(1),
          resourceId: z.string().min(1),
          resourceUrl: comparedResourceUrlSchema,
          from: agentReadinessOutcomeSchema,
          to: agentReadinessOutcomeSchema,
          reasonCode: z.string().min(1),
        })
        .strict(),
    ),
    notCompared: z.array(
      z
        .object({
          checkId: z.string().min(1),
          checkName: comparedCheckNameSchema,
          resourceId: z.string().min(1),
          resourceUrl: comparedResourceUrlSchema,
          fromVersion: z.string().min(1),
          toVersion: z.string().min(1),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'AgentReadinessComparison' });

/** The findings a member selected, by the ids a scan's detail gives them. */
export const agentReadinessFixRequestSchema = z
  .object({
    findingIds: z.array(z.string().regex(/^[0-9a-f-]{36}:\d{1,7}$/)).min(1),
  })
  .strict()
  .meta({ id: 'AgentReadinessFixRequest' });

export const agentReadinessFixPromptSchema = z
  .object({ prompt: z.string().min(1) })
  .strict()
  .meta({ id: 'AgentReadinessFixPrompt' });

export type AgentReadinessScanState = z.infer<
  typeof agentReadinessScanStateSchema
>;
export type AgentReadinessScanTrigger = z.infer<
  typeof agentReadinessScanTriggerSchema
>;
export type AgentReadinessScanView = z.infer<typeof agentReadinessScanSchema>;
export type AgentReadinessScanList = z.infer<
  typeof agentReadinessScanListResponseSchema
>;
export type AgentReadinessScanPage = z.infer<
  typeof agentReadinessScanPageSchema
>;
export type AgentReadinessScanDetail = z.infer<
  typeof agentReadinessScanDetailSchema
>;
export type AgentReadinessScanCheck = z.infer<
  typeof agentReadinessScanCheckSchema
>;
export type AgentReadinessOtherCheck = z.infer<
  typeof agentReadinessOtherCheckSchema
>;
export type AgentReadinessScanFinding = z.infer<
  typeof agentReadinessScanFindingSchema
>;
export type AgentReadinessResourceMap = z.infer<
  typeof agentReadinessResourceMapSchema
>;
export type AgentReadinessComparison = z.infer<
  typeof agentReadinessComparisonSchema
>;
export type AgentReadinessFixRequest = z.infer<
  typeof agentReadinessFixRequestSchema
>;
