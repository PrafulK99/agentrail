import { z } from 'zod';
import {
  READINESS_GRADES,
  readinessCheckStatusSchema,
  readinessLayerSchema,
} from '@agentrail/readiness-contracts';

import {
  adminReasonCodeSchema,
  supportReferenceSchema,
} from '../support-reference.js';
import {
  canonicalDateTimeSchema,
  canonicalEmailSchema,
  canonicalUuidSchema,
  cursorSchema,
  displayNameSchema,
  paginatedResponseSchema,
  websiteInputSchema,
} from '../auth-tenancy/common.js';
import { agentReadinessScanStateSchema } from './scan-reads.js';
import {
  AGENT_READINESS_SCAN_ENDINGS,
  agentReadinessScanStepSchema,
} from './scans.js';

/**
 * The public leaderboard: companies ranked by
 * the score of their latest public scan that has one. Anyone reads the
 * ranking, a company and the categories without signing in; operators keep
 * the companies and categories through the admin routes.
 */

/**
 * Curated by operators, or community: first scanned by a visitor.
 */
export const LEADERBOARD_COMPANY_SOURCES = ['curated', 'community'] as const;

/**
 * How a public scan was started: by the schedule, an operator's rescan, or a
 * visitor scanning an address from the leaderboard.
 */
export const AGENT_READINESS_PUBLIC_SCAN_TRIGGERS = [
  'scheduled',
  'operator_rescan',
  'visitor',
] as const;

const score = z.number().int().min(0).max(100);

/** A category's name in a link: "Payments & Fintech" is `payments-fintech`. */
const categorySlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .max(120);

export const leaderboardCategorySchema = z
  .object({
    id: canonicalUuidSchema,
    name: z.string().min(1),
    slug: categorySlugSchema,
  })
  .strict()
  .meta({ id: 'LeaderboardCategory' });

export const leaderboardCategoryListSchema = z
  .object({ items: z.array(leaderboardCategorySchema) })
  .strict()
  .meta({ id: 'LeaderboardCategoryList' });

const companyReferenceSchema = z
  .object({
    id: canonicalUuidSchema,
    name: z.string().min(1),
    /** The address its public scans read. */
    website: z.url(),
    /** Its website's host without a leading `www.`: its page's address. */
    domain: z.string().min(1),
    /** Null for a community entry until its scored scan or an operator gives it one. */
    category: leaderboardCategorySchema.nullable(),
    source: z.enum(LEADERBOARD_COMPANY_SOURCES),
  })
  .strict()
  .meta({ id: 'LeaderboardCompanyReference' });

/**
 * The "include community" switch. Without it only curated
 * companies are ranked, and every rank, total and 7-day change is over them
 * alone; with it, community entries are ranked with them.
 */
const communitySchema = z.enum(['include']).optional();

/** The columns the ranking can be shown in the order of. */
export const LEADERBOARD_SORTS = [
  'score',
  'company',
  'category',
  'scanned',
] as const;

export const LEADERBOARD_ORDERS = ['asc', 'desc'] as const;

/**
 * The ranking. `category` ranks within one. `q` keeps the companies
 * whose name or domain holds it, whatever the letter case, and each keeps its
 * rank. `sort` and `order` choose the order shown -- by default score, highest
 * first; company and category A to Z; scanned, newest first -- and never
 * change a rank. Equal values are ordered by company name.
 */
