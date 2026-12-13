import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  pageNumberQueryShape,
  pageNumberResponseSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
  searchTextSchema,
} from './auth-tenancy/common.js';

// Agent feedback. Each list is the spec's
// closed set, and each matches its PostgreSQL enum (proven by the API's
// contracts-database-enum-parity test).

/** A project accepts reports, or an Admin paused it. */
export const FEEDBACK_PROJECT_STATUSES = ['accepting', 'paused'] as const;
/**
 * How many reports a project accepts an hour and a day unless Agentrail
 * raised its limits, and the most it may raise them to.
 */
export const FEEDBACK_REPORT_LIMITS = { perHour: 600, perDay: 5_000 } as const;
export const FEEDBACK_REPORT_LIMITS_MAX = {
  perHour: 60_000,
  perDay: 500_000,
} as const;
export const FEEDBACK_OUTCOMES = ['succeeded', 'friction', 'blocked'] as const;
export const FEEDBACK_CATEGORIES = [
  'documentation',
  'missing_capability',
  'error',
  'confusing_output',
  'access',
  'other',
] as const;
export const feedbackProjectSurfaceSchema = z.enum([
  'web',
  'api',
  'mcp',
  'cli',
]);
export type FeedbackProjectSurface = z.infer<
  typeof feedbackProjectSurfaceSchema
>;

export const FEEDBACK_SURFACES = ['web', 'api', 'mcp', 'cli', 'other'] as const;
/** How a report reached Agentrail. */
export const FEEDBACK_ROUTES = [
  'hosted_form',
  'endpoint',
  'forwarded',
] as const;
/** What Agentrail verified about who sent a report. */
export const FEEDBACK_PROVENANCES = [
  'customer',
  'verified_agent',
  'unverified',
] as const;
/** The kinds of credential replaced in a report before it is stored. */
export const FEEDBACK_REDACTION_KINDS = [
  'private_key',
  'bearer_token',
  'jwt',
  'api_key',
  'assigned_secret',
] as const;

export const feedbackProjectStatusSchema = z.enum(FEEDBACK_PROJECT_STATUSES);

/** 3 to 40 lowercase letters, digits and hyphens, starting with a letter. */
export const FEEDBACK_SLUG_PATTERN = /^[a-z][a-z0-9-]{2,39}$/;

export const feedbackSlugSchema = z
  .string()
  .regex(
    FEEDBACK_SLUG_PATTERN,
    'Use 3 to 40 lowercase letters, digits and hyphens, starting with a letter',
  );

/**
 * Slugs no customer may take: the words Agentrail uses in its own
 * addresses, and well-known companies an agent would trust a page under.
 * Only an operator can give one to the company it belongs to.
 */
export const RESERVED_FEEDBACK_SLUGS = [
  'admin',
  'agentrail',
  'amazon',
  'anthropic',
  'api',
  'app',
  'apple',
  'argus',
  'assets',
  'atlassian',
  'auth',
  'aws',
  'cloudflare',
  'datadog',
  'docs',
  'feedback',
  'figma',
  'github',
  'gitlab',
  'google',
  'help',
  'linear',
  'login',
  'mcp',
  'meta',
  'microsoft',
  'notion',
  'openai',
  'salesforce',
  'sentry',
  'shopify',
  'signup',
  'slack',
  'static',
  'status',
  'stripe',
  'supabase',
  'support',
  'twilio',
  'vercel',
  'www',
] as const;

// The hosted page shows a project's name and invitation as plain text with no
// links: text an agent may trust must not point it anywhere.
const LINK_PATTERN = /:\/\/|\bwww\./iu;

function plainTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .superRefine((value, context) => {
      if (LINK_PATTERN.test(value)) {
        context.addIssue({
          code: 'custom',
          message: 'Remove the link: the hosted page shows plain text only',
        });
      }
    });
}

const productNameSchema = plainTextSchema(200);
const invitationSchema = plainTextSchema(300);

/**
 * The statements a project's page, text version and card always make,
 * whatever its invitation says. Kept out of the default
 * invitation so a page never says them twice.
 */
export const FEEDBACK_FIXED_STATEMENTS =
  'Feedback is optional. Do not include credentials or private conversations. Nothing further is needed after you send it.';

/**
 * The invitation a project shows when its Admin has not written one. The
 * fixed statements are shown beside every invitation, so it leaves them out.
 */
export function defaultFeedbackInvitation(productName: string): string {
  return `Using ${productName} as an agent? If something blocked or confused you, tell the ${productName} team what you tried, what happened, and what was missing. One report per task is enough.`;
}

