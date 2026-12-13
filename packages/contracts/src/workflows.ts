import { bulkIdsSchema } from './bulk-selection.js';
import { z } from 'zod';

import {
  canonicalUuidSchema,
  commaSeparatedChoices,
  cursorSchema,
  listSearchSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
  runScheduleStatusSchema,
} from './auth-tenancy/common.js';
import { ATTEMPT_EVENT_FILES } from './brand-vaults/attempts.js';
import { simulationSurfaceSchema } from './simulations/closed-values.js';

/**
 * A workflow version's closed value sets, and its content: one immutable
 * document holding the steps, their alternatives, the results and the
 * signals that decide them. Stored content is read only through `readWorkflowContent`, which reads
 * version 1 or version 2 and returns version 2's shape. Until writers write
 * version 2, the workflows service checks every write with
 * `parseWorkflowContentV1`, generated or edited; the database checks only that
 * it is an object.
 *
 * Parity of the enums with the generated database unions is proven by
 * `agentrail/apps/api/test/contracts-database-enum-parity.test.ts`.
 */

export const WORKFLOW_VERSION_STATUSES = [
  'gating',
  'ready',
  'needs_attention',
  'superseded',
  // A version with no steps: never gated, never given a verdict.
  'not_gated',
] as const;

/** Set exactly while a version is `needs_attention`. */
export const WORKFLOW_ATTENTION_REASONS = [
  'known_good_failed',
  'gate_failed',
] as const;

export const WORKFLOW_BROWSER_SETUPS = ['playwright_mcp'] as const;

export const WORKFLOW_PRODUCT_STARTS = [
  'none',
  'test_account',
  'sign_up',
  'seeded',
] as const;

/**
 * What a version stands on: a recorded attempt or run that did the job
 * (`proven`), steps seen in the product or read in the docs (`grounded`), or
 * only the job and its outcome (`goal_only`). Null for a version written
 * before it existed or by a person.
 */
export const WORKFLOW_VERSION_BASES = [
  'proven',
  'grounded',
  'goal_only',
] as const;

export const workflowVersionStatusSchema = z.enum(WORKFLOW_VERSION_STATUSES);
export const workflowVersionBasisSchema = z.enum(WORKFLOW_VERSION_BASES);
export const workflowAttentionReasonSchema = z.enum(WORKFLOW_ATTENTION_REASONS);
export const workflowBrowserSetupSchema = z.enum(WORKFLOW_BROWSER_SETUPS);
export const workflowProductStartSchema = z.enum(WORKFLOW_PRODUCT_STARTS);

export type WorkflowVersionStatus = z.infer<typeof workflowVersionStatusSchema>;
export type WorkflowVersionBasis = z.infer<typeof workflowVersionBasisSchema>;
export type WorkflowAttentionReason = z.infer<
  typeof workflowAttentionReasonSchema
>;
export type WorkflowBrowserSetup = z.infer<typeof workflowBrowserSetupSchema>;
export type WorkflowProductStart = z.infer<typeof workflowProductStartSchema>;

/** The `id` of a value in the version's Brand Vault snapshot. */
const factRefSchema = canonicalUuidSchema;

const keySchema = z.string().min(1);
const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);

/**
 * A pattern judging can compile: judging reads a file with
 * `new RegExp(pattern)`, which throws on one it can't (`[`). The model
 * writes a result file's pattern, so a bad one is refused when the version
 * is built, and generation asks again, instead of failing the run.
 */
const patternSchema = z.string().refine(compiles, {
  message: 'is not a valid regular expression',
});

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

const repoCheckSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('exists') }),
  z.strictObject({ kind: z.literal('text_matches'), pattern: patternSchema }),
  z.strictObject({
    kind: z.literal('key_equals'),
    format: z.enum(['yaml', 'json', 'toml']),
    path: z.string(),
    value: scalarSchema,
  }),
]);