export const leaderboardQuerySchema = z
  .object({
    category: categorySlugSchema.optional(),
    community: communitySchema,
    q: z.string().trim().min(1).max(120).optional(),
    sort: z.enum(LEADERBOARD_SORTS).default('score'),
    order: z.enum(LEADERBOARD_ORDERS).optional(),
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .meta({ id: 'LeaderboardQuery' });

/** One ranked company. */
export const leaderboardRowSchema = z
  .object({
    /** Equal scores share a rank: 1, 2, 2, 4. */
    rank: z.number().int().positive(),
    company: companyReferenceSchema,
    /** The score of the company's latest public scan that has one. */
    score,
    grade: z.enum(READINESS_GRADES),
    /**
     * The score now less its score 7 days ago: that of its latest scored
     * public scan that ended 7 or more days ago. Null when it had none.
     */
    scoreChange7d: z.number().int().nullable(),
    /**
     * Its rank 7 days ago less its rank now, so moving up is positive. Null
     * when it had no score 7 days ago.
     */
    rankChange7d: z.number().int().nullable(),
    /** Its first scored public scan ended within the last 7 days. */
    newThisWeek: z.boolean(),
    /** When the scan behind the score ended. */
    scannedAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'LeaderboardRow' });

export const leaderboardResponseSchema = z
  .object({
    items: z.array(leaderboardRowSchema),
    nextCursor: cursorSchema.nullable(),
    /** The ranked companies in this category and search, over every page. */
    total: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ id: 'Leaderboard' });

export const leaderboardCompanyParamsSchema = z
  .object({ domain: z.string().min(1).max(253) })
  .strict()
  .meta({ id: 'LeaderboardCompanyParams' });

/**
 * The switch the ranking was read with, so a company's ranks match the list
 * the visitor came from. A community entry is always ranked with community
 * entries included: it has no rank among curated companies alone.
 */
export const leaderboardCompanyQuerySchema = z
  .object({ community: communitySchema })
  .strict()
  .meta({ id: 'LeaderboardCompanyQuery' });

/** A layer of the company's current scan: its score out of its weight. */
const leaderboardLayerSchema = z
  .object({
    id: readinessLayerSchema,
    weight: z.number().int().positive(),
    /** Null when no check of the layer applied (N/A), never 0. */
    score: z.number().int().nonnegative().nullable(),
  })
  .strict();

/**
 * A check of the company's current scan, as anyone may see it: its name and
 * how it went. What it looked at, its findings and how to fix it are what a
 * workspace sees of its own scan.
 */
const leaderboardCheckSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    layer: readinessLayerSchema,
    tier: z.enum(['required', 'recommended', 'emerging']),
    /** Emerging and beta checks run and show, but never count. */
    label: z.enum(['emerging', 'beta']).nullable(),
    /** A bonus check adds what it earns and never lowers the score. */
    bonus: z.boolean(),
    status: readinessCheckStatusSchema,
    earned: z.number().nonnegative(),
    points: z.number().int().nonnegative(),
  })
  .strict();

/** A check's status and the points it earned, in one scan. */
const leaderboardCheckStateSchema = z
  .object({
    status: readinessCheckStatusSchema,
    earned: z.number().nonnegative(),
  })
  .strict();

/** One scored public scan of the company. */
const leaderboardScoreHistoryEntrySchema = z
  .object({
    /** When the scan ended. */
    scannedAt: canonicalDateTimeSchema,
    score,
    grade: z.enum(READINESS_GRADES),
  })
  .strict();

/**
 * What changed since the company's scored public scan before its current one,
 * as anyone may read it: the score, grade and rank change. A stored
 * result is read only under the current scoring method, so both scans were
 * scored by it.
 */
const leaderboardPreviousScanSchema = z
  .object({
    /** When that scan ended. */
    scannedAt: canonicalDateTimeSchema,
    /** Its grade then. */
    grade: z.enum(READINESS_GRADES),
    /** The score now less its score then. */
    scoreChange: z.number().int(),
    /**
     * Its rank then less its rank now, so moving up is positive. Its rank
     * then is over the ranked companies' scores as they stood when that scan
     * ended.
     */
    rankChange: z.number().int(),
  })
  .strict();

/**
 * A listed company, as anyone may read it: its ranks, its 7-day changes, the
 * score, grade and rank change since its previous scan, and its current
 * scan's summary, layers and checks. It shows less than a workspace sees of its own
 * scan. A company with no scored scan yet is listed but not ranked,
 * so every field from `score` on is null.
 */
export const leaderboardCompanySchema = z
  .object({
    id: canonicalUuidSchema,
    name: z.string().min(1),
    website: z.url(),
    domain: z.string().min(1),
    /** Null for a community entry until its scored scan or an operator gives it one. */
    category: leaderboardCategorySchema.nullable(),
    source: z.enum(LEADERBOARD_COMPANY_SOURCES),
    score: score.nullable(),
    grade: z.enum(READINESS_GRADES).nullable(),
    /** Over every ranked company (`community`), not within its category. */
    rank: z.number().int().positive().nullable(),
    /** How many companies are ranked, of which this is `rank`. */
    rankedCompanies: z.number().int().positive().nullable(),
    /** Null also when it has no category. */
    categoryRank: z.number().int().positive().nullable(),
    categoryRankedCompanies: z.number().int().positive().nullable(),
    /** As the ranking's, over every ranked company. */
    scoreChange7d: z.number().int().nullable(),
    rankChange7d: z.number().int().nullable(),
    newThisWeek: z.boolean().nullable(),
    scannedAt: canonicalDateTimeSchema.nullable(),
    /** Null also when the current scan is its first scored one. */
    previousScan: leaderboardPreviousScanSchema.nullable(),
    /**
     * One sentence on its current scan, written when it was scored; null
     * also when no summary could be written for that scan.
     */
    summary: z.string().min(1).nullable(),
    layers: z.array(leaderboardLayerSchema).nullable(),
    checks: z.array(leaderboardCheckSchema).nullable(),
  })
  .strict()
  .meta({ id: 'LeaderboardCompany' });

/**
 * A listed company's score history and which checks changed since its
 * previous scan, for a signed-in person only.
 */