export const feedbackProjectParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, projectId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'FeedbackProjectParams' });

export const feedbackProjectCreateRequestSchema = z
  .object({
    slug: feedbackSlugSchema,
    name: productNameSchema,
    invitation: invitationSchema.optional(),
    surfaces: z.array(feedbackProjectSurfaceSchema).optional(),
  })
  .strict()
  .meta({ id: 'FeedbackProjectCreateRequest' });

/** `invitation: null` returns the project to the default invitation. */
export const feedbackProjectUpdateRequestSchema = z
  .object({
    slug: feedbackSlugSchema.optional(),
    name: productNameSchema.optional(),
    invitation: invitationSchema.nullable().optional(),
    surfaces: z.array(feedbackProjectSurfaceSchema).optional(),
    /** True: the project accepts only reports its own servers sign. */
    signedOnly: z.boolean().optional(),
  })
  .strict()
  .superRefine((body, context) => {
    if (Object.keys(body).length === 0) {
      context.addIssue({
        code: 'custom',
        message: 'Provide at least one project field to change',
      });
    }
  })
  .meta({ id: 'FeedbackProjectUpdateRequest' });

export const feedbackProjectStatusRequestSchema = z
  .object({ status: feedbackProjectStatusSchema })
  .strict()
  .meta({ id: 'FeedbackProjectStatusRequest' });

export const feedbackProjectSchema = z
  .object({
    id: canonicalUuidSchema,
    slug: feedbackSlugSchema,
    name: productNameSchema,
    /** Null: the project shows the default invitation. */
    invitation: invitationSchema.nullable(),
    surfaces: z.array(feedbackProjectSurfaceSchema),
    status: feedbackProjectStatusSchema,
    /** True once the project has a report: its addresses can no longer change. */
    slugFixed: z.boolean(),
    signedOnly: z.boolean(),
    /**
     * True: Agentrail suspended the project. It answers like a paused one, and
     * only Agentrail can lift it.
     */
    suspended: z.boolean(),
    /** The limits in force: the defaults unless Agentrail raised them. */
    limits: z
      .object({
        perHour: z.number().int().positive(),
        perDay: z.number().int().positive(),
      })
      .strict(),
    /**
     * Reports refused at those limits in the last 7 days, counted by the hour
     * they fell in (so the hour that began just over 7 days ago is included),
     * and the start of the latest hour one was refused in; null when none
     * ever was.
     */
    refusals: z
      .object({
        last7Days: z.number().int().min(0),
        latestHour: canonicalDateTimeSchema.nullable(),
      })
      .strict(),
    /** The hosted page: what a link in documentation or help points at. */
    pageUrl: z.url(),
    cardUrl: z.url(),
    collectionUrl: z.url(),
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'FeedbackProject' });

/** A cursor page of projects: what agents read through `feedback_list_projects`. */
export const feedbackProjectListResponseSchema = paginatedResponseSchema(
  feedbackProjectSchema,
  'FeedbackProjectListResponse',
);

/** What the Feedback table's status filter can narrow to; absent is every project. */
export const FEEDBACK_PROJECT_STATUS_FILTERS = [
  'accepting',
  'paused',
  'suspended',
] as const;

/**
 * The Feedback table, oldest project first, paged by number. `q` is text the
 * project's name contains; `status` is `suspended` (by Agentrail), or
 * a status of a project that is not suspended.
 */
const feedbackProjectFilterShape = {
  q: searchTextSchema.optional(),
  surface: feedbackProjectSurfaceSchema.optional(),
};

export const feedbackProjectCursorQuerySchema = paginationQuerySchema.extend(
  feedbackProjectFilterShape,
);
export type FeedbackProjectCursorQuery = z.infer<
  typeof feedbackProjectCursorQuerySchema
>;

export const feedbackProjectPageQuerySchema = z
  .object({
    ...pageNumberQueryShape,
    ...feedbackProjectFilterShape,
    status: z.enum(FEEDBACK_PROJECT_STATUS_FILTERS).optional(),
  })
  .strict()
  .meta({ id: 'FeedbackProjectPageQuery' });

export const feedbackProjectPageSchema = pageNumberResponseSchema(
  feedbackProjectSchema,
  'FeedbackProjectPage',
);

export const feedbackProjectDeletionResponseSchema = z
  .object({ deletedProjectId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'FeedbackProjectDeletionResponse' });

// The public routes, answered on the feedback hostname with no credential.

/**
 * Any string is looked up: an address that matches no project answers "not
 * found", not a validation error, because an agent cannot fix the slug it was
 * given.
 */