/** How a step is recognised in the record. `state_read` and `judge` are never step matches. */
const stepMatchSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('package_install'),
    registry: z.string(),
    package: z.string(),
  }),
  // Leading arguments, after unwrapping `bash -lc`.
  z.strictObject({
    kind: z.literal('command'),
    binary: z.string(),
    args: z.array(z.string()),
  }),
  z.strictObject({
    kind: z.literal('mcp_call'),
    server: z.string(),
    tool: z.string(),
  }),
  // The path as an OpenAPI template: /v1/payouts/{id}.
  z.strictObject({
    kind: z.literal('request'),
    method: z.string(),
    host: z.string(),
    path: z.string(),
  }),
  // The page the action happens on, as `pagePath` writes it (its query
  // kept), and the control's accessible name. `leadsTo` is the page the
  // control opens on the same host, when the recording showed one: a run
  // that shows that page reached the step another way (typing its address).
  z.strictObject({
    kind: z.literal('browser'),
    host: z.string(),
    path: z.string(),
    action: z.string(),
    leadsTo: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal('repo'),
    file: z.string(),
    check: repoCheckSchema,
  }),
]);

const alternativeSchema = z.strictObject({
  key: keySchema,
  surface: simulationSurfaceSchema,
  match: stepMatchSchema,
});

const stepV1Schema = z.strictObject({
  key: keySchema,
  title: z.string().min(1),
  cites: z.array(factRefSchema).min(1),
  alternatives: z.array(alternativeSchema).min(1),
});

const assertionSchema = z.strictObject({
  op: z.enum(['exists', 'equals', 'matches', 'count']),
  path: z.string(),
  value: scalarSchema.optional(),
  where: z
    .strictObject({ field: z.string(), createdAfterRunStart: z.literal(true) })
    .optional(),
});

/**
 * What decides a result, in trust order. `package_install`, `mcp_call` and
 * `browser` are never signals.
 */
const signalV1Schema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('state_read'),
    key: keySchema,
    request: z.strictObject({
      method: z.string(),
      host: z.string(),
      path: z.string(),
      query: z.record(z.string(), z.string()).optional(),
    }),
    assertions: z.array(assertionSchema).min(1),
  }),
  z.strictObject({
    kind: z.literal('request'),
    key: keySchema,
    method: z.string(),
    host: z.string(),
    path: z.string(),
    status: z.literal('2xx'),
  }),
  z.strictObject({
    kind: z.literal('repo'),
    key: keySchema,
    file: z.string(),
    check: repoCheckSchema,
  }),
  // The docs' own "check it worked" output (decision F, 2026-11-08): done
  // when a record event the step `step` matched printed `text` (a command's
  // output or a response's body).
  z.strictObject({
    kind: z.literal('output'),
    key: keySchema,
    step: keySchema,
    text: z.string().min(1),
  }),
  // Decided by the agent's own exit code.
  z.strictObject({
    kind: z.literal('command'),
    key: keySchema,
    binary: z.string(),
    args: z.array(z.string()),
  }),
  z.strictObject({
    kind: z.literal('judge'),
    key: keySchema,
    templateId: z.string(),
    slot: z.string(),
  }),
]);

// eslint-disable-next-line argus/no-version-suffix -- stored data: version 1 documents are read back beside version 2
type WorkflowSignalV1 = z.infer<typeof signalV1Schema>;

/**
 * Version 2's one more signal (approved 2026-11-20), in `command`'s trust
 * position: done when a matching MCP call succeeded.
 */
const signalSchema = z.discriminatedUnion('kind', [
  ...signalV1Schema.options,
  z.strictObject({
    kind: z.literal('mcp_call'),
    key: keySchema,
    server: z.string(),
    tool: z.string(),
  }),
]);
type WorkflowSignal = z.infer<typeof signalSchema>;

const TRUST_POSITION: Record<WorkflowSignal['kind'], number> = {
  state_read: 1,
  output: 2,
  request: 2,
  repo: 3,
  command: 3,
  mcp_call: 3,
  judge: 4,
};

function signalsInTrustOrder(
  result: {
    readonly signals: readonly { readonly kind: WorkflowSignal['kind'] }[];
  },
  context: z.RefinementCtx,
): void {
  result.signals.forEach((signal, index) => {
    const previous = result.signals[index - 1];
    if (
      previous !== undefined &&
      TRUST_POSITION[signal.kind] < TRUST_POSITION[previous.kind]
    ) {
      context.addIssue({
        code: 'custom',
        path: ['signals', index],
        message: `A ${signal.kind} signal can't follow a ${previous.kind} signal: signals run in trust order.`,
      });
    }
  });
}