export const leaderboardCompanyHistorySchema = z
  .object({
    /** Every scored public scan, oldest first; the current one is last. */
    scoreHistory: z.array(leaderboardScoreHistoryEntrySchema),
    /**
     * Every check whose status or earned points changed since the previous
     * scored scan, in the current scan's order; null when the current scan is
     * its first. A check whose own version changed is not compared.
     */
    checkChanges: z
      .array(
        z
          .object({
            id: z.string().min(1),
            name: z.string().min(1),
            from: leaderboardCheckStateSchema,
            to: leaderboardCheckStateSchema,
          })
          .strict(),
      )
      .nullable(),
  })
  .strict()
  .meta({ id: 'LeaderboardCompanyHistory' });

// Scanning a site: anyone starts a public scan of an
// address, without signing in, and reads it until it ends.

/**
 * An address to scan: a website, an MCP server or an MCP App. `email`, when
 * given, is told once when the scan ends, however it ends.
 */
export const leaderboardScanRequestSchema = z
  .object({
    url: websiteInputSchema,
    email: canonicalEmailSchema.optional(),
  })
  .strict()
  .meta({ id: 'LeaderboardScanRequest' });

/**
 * The scan started, or the address's company's scan already waiting, running
 * or being scored: `started` says which. `domain` is the company's
 * page.
 */
export const leaderboardScanStartSchema = z
  .object({
    started: z.boolean(),
    scan: z
      .object({
        id: canonicalUuidSchema,
        state: agentReadinessScanStateSchema,
      })
      .strict(),
    domain: z.string().min(1),
  })
  .strict()
  .meta({ id: 'LeaderboardScanStart' });

export const leaderboardScanParamsSchema = z
  .object({ scanId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'LeaderboardScanParams' });

/**
 * One step a public scan reached, and when the API heard of it: the moment
 * that part began.
 */
export const leaderboardScanEventSchema = z
  .object({ step: agentReadinessScanStepSchema, at: canonicalDateTimeSchema })
  .strict()
  .meta({ id: 'LeaderboardScanEvent' });

/**
 * A public scan as it stands, read until `state` is `ended`.
 * `score` and `grade` are set when it ended `finished`; `cause` is our own
 * sentence of how it ended. `events` are the steps it reached, oldest first;
 * the newest is where it is now. `state` is the truth: a scan started before
 * steps were kept has only the later ones.
 */
export const leaderboardScanSchema = z
  .object({
    id: canonicalUuidSchema,
    state: agentReadinessScanStateSchema,
    ending: z.enum(AGENT_READINESS_SCAN_ENDINGS).nullable(),
    cause: z.string().min(1).nullable(),
    domain: z.string().min(1),
    score: score.nullable(),
    grade: z.enum(READINESS_GRADES).nullable(),
    endedAt: canonicalDateTimeSchema.nullable(),
    events: z.array(leaderboardScanEventSchema),
  })
  .strict()
  .meta({ id: 'LeaderboardScan' });

// The admin panel's leaderboard routes. Never served to a customer and never
// in the public API description.

/**
 * What belongs in a category, in one line: the model that categorises a
 * community entry reads it beside the name.
 */
const categoryDescriptionSchema = z.string().trim().min(1);

export const adminLeaderboardCategoryRequestSchema = z
  .object({
    name: displayNameSchema,
    description: categoryDescriptionSchema.optional(),
  })
  .strict()
  .meta({ id: 'AdminLeaderboardCategoryRequest' });