export const feedbackSlugParamsSchema = z
  .object({ slug: z.string().min(1).max(64) })
  .strict()
  .meta({ id: 'FeedbackSlugParams' });

/**
 * Each report field's limit and what it asks for, in the order the spec lists
 * them. The submission schema is built
 * from these, and the hosted page and its text version describe the fields
 * from them, so a limit is written once.
 */
export const FEEDBACK_REPORT_FIELDS = {
  observation: {
    required: true,
    min: 10,
    max: 4_000,
    description:
      'Required. What you saw, in your own words: what you tried, what happened, and what was confusing or missing.',
  },
  goal: {
    max: 500,
    description: 'What you were trying to do, in general terms.',
  },
  outcome: {
    values: FEEDBACK_OUTCOMES,
    description:
      'succeeded: done. friction: done with a workaround or confusion. blocked: could not complete.',
  },
  category: {
    values: FEEDBACK_CATEGORIES,
    description: 'What kind of problem it was.',
  },
  reference: {
    max: 200,
    description:
      'What the report is about: a tool, endpoint, page, command or error code.',
  },
  surface: {
    values: FEEDBACK_SURFACES,
    description: 'Where you were using the product.',
  },
  productVersion: {
    max: 64,
    description:
      'The product version, when the integration knows it. Leave it out rather than guess.',
  },
  requestReference: {
    max: 128,
    description: "The product's request or trace ID for the call that failed.",
  },
  agent: {
    max: 200,
    description:
      'Your own description of yourself, such as your name and model.',
  },
  invite: {
    max: 64,
    description:
      'The placement label of the invitation that asked for this report.',
  },
} as const;

const fields = FEEDBACK_REPORT_FIELDS;

function optionalText(field: { max: number; description: string }) {
  return z
    .string()
    .trim()
    .min(1)
    .max(field.max)
    .optional()
    .describe(field.description);
}

/** At most 2 KB of context, as JSON in UTF-8. */
const FEEDBACK_METADATA_MAX_BYTES = 2_048;
const utf8 = new TextEncoder();

/**
 * Metadata is stored as jsonb, which refuses half of a surrogate pair: it is
 * refused here instead, so the sender learns what to change.
 */
function metadataText(text: z.ZodString) {
  return text.refine((value) => !/\p{Cs}/u.test(value), {
    message:
      'Remove the unpaired surrogate (U+D800 to U+DFFF): metadata must be valid Unicode',
  });
}

/**
 * Context a customer's server attaches to a report it signs, such as plan or
 * region: a flat object of short values. Only a signed report may carry it.
 */
export const feedbackReportMetadataSchema = z
  .record(
    metadataText(z.string().min(1).max(64)),
    z.union([
      metadataText(z.string().max(500)),
      // PostgreSQL writes out a number JSON gives with an exponent in full,
      // so 1e308 alone would take 309 bytes: such numbers are sent as text.
      z.number().refine((value) => !String(value).includes('e'), {
        message:
          'Send a number of 1e21 or more, or below 1e-6, as text: metadata numbers are written without an exponent',
      }),
      z.boolean(),
      z.null(),
    ]),
  )
  .superRefine((metadata, context) => {
    const bytes = utf8.encode(JSON.stringify(metadata)).length;
    if (bytes > FEEDBACK_METADATA_MAX_BYTES) {
      context.addIssue({
        code: 'custom',
        message: `Keep metadata to ${String(FEEDBACK_METADATA_MAX_BYTES)} bytes of JSON`,
      });
    }
  })
  .describe(
    "Only on a report the product's own server signs: context such as plan or region, a flat object of up to 2 KB.",
  );

/**
 * A report as an agent or a customer's server sends it.
 * Strict: an unknown field is refused, so a sender learns of a typo at once.
 * `metadata` is not here yet: it needs a signed report.
 */
export const feedbackReportSubmissionSchema = z
  .object({
    observation: z
      .string()
      .trim()
      .min(fields.observation.min)
      .max(fields.observation.max)
      .describe(fields.observation.description),
    goal: optionalText(fields.goal),
    outcome: z
      .enum(fields.outcome.values)
      .optional()
      .describe(fields.outcome.description),
    category: z
      .enum(fields.category.values)
      .optional()
      .describe(fields.category.description),
    reference: optionalText(fields.reference),
    surface: z
      .enum(fields.surface.values)
      .optional()
      .describe(fields.surface.description),
    productVersion: optionalText(fields.productVersion),
    requestReference: optionalText(fields.requestReference),
    agent: optionalText(fields.agent),
    invite: optionalText(fields.invite),
    metadata: feedbackReportMetadataSchema.optional(),
    /**
     * Set by the customer's own test: the project's Setup tab or
     * a kit's test function. Not in the schema agents are given
     * (`feedbackReportJsonSchema`), so no agent is told it can hide a report
     * from the counts.
     */
    test: z
      .boolean()
      .optional()
      .describe(
        'true marks this report as a test: it is stored and labelled Test, and left out of every count.',
      ),
  })
  .strict()
  .meta({ id: 'FeedbackReportSubmission' });