const resultV1Schema = z
  .strictObject({
    key: keySchema,
    title: z.string().min(1),
    confirms: keySchema,
    signals: z.array(signalV1Schema).min(1),
  })
  .superRefine(signalsInTrustOrder);

/**
 * An account holding data the job needs, made before the agent starts. The
 * API renders method, host and path from the operation fact, and the auth
 * header from the auth scheme with the placeholder, at claim. A product whose
 * requests are signed has none.
 */
const seedSchema = z.strictObject({
  key: keySchema,
  operation: factRefSchema,
  body: z.json().optional(),
});

/**
 * Version 1, as stored before writers wrote version 2: read back through
 * `readWorkflowContent`, and checked on write through `parseWorkflowContentV1`
 * until writers write version 2.
 */
export const workflowContentV1Schema = z
  .strictObject({
    // Stored data read back later, so the document carries its version.
    schemaVersion: z.literal(1),
    steps: z.array(stepV1Schema).min(1),
    // The workflow is done when every result is done.
    results: z.array(resultV1Schema).min(1),
    claimKeys: z.array(z.string()),
    seed: z.array(seedSchema),
    // Steps the docs give that only a person can do, outside the agent's
    // sandbox (installing a GitHub App, signing in to a dashboard): never
    // workflow steps, never judged; the known-good ask says a person did
    // them (decision F, 2026-11-08). Absent on versions drafted before.
    personFirst: z
      .array(
        z.strictObject({
          title: z.string().min(1),
          cites: z.array(factRefSchema).min(1),
        }),
      )
      .optional(),
  })
  .superRefine((content, context) => {
    const keys = [
      ...content.steps.flatMap((step) => [
        step.key,
        ...step.alternatives.map((alternative) => alternative.key),
      ]),
      ...content.results.flatMap((result) => [
        result.key,
        ...result.signals.map((signal) => signal.key),
      ]),
      ...content.seed.map((seed) => seed.key),
    ];
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) {
        context.addIssue({
          code: 'custom',
          path: [],
          message: `The key ${key} is used more than once.`,
        });
      }
      seen.add(key);
    }

    const stepKeys = new Set(content.steps.map((step) => step.key));
    content.results.forEach((result, index) => {
      result.signals.forEach((signal, at) => {
        if (signal.kind === 'output' && !stepKeys.has(signal.step))
          context.addIssue({
            code: 'custom',
            path: ['results', index, 'signals', at, 'step'],
            message: `The signal ${signal.key} reads ${signal.step}, which is not a step.`,
          });
      });
    });
    content.results.forEach((result, index) => {
      if (!stepKeys.has(result.confirms)) {
        context.addIssue({
          code: 'custom',
          path: ['results', index, 'confirms'],
          message: `The result ${result.key} confirms ${result.confirms}, which is not a step.`,
        });
      }
    });
  });

// eslint-disable-next-line argus/no-version-suffix -- stored data: version 1 documents are read back beside version 2, and writers write version 1 until they write version 2
export type WorkflowContentV1 = z.infer<typeof workflowContentV1Schema>;
// eslint-disable-next-line argus/no-version-suffix -- stored data: version 1 documents are read back beside version 2, and writers write version 1 until they write version 2
export type WorkflowStepV1 = WorkflowContentV1['steps'][number];
// eslint-disable-next-line argus/no-version-suffix -- stored data: version 1 documents are read back beside version 2, and writers write version 1 until they write version 2
export type WorkflowResultV1 = WorkflowContentV1['results'][number];
export type { WorkflowSignalV1 };
export type WorkflowStepMatch = WorkflowStepV1['alternatives'][number]['match'];
export type WorkflowSeed = WorkflowContentV1['seed'][number];

/**
 * A write of version 1 content, checked: the generation step and the
 * workflows service's write path, until writers write version 2. Stored
 * content is read through `readWorkflowContent`, never through this.
 */
// eslint-disable-next-line argus/no-version-suffix -- stored data: writers write version 1 until they write version 2
export function parseWorkflowContentV1(json: unknown): WorkflowContentV1 {
  return workflowContentV1Schema.parse(json);
}