export const adminLeaderboardCategoryParamsSchema = z
  .object({ categoryId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AdminLeaderboardCategoryParams' });

/** A category's description; its name makes its link, so it is not changed. */
export const adminLeaderboardCategoryUpdateSchema = z
  .object({ description: categoryDescriptionSchema })
  .strict()
  .meta({ id: 'AdminLeaderboardCategoryUpdate' });

export const adminLeaderboardCategorySchema = leaderboardCategorySchema
  .extend({
    /** Null until an operator writes one; the model then reads the name alone. */
    description: z.string().min(1).nullable(),
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'AdminLeaderboardCategory' });

export const adminLeaderboardCategoryListSchema = z
  .object({ items: z.array(adminLeaderboardCategorySchema) })
  .strict()
  .meta({ id: 'AdminLeaderboardCategoryList' });

export const adminLeaderboardCompanySchema = z
  .object({
    id: canonicalUuidSchema,
    name: z.string().min(1),
    website: z.url(),
    /** Null for a community entry until its scored scan or an operator gives it one. */
    category: leaderboardCategorySchema.nullable(),
    source: z.enum(LEADERBOARD_COMPANY_SOURCES),
    /** The latest public scan that has a score, and that score. */
    currentScanId: canonicalUuidSchema.nullable(),
    currentScore: score.nullable(),
    /** Set once an operator removed it; a removed company is not shown. */
    removedAt: canonicalDateTimeSchema.nullable(),
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'AdminLeaderboardCompany' });

/** Newest first. */
export const adminLeaderboardCompanyListQuerySchema = z
  .object({
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .meta({ id: 'AdminLeaderboardCompanyListQuery' });

export const adminLeaderboardCompanyListSchema = paginatedResponseSchema(
  adminLeaderboardCompanySchema,
  'AdminLeaderboardCompanyList',
);

export const adminLeaderboardCompanyParamsSchema = z
  .object({ companyId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AdminLeaderboardCompanyParams' });

const companyInputSchema = z
  .object({
    name: displayNameSchema,
    website: websiteInputSchema,
    categoryId: canonicalUuidSchema,
  })
  .strict();

/** One company or many at once. */
export const adminLeaderboardCompaniesRequestSchema = z
  .object({ companies: z.array(companyInputSchema).min(1) })
  .strict()
  .meta({ id: 'AdminLeaderboardCompaniesRequest' });

/**
 * The companies added -- a removed company whose domain was sent comes back
 * among them, with its own id -- and those refused because their domain is
 * already listed, named as they were sent.
 */
export const adminLeaderboardCompaniesResultSchema = z
  .object({
    added: z.array(adminLeaderboardCompanySchema),
    refused: z.array(
      z
        .object({
          name: z.string().min(1),
          /** As a scan would read it. */
          website: z.url(),
          reason: z.literal('website_listed'),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'AdminLeaderboardCompaniesResult' });

export const adminLeaderboardCompanyUpdateSchema = z
  .object({
    name: displayNameSchema.optional(),
    categoryId: canonicalUuidSchema.optional(),
  })
  .strict()
  .meta({ id: 'AdminLeaderboardCompanyUpdate' });

/** Why an operator removed a company: recorded on its audit fact. */
export const adminLeaderboardRemovalRequestSchema = z
  .object({
    reasonCode: adminReasonCodeSchema,
    ticketRef: supportReferenceSchema.nullable(),
  })
  .strict()
  .meta({ id: 'AdminLeaderboardRemovalRequest' });

/**
 * The scan an operator's rescan started, or the company's scan already
 * waiting, running or being scored.
 */
export const adminLeaderboardRescanSchema = z
  .object({
    started: z.boolean(),
    scan: z
      .object({
        id: canonicalUuidSchema,
        state: agentReadinessScanStateSchema,
        trigger: z.enum(AGENT_READINESS_PUBLIC_SCAN_TRIGGERS),
        createdAt: canonicalDateTimeSchema,
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'AdminLeaderboardRescan' });

export type LeaderboardQuery = z.infer<typeof leaderboardQuerySchema>;
export type LeaderboardCompanyQuery = z.infer<
  typeof leaderboardCompanyQuerySchema
>;
export type LeaderboardScanRequest = z.infer<
  typeof leaderboardScanRequestSchema
>;
export type LeaderboardScanStart = z.infer<typeof leaderboardScanStartSchema>;
export type LeaderboardScan = z.infer<typeof leaderboardScanSchema>;
export type LeaderboardScanEvent = z.infer<typeof leaderboardScanEventSchema>;
export type LeaderboardRow = z.infer<typeof leaderboardRowSchema>;
export type LeaderboardCompany = z.infer<typeof leaderboardCompanySchema>;
export type LeaderboardCompanyHistory = z.infer<
  typeof leaderboardCompanyHistorySchema
>;
export type LeaderboardCategory = z.infer<typeof leaderboardCategorySchema>;
export type AdminLeaderboardCategory = z.infer<
  typeof adminLeaderboardCategorySchema
>;
export type AdminLeaderboardCategoryRequest = z.infer<
  typeof adminLeaderboardCategoryRequestSchema
>;
export type AdminLeaderboardCategoryUpdate = z.infer<
  typeof adminLeaderboardCategoryUpdateSchema
>;
export type AdminLeaderboardCompany = z.infer<
  typeof adminLeaderboardCompanySchema
>;
export type AdminLeaderboardCompaniesRequest = z.infer<
  typeof adminLeaderboardCompaniesRequestSchema
>;
export type AdminLeaderboardCompaniesResult = z.infer<
  typeof adminLeaderboardCompaniesResultSchema
>;
export type AdminLeaderboardCompanyUpdate = z.infer<
  typeof adminLeaderboardCompanyUpdateSchema
>;
export type AdminLeaderboardRemovalRequest = z.infer<
  typeof adminLeaderboardRemovalRequestSchema
>;
export type AdminLeaderboardRescan = z.infer<
  typeof adminLeaderboardRescanSchema
>;