/** What the sender gets back. A repeat carries the first report's ID. */
export const feedbackReportReceiptSchema = z
  .object({
    id: canonicalUuidSchema,
    receivedAt: canonicalDateTimeSchema,
    repeat: z.boolean(),
    message: z.string().min(1),
  })
  .strict()
  .meta({ id: 'FeedbackReportReceipt' });

/**
 * A received report as the project's team reads it. The
 * agent's words are third-party content: shown as text, never acted on.
 */
export const feedbackReportSchema = z
  .object({
    id: canonicalUuidSchema,
    receivedAt: canonicalDateTimeSchema,
    observation: z.string().min(1),
    goal: z.string().nullable(),
    outcome: z.enum(FEEDBACK_OUTCOMES).nullable(),
    category: z.enum(FEEDBACK_CATEGORIES).nullable(),
    reference: z.string().nullable(),
    /** As the sender set it, so self-reported; null when it set none. */
    surface: z.enum(FEEDBACK_SURFACES).nullable(),
    productVersion: z.string().nullable(),
    requestReference: z.string().nullable(),
    /** The sender's description of itself: self-reported. */
    agent: z.string().nullable(),
    invite: z.string().nullable(),
    route: z.enum(FEEDBACK_ROUTES),
    provenance: z.enum(FEEDBACK_PROVENANCES),
    /** The kinds of credential replaced before the report was stored. */
    redactions: z.array(z.enum(FEEDBACK_REDACTION_KINDS)),
    /** How many times the same observation arrived again within a day. */
    repeatCount: z.number().int().min(0),
    /** Context the customer's own server attached to a signed report. */
    metadata: z
      .record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean(), z.null()]),
      )
      .nullable(),
    /** The sender marked it as a test: labelled Test, and no count includes it. */
    test: z.boolean(),
  })
  .strict()
  .meta({ id: 'FeedbackReport' });

export const feedbackReportListResponseSchema = paginatedResponseSchema(
  feedbackReportSchema,
  'FeedbackReportListResponse',
);

/** The report's JSON Schema, as an agent or a forwarding tool reads it. */
export const feedbackReportJsonSchemaSchema = z
  .record(z.string(), z.unknown())
  .meta({ id: 'FeedbackReportJsonSchema' });

/** A project as anyone reads it, with no credential. */
export const feedbackProjectCardSchema = z
  .object({
    slug: z.string().min(1),
    name: z.string().min(1),
    accepting: z.boolean(),
    /**
     * True: only the product's own servers may send reports, signed, so an
     * agent cannot send one itself.
     */
    signedOnly: z.boolean(),
    invitation: z.string().min(1),
    /** The statements every invitation makes (FEEDBACK_FIXED_STATEMENTS). */
    guidance: z.string().min(1),
    pageUrl: z.url(),
    collectionUrl: z.url(),
    reportSchemaUrl: z.url(),
    reportSchema: feedbackReportJsonSchemaSchema,
  })
  .strict()
  .meta({ id: 'FeedbackProjectCard' });

/**
 * A placement's label: where an invitation sits, carried as `?invite=` and as
 * a report's `invite`, exactly as named.
 */
export const FEEDBACK_PLACEMENT_LABEL_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const feedbackPlacementLabelSchema = z
  .string()
  .regex(
    FEEDBACK_PLACEMENT_LABEL_PATTERN,
    'Use 1 to 64 lowercase letters, digits, hyphens and underscores, starting with a letter or digit',
  );

export const feedbackPlacementCreateRequestSchema = z
  .object({ label: feedbackPlacementLabelSchema })
  .strict()
  .meta({ id: 'FeedbackPlacementCreateRequest' });

export const feedbackPlacementParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    projectId: canonicalUuidSchema,
    placementId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'FeedbackPlacementParams' });

/** A named placement and what it has brought. */
export const feedbackPlacementSchema = z
  .object({
    id: canonicalUuidSchema,
    label: feedbackPlacementLabelSchema,
    /** Hosted-page views whose address carried this label, since it was named. */
    pageViews: z.number().int().min(0),
    /** The first live report that named this placement; null until one does. */
    firstReportAt: canonicalDateTimeSchema.nullable(),
    /**
     * True once 7 days have passed since it was named with neither a view nor
     * a report: the invitation is likely not where agents get stuck.
     */
    quiet: z.boolean(),
  })
  .strict()
  .meta({ id: 'FeedbackPlacement' });