/** `parseWorkflowContentV1` for a caller that reports every issue itself. */
// eslint-disable-next-line argus/no-version-suffix -- stored data: writers write version 1 until they write version 2
export function safeParseWorkflowContentV1(
  json: unknown,
): z.ZodSafeParseResult<WorkflowContentV1> {
  return workflowContentV1Schema.safeParse(json);
}

// Content version 2 (workflows LLD D9): the job and its outcome, where the
// version came from, steps citing facts or recorded events (and possibly
// none), a result confirming a step or nothing, and the `mcp_call` signal.
// Version 1 documents are stored and read back, so both versions coexist:
// `readWorkflowContent` reads either and returns version 2's shape.

/** A recorded event a step rests on: the record, and the line in one of its files. */
const eventRefSchema = z.strictObject({
  record: z.enum(['attempt', 'run']),
  id: canonicalUuidSchema,
  file: z.enum(ATTEMPT_EVENT_FILES),
  seq: z.number().int().nonnegative(),
});

const stepSchema = z.strictObject({
  key: keySchema,
  title: z.string().min(1),
  cites: z.array(z.union([factRefSchema, eventRefSchema])).min(1),
  alternatives: z.array(alternativeSchema).min(1),
});

const resultSchema = z
  .strictObject({
    key: keySchema,
    title: z.string().min(1),
    /** Null exactly when the version has no steps. */
    confirms: keySchema.nullable(),
    signals: z.array(signalSchema).min(1),
  })
  .superRefine(signalsInTrustOrder);

const jobSchema = z.strictObject({
  text: z.string().min(1),
  outcome: z.string().min(1),
});

/** Where a version came from; the customer's "source" is derived from it. */
const writtenFromSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('attempt'),
    attemptId: canonicalUuidSchema,
    result: z.enum(['done', 'located']),
  }),
  z.strictObject({ kind: z.literal('run'), runId: canonicalUuidSchema }),
  z.strictObject({ kind: z.literal('docs') }),
  // No steps: only the job and its outcome.
  z.strictObject({ kind: z.literal('job') }),
  z.strictObject({ kind: z.literal('person') }),
]);

const personFirstSchema = z.strictObject({
  title: z.string().min(1),
  cites: z.array(factRefSchema).min(1),
});

const contentShape = {
  steps: z.array(stepSchema),
  results: z.array(resultSchema).min(1),
  claimKeys: z.array(z.string()),
  seed: z.array(seedSchema),
  personFirst: z.array(personFirstSchema).optional(),
};

/** What a writer writes: version 2, with its job and where it came from. */
export const workflowContentSchema = z
  .strictObject({
    schemaVersion: z.literal(2),
    job: jobSchema,
    writtenFrom: writtenFromSchema,
    ...contentShape,
  })
  .superRefine((content, context) => {
    const keys = [
      ...content.steps.flatMap((step) => [
        step.key,
        ...step.alternatives.map((alternative) => alternative.key),
      ]),
      ...content.results.flatMap((result) => [
        result.key,
        ...result.signals.map((signal) => signal.key),
      ]),
      ...content.seed.map((seed) => seed.key),
    ];
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) {
        context.addIssue({
          code: 'custom',
          path: [],
          message: `The key ${key} is used more than once.`,
        });
      }
      seen.add(key);
    }

    const stepKeys = new Set(content.steps.map((step) => step.key));
    content.results.forEach((result, index) => {
      result.signals.forEach((signal, at) => {
        if (signal.kind === 'output' && !stepKeys.has(signal.step))
          context.addIssue({
            code: 'custom',
            path: ['results', index, 'signals', at, 'step'],
            message: `The signal ${signal.key} reads ${signal.step}, which is not a step.`,
          });
      });
      if (content.steps.length === 0 && result.confirms !== null)
        context.addIssue({
          code: 'custom',
          path: ['results', index, 'confirms'],
          message: `The result ${result.key} confirms ${result.confirms}, but the version has no steps.`,
        });
      if (content.steps.length > 0 && result.confirms === null)
        context.addIssue({
          code: 'custom',
          path: ['results', index, 'confirms'],
          message: `The result ${result.key} confirms no step, but the version has steps.`,
        });
      if (result.confirms !== null && !stepKeys.has(result.confirms))
        context.addIssue({
          code: 'custom',
          path: ['results', index, 'confirms'],
          message: `The result ${result.key} confirms ${result.confirms}, which is not a step.`,
        });
    });

    if (content.writtenFrom.kind === 'job') {
      const signals = content.results.flatMap((result) => result.signals);
      const [only] = signals;
      if (
        content.steps.length > 0 ||
        content.results.length !== 1 ||
        signals.length !== 1 ||
        only?.kind !== 'judge' ||
        only.templateId !== 'job_done' ||
        only.slot !== 'outcome'
      )
        context.addIssue({
          code: 'custom',
          path: ['results'],
          message:
            'A version written from the job alone has no steps and one result, whose one signal is the job_done judge on the outcome.',
        });
    }
  });

/**
 * What every reader gets: version 2's shape. A version 1 document has no
 * job and no source, so those two are null here, never in what is written.
 */
export type WorkflowContent = Omit<
  z.infer<typeof workflowContentSchema>,
  'job' | 'writtenFrom'
> & {
  readonly job: z.infer<typeof jobSchema> | null;
  readonly writtenFrom: z.infer<typeof writtenFromSchema> | null;
};
export type WorkflowStep = WorkflowContent['steps'][number];
export type WorkflowResult = WorkflowContent['results'][number];
export type { WorkflowSignal };
export type WorkflowEventRef = z.infer<typeof eventRefSchema>;

/**
 * The Brand Vault facts a step cites, without its recorded events: what a
 * vault change can make stale (workflows LLD D9).
 */
export function factCitesOf(step: WorkflowStep): string[] {
  return step.cites.filter((cite) => typeof cite === 'string');
}

/** The one way stored workflow content is read: version 1 or version 2. */
/**
 * A document a writer is about to store, checked against version 2: the
 * one way a writer builds content, so every stored version 2 passed it.
 */
export function writtenWorkflowContent(document: unknown): WorkflowContent {
  return workflowContentSchema.parse(document);
}

export function readWorkflowContent(json: unknown): WorkflowContent {
  const version = z
    .looseObject({ schemaVersion: z.union([z.literal(1), z.literal(2)]) })
    .parse(json).schemaVersion;
  if (version === 2) return workflowContentSchema.parse(json);
  return {
    ...workflowContentV1Schema.parse(json),
    schemaVersion: 2,
    job: null,
    writtenFrom: null,
  };
}

/** Customer workflow management: no actor or audit timestamps. */
export const workflowParamsSchema = z.strictObject({
  workspaceId: canonicalUuidSchema,
  workflowId: canonicalUuidSchema,
});
export const workflowVersionParamsSchema = workflowParamsSchema.extend({
  workflowVersionId: canonicalUuidSchema,
});
/**
 * A version's content as the customer reads and writes it: version 2's
 * shape without where the version came from, which stays ours (decided
 * 2026-11-21: what a workflow stands on stays internal). `job` is null for
 * a version written before it had one.
 */
export const workflowContentViewSchema = z.strictObject({
  job: jobSchema.nullable(),
  steps: z.array(stepSchema),
  results: z.array(resultSchema).min(1),
  claimKeys: z.array(z.string()),
  seed: z.array(seedSchema),
  personFirst: z.array(personFirstSchema).optional(),
});
export type WorkflowContentView = z.infer<typeof workflowContentViewSchema>;

/** The customer's view of stored content (`readWorkflowContent`'s result). */
export function workflowContentView(
  content: WorkflowContent,
): WorkflowContentView {
  return {
    job: content.job,
    steps: content.steps,
    results: content.results,
    claimKeys: content.claimKeys,
    seed: content.seed,
    ...(content.personFirst === undefined
      ? {}
      : { personFirst: content.personFirst }),
  };
}

/** What the workflow's newest attempt met; an attempt that failed on our side is never here. */
export const workflowLastAttemptSchema = z.strictObject({
  result: z.enum(['done', 'located', 'stopped', 'not_made']),
  /** The product's own sentence that stopped it; null unless stopped. */
  stoppedBy: z.string().nullable(),
});
export type WorkflowLastAttempt = z.infer<typeof workflowLastAttemptSchema>;