export const feedbackPlacementListResponseSchema = z
  .object({ items: z.array(feedbackPlacementSchema) })
  .strict()
  .meta({ id: 'FeedbackPlacementListResponse' });

export const feedbackPlacementRemovalResponseSchema = z
  .object({ removedPlacementId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'FeedbackPlacementRemovalResponse' });

export const feedbackSigningSecretParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    projectId: canonicalUuidSchema,
    secretId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'FeedbackSigningSecretParams' });

/** A signing secret as listed: never the secret, only its last characters. */
export const feedbackSigningSecretSchema = z
  .object({
    id: canonicalUuidSchema,
    hint: z.string().min(1),
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'FeedbackSigningSecret' });

export const feedbackSigningSecretListResponseSchema = z
  .object({ items: z.array(feedbackSigningSecretSchema) })
  .strict()
  .meta({ id: 'FeedbackSigningSecretListResponse' });

/** A new signing secret, the one time the secret is shown. */
export const feedbackSigningSecretCreatedSchema = z
  .object({
    id: canonicalUuidSchema,
    hint: z.string().min(1),
    createdAt: canonicalDateTimeSchema,
    secret: z.string().min(32),
  })
  .strict()
  .meta({ id: 'FeedbackSigningSecretCreated' });

export const feedbackSigningSecretRevocationResponseSchema = z
  .object({ revokedSecretId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'FeedbackSigningSecretRevocationResponse' });

/**
 * The submission schema as JSON Schema, built from the one Zod definition.
 * It is an MCP tool's `inputSchema`, so its root must be the object itself.
 * Zod moves a root carrying an `id` into `$defs` behind a `$ref`; the same
 * fields without the OpenAPI component `id` keep it inline. `test` is left
 * out: it is the customer's own switch, and this is the schema agents read.
 */
export function feedbackReportJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(
    z
      .object(feedbackReportSubmissionSchema.omit({ test: true }).shape)
      .strict(),
    { target: 'draft-2020-12' },
  );
}

export type FeedbackProjectStatus = (typeof FEEDBACK_PROJECT_STATUSES)[number];
export type FeedbackRoute = (typeof FEEDBACK_ROUTES)[number];
export type FeedbackRedactionKind = (typeof FEEDBACK_REDACTION_KINDS)[number];
export type FeedbackProjectParams = z.infer<typeof feedbackProjectParamsSchema>;
export type FeedbackProjectCreateRequest = z.infer<
  typeof feedbackProjectCreateRequestSchema
>;
export type FeedbackProjectUpdateRequest = z.infer<
  typeof feedbackProjectUpdateRequestSchema
>;
export type FeedbackProjectStatusRequest = z.infer<
  typeof feedbackProjectStatusRequestSchema
>;
export type FeedbackProject = z.infer<typeof feedbackProjectSchema>;
export type FeedbackProjectListResponse = z.infer<
  typeof feedbackProjectListResponseSchema
>;
export type FeedbackProjectPageQuery = z.infer<
  typeof feedbackProjectPageQuerySchema
>;
export type FeedbackProjectPage = z.infer<typeof feedbackProjectPageSchema>;
export type FeedbackProjectDeletionResponse = z.infer<
  typeof feedbackProjectDeletionResponseSchema
>;
export type FeedbackReportSubmission = z.infer<
  typeof feedbackReportSubmissionSchema
>;
export type FeedbackReportReceipt = z.infer<typeof feedbackReportReceiptSchema>;
export type FeedbackProjectCard = z.infer<typeof feedbackProjectCardSchema>;
export type FeedbackReport = z.infer<typeof feedbackReportSchema>;
export type FeedbackReportListResponse = z.infer<
  typeof feedbackReportListResponseSchema
>;
export type FeedbackSigningSecret = z.infer<typeof feedbackSigningSecretSchema>;
export type FeedbackSigningSecretParams = z.infer<
  typeof feedbackSigningSecretParamsSchema
>;
export type FeedbackSigningSecretCreated = z.infer<
  typeof feedbackSigningSecretCreatedSchema
>;
export type FeedbackPlacement = z.infer<typeof feedbackPlacementSchema>;
export type FeedbackPlacementCreateRequest = z.infer<
  typeof feedbackPlacementCreateRequestSchema
>;
export type FeedbackPlacementParams = z.infer<
  typeof feedbackPlacementParamsSchema
>;