export const workflowVersionSchema = z.strictObject({
  id: canonicalUuidSchema,
  version: z.number().int().positive(),
  /** The version runs use: the ready one, else the newest not superseded. */
  inUse: z.boolean(),
  /** The job in a person's words; null for a version written before it had one. */
  job: z.string().nullable(),
  /** What is true in the product once the job is done; null as `job`. */
  outcome: z.string().nullable(),
  content: workflowContentViewSchema,
  brandVaultVersionId: canonicalUuidSchema,
  starterRepositoryId: canonicalUuidSchema.nullable(),
  starterRevision: z.string().nullable(),
  starterRepositoryName: z.string().nullable(),
  productStart: workflowProductStartSchema,
  /** The agent gets a browser. */
  browser: z.boolean(),
});
export const workflowCurrentVersionSchema = workflowVersionSchema.pick({
  id: true,
  version: true,
  productStart: true,
});
export type WorkflowCurrentVersion = z.infer<
  typeof workflowCurrentVersionSchema
>;
export const workflowSummarySchema = z.strictObject({
  id: canonicalUuidSchema,
  title: z.string(),
  productKey: z.string(),
  capabilityKey: z.string().nullable(),
  /** Null for a workflow written before workflows had a surface. */
  surface: simulationSurfaceSchema.nullable(),
  /** The version in use. */
  currentVersion: workflowCurrentVersionSchema.nullable(),
  lastAttempt: workflowLastAttemptSchema.nullable(),
  paused: z.boolean(),
  scenarioCount: z.number().int().nonnegative(),
  /**
   * A getting-started workflow's sign-up, set only where another live
   * workflow shares its title (ignoring case), the one case the list
   * tells rows apart by it: the key of the account it gets into, such as
   * `jobboard.example/api/members`. Null otherwise, before the Brand Vault has
   * a version, and where the API runs without simulations.
   */
  signUp: z.string().min(1).nullable(),
});
const workflowLastAttemptFilterSchema = z.enum([
  ...workflowLastAttemptSchema.shape.result.options,
  'none',
]);
const facetCount = z.number().int().nonnegative();
export const workflowListResponseSchema = z
  .strictObject({
    items: z.array(workflowSummarySchema),
    nextCursor: cursorSchema.nullable(),
    counts: z.strictObject({
      product: z.record(z.string(), facetCount),
      surface: z.partialRecord(simulationSurfaceSchema, facetCount),
      lastAttempt: z.record(workflowLastAttemptFilterSchema, facetCount),
      status: z.record(runScheduleStatusSchema, facetCount),
    }),
  })
  .meta({ id: 'WorkflowListResponse' });
/**
 * `q` matches the title or the product key. `productKey` is a comma-separated
 * list of keys whose catalogue name matches the same search, OR'd with that
 * text, and ignored when `q` is absent. A key cannot contain a comma.
 */
export const workflowListQuerySchema = paginationQuerySchema
  .safeExtend({
    q: listSearchSchema.optional(),
    productKey: z.string().trim().max(4_000).optional(),
    product: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .optional()
      .describe(
        'Filter by exact product key. Separate multiple keys with commas.',
      ),
    surface: commaSeparatedChoices(simulationSurfaceSchema.options)
      .optional()
      .describe(
        'Filter by listed surface. Separate multiple surfaces with commas.',
      ),
    lastAttempt: commaSeparatedChoices(workflowLastAttemptFilterSchema.options)
      .optional()
      .describe(
        'Filter by the last attempt result, or none for no result. Separate choices with commas.',
      ),
    status: commaSeparatedChoices(runScheduleStatusSchema.options)
      .optional()
      .describe('Filter by active or paused. Separate choices with commas.'),
  })
  .meta({ id: 'WorkflowListQuery' });
export type WorkflowListQuery = z.infer<typeof workflowListQuerySchema>;
export const workflowScenarioSchema = z.strictObject({
  id: canonicalUuidSchema,
  kind: z.enum(['not_named', 'named', 'head_to_head']),
  ask: z.string(),
  persona: z.string().nullable(),
  version: z.number().int().positive(),
  heldOut: z.boolean(),
  paused: z.boolean(),
});
/** `versions`: the version in use and the earlier ones; one being checked that is not in use is left out. */
export const workflowDetailSchema = workflowSummarySchema.extend({
  versions: z.array(workflowVersionSchema),
  scenarios: z.array(workflowScenarioSchema),
});
/** A workflow's full definition, as a person writes it. */
export const workflowDefinitionRequestSchema = z.strictObject({
  title: z.string().trim().min(1),
  productKey: z.string().trim().min(1),
  brandVaultVersionId: canonicalUuidSchema,
  /** Version 1, or the content as `GET` returns it. */
  content: z.union([workflowContentV1Schema, workflowContentViewSchema]),
  starterRepositoryId: canonicalUuidSchema.nullable(),
  productStart: workflowProductStartSchema,
  browser: z.boolean(),
});
/**
 * A job in one sentence (the job in a person's words): Agentrail writes its
 * goal, and each surface gets its own workflow, tried there and written from
 * that attempt. The line is chosen when not given; without surfaces, every
 * surface the line has in its Brand Vault.
 */
export const workflowJobRequestSchema = z.strictObject({
  job: z.string().trim().min(1).max(500),
  title: z.string().trim().min(1).max(200).optional(),
  outcome: z.string().trim().min(1).max(1_000).optional(),
  productKey: z.string().trim().min(1).optional(),
  starterRepositoryId: canonicalUuidSchema.nullable().optional(),
  surfaces: z
    .array(simulationSurfaceSchema)
    .min(1)
    .refine((surfaces) => new Set(surfaces).size === surfaces.length, {
      message: 'Name each surface once.',
    })
    .optional(),
});
/**
 * Whether a job key is a Getting started (sign-up) job, `<line>/getting-started`
 * or `<line>/getting-started-<account>`: tried on its account's own surface,
 * so never moved.
 */
export function isGettingStartedKey(capabilityKey: string): boolean {
  return /^[^/]+\/getting-started(-|$)/.test(capabilityKey);
}
/** Moving a workflow's job to another surface of its product. */
export const workflowSurfaceRequestSchema = z.strictObject({
  surface: simulationSurfaceSchema,
});
export type WorkflowSurfaceRequest = z.infer<
  typeof workflowSurfaceRequestSchema
>;
/** The job's workflow on each surface; `added` is false for one that existed. */
export const workflowJobAddedSchema = z.strictObject({
  items: z.array(
    z.strictObject({ workflow: workflowDetailSchema, added: z.boolean() }),
  ),
});
export type WorkflowJobAdded = z.infer<typeof workflowJobAddedSchema>;
export const workflowUpdateRequestSchema =
  workflowDefinitionRequestSchema.extend({
    baseVersionId: canonicalUuidSchema,
  });
export const workflowArchiveResponseSchema = z.strictObject({
  archivedWorkflowId: canonicalUuidSchema,
});
export const workflowActionResponseSchema = z.strictObject({
  requested: z.literal(true),
});
/**
 * What Agentrail's last attempt at a workflow's job did and met, in the
 * agent's own words, for Ask Agentrail to explain "Why?". Null fields are
 * ones the ending does not have. Nothing secret is in a report: the agent
 * never holds a credential's value, and the record is masked.
 */
export const workflowLastAttemptDetailSchema = z.strictObject({
  attempt: z
    .strictObject({
      result: workflowLastAttemptSchema.shape.result,
      /** Where it was tried. */
      surface: simulationSurfaceSchema,
      /** The closed reason it was stopped, as the agent reported it. */
      stoppedReason: z.string().nullable(),
      /** The product's own words that stopped it. */
      stoppedBy: z.string().nullable(),
      /** The closed reason it could not be begun on this surface. */
      notMadeReason: z.string().nullable(),
      /** What showed it could not be begun. */
      notMadeBecause: z.string().nullable(),
      /** What the job needs first, as the agent found it. */
      neededFirst: z.string().nullable(),
      /** The agent's steps, in order: what it did, where, and what it saw. */
      steps: z.array(
        z.strictObject({
          action: z.string(),
          where: z.string(),
          saw: z.string(),
        }),
      ),
    })
    .nullable(),
});
export type WorkflowLastAttemptDetail = z.infer<
  typeof workflowLastAttemptDetailSchema
>;

/** What a workflow's readiness check answers: what its last attempt met; it starts nothing. */
export const workflowReadinessResponseSchema = z.strictObject({
  lastAttempt: workflowLastAttemptSchema.nullable(),
});
export type WorkflowSummary = z.infer<typeof workflowSummarySchema>;
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;
export type WorkflowJobRequest = z.infer<typeof workflowJobRequestSchema>;
export type WorkflowDefinitionRequest = z.infer<
  typeof workflowDefinitionRequestSchema
>;
export type WorkflowUpdateRequest = z.infer<typeof workflowUpdateRequestSchema>;

export const workflowOptionsSchema = z.strictObject({
  preparationOperations: z.array(
    z.strictObject({
      productKey: z.string(),
      id: canonicalUuidSchema,
      label: z.string(),
    }),
  ),
  brandVaultVersionId: canonicalUuidSchema.nullable(),
  /** Each line with the surfaces a job can be tried on there. */
  products: z.array(
    z.strictObject({
      key: z.string(),
      name: z.string(),
      surfaces: z.array(simulationSurfaceSchema),
    }),
  ),
  facts: z.array(
    z.strictObject({ id: canonicalUuidSchema, label: z.string() }),
  ),
});

export const workflowOptionsQuerySchema = z.strictObject({
  brandVaultVersionId: canonicalUuidSchema.optional(),
});

// The operators' gate verdicts (workflows LLD §7.7): every generated or
// edited workflow version across workspaces, with its gate, for the admin
// panel only. A customer route never carries any of it.

/** The list's filters. */
export const ADMIN_GATE_VERDICT_FILTERS = [
  'all',
  'failed',
  'checking',
  'never_gated',
] as const;

/** One gate state per version, from its status and attention reason. */
export const ADMIN_GATE_STATES = [
  'checking',
  'passed',
  'failed_known_good',
  'failed_checks',
  'never_gated',
  'superseded',
] as const;

export const adminGateVerdictListQuerySchema = paginationQuerySchema
  .extend({
    gate: z.enum(ADMIN_GATE_VERDICT_FILTERS).default('all'),
    workspaceId: canonicalUuidSchema.optional(),
  })
  .strict();
export type AdminGateVerdictListQuery = z.infer<
  typeof adminGateVerdictListQuerySchema
>;

export const adminGateVerdictSchema = z.strictObject({
  workflowVersionId: canonicalUuidSchema,
  workflowId: canonicalUuidSchema,
  workspaceId: canonicalUuidSchema,
  workspaceName: z.string(),
  organizationName: z.string(),
  title: z.string(),
  productKey: z.string(),
  surface: simulationSurfaceSchema.nullable(),
  version: z.number().int().positive(),
  inUse: z.boolean(),
  basis: workflowVersionBasisSchema.nullable(),
  /** Where the version came from: an attempt, a run, the docs, the job alone, a person; null for version 1. */
  writtenFrom: z.enum(['attempt', 'run', 'docs', 'job', 'person']).nullable(),
  gate: z.enum(ADMIN_GATE_STATES),
  /** The gate's sentence, when it failed. */
  reason: z.string().nullable(),
  changedAt: z.iso.datetime(),
  provenAttemptId: canonicalUuidSchema.nullable(),
  provenRunId: canonicalUuidSchema.nullable(),
  gateRuns: z.array(
    z.strictObject({
      id: canonicalUuidSchema,
      kind: z.enum(['known_good', 'do_nothing']),
      status: z.string(),
    }),
  ),
});
export type AdminGateVerdict = z.infer<typeof adminGateVerdictSchema>;

export const adminGateVerdictListSchema = paginatedResponseSchema(
  adminGateVerdictSchema,
  'AdminGateVerdictList',
);
export type AdminGateVerdictList = z.infer<typeof adminGateVerdictListSchema>;

export const workflowPauseRequestSchema = z.strictObject({
  workflowIds: bulkIdsSchema,
  paused: z.boolean(),
});

export const workflowPauseResponseSchema = z.strictObject({
  paused: z.boolean(),
  updatedWorkflowIds: z.array(canonicalUuidSchema),
  unchangedWorkflowIds: z.array(canonicalUuidSchema),
});

export type WorkflowPauseRequest = z.infer<typeof workflowPauseRequestSchema>;
