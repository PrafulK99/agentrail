import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';
import { simulationSurfaceSchema } from '../simulations/closed-values.js';
import { partStateSchema } from '../simulations/record.js';

/**
 * Brand discovery's attempts: one definition per boundary between the
 * sandbox's recorder, the API and the readers of an attempt's record
 * (runner-recording LLD §4; interface decisions A7, A8, A10, A11, A18).
 * Every name is camelCase. `stoppedBy` is the product's own words and
 * `stoppedReason` its closed value.
 *
 * Each kind's report is the `report` tool's input schema, so each is one
 * flat object: a closed value is an enum, and a rule the designs put in the
 * schema ("`stoppedBy` required with `stopped`") is a refinement, which the
 * recorder and the API apply when they parse the report.
 *
 * Parity of the two kind and result lists with the database enums is proven
 * by `agentrail/apps/api/test/contracts-database-enum-parity.test.ts`.
 */

export const BRAND_ATTEMPT_KINDS = [
  'getting_in',
  'keys',
  'explore',
  'job',
] as const;
export const brandAttemptKindSchema = z.enum(BRAND_ATTEMPT_KINDS);
export type BrandAttemptKind = z.infer<typeof brandAttemptKindSchema>;

/**
 * The four endings: the job's outcome was seen; the exact way to do it was
 * seen and not completed; the product's own answer stopped it; it could not
 * be begun on this surface.
 */
export const BRAND_ATTEMPT_RESULTS = [
  'done',
  'located',
  'stopped',
  'not_made',
] as const;
export const brandAttemptResultSchema = z.enum(BRAND_ATTEMPT_RESULTS);
export type BrandAttemptResult = z.infer<typeof brandAttemptResultSchema>;

/**
 * The record files a step may cite, one closed set (A8). `seq` is unique
 * within a file, not across files, so a citation always names its file.
 */
export const ATTEMPT_EVENT_FILES = [
  'stream',
  'network',
  'pages',
  'cdp',
] as const;
export const attemptEventFileSchema = z.enum(ATTEMPT_EVENT_FILES);

/** The tools an attempt's agent may be given. */
export const ATTEMPT_TOOLS = [
  'report',
  'save_credential',
  'read_mail',
] as const;
export const attemptToolSchema = z.enum(ATTEMPT_TOOLS);

/** How the agent's process ended, written by the recorder, never by the agent. */
export const ATTEMPT_ENDED_BY = [
  'agent',
  'time_budget',
  'turn_limit',
  'agent_failed',
  // The agent never started (its process could not be spawned): ours, never
  // the agent's failure, as the runner's `could_not_start`.
  'could_not_start',
  // We stopped the agent: the proxy stopped under it, so nothing more it did
  // could be recorded. Ours, as the runner's `interrupted`; its times are as
  // they were, the end being the moment it was stopped.
  'interrupted',
] as const;

/** The line in one record file that a field rests on. */
export const citedEventSchema = z.strictObject({
  file: attemptEventFileSchema,
  seq: z.number().int().nonnegative(),
});
export type CitedEvent = z.infer<typeof citedEventSchema>;

/** One thing the agent did or saw, resting on a recorded event. */
export const attemptStepSchema = z.strictObject({
  action: z.string().min(1),
  where: z.string().min(1),
  saw: z.string().min(1),
  event: citedEventSchema,
});

/**
 * What a located step found, typed by its surface (A7): the shape a
 * workflow step's match is built from. Placeholders in a command's
 * arguments are in angle brackets.
 */
export const attemptFoundSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('request'),
    method: z.string().min(1),
    host: z.string().min(1),
    path: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal('command'),
    binary: z.string().min(1),
    args: z.array(z.string()),
  }),
  z.strictObject({
    kind: z.literal('browser'),
    host: z.string().min(1),
    path: z.string().min(1),
    control: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal('mcp_call'),
    server: z.string().min(1),
    tool: z.string().min(1),
  }),
]);
export type AttemptFound = z.infer<typeof attemptFoundSchema>;

const isoTimeSchema = z.iso.datetime({ offset: true });

/**
 * `stoppedBy` is required with `stopped`: in the schema for getting in and
 * keys (access LLD §5). The explore and job reports leave it to their report
 * check (explore-attempts LLD §5.5, §6.5), which says what is missing.
 */
function stoppedByWithStopped(
  report: { readonly result: string; readonly stoppedBy: string | null },
  context: z.RefinementCtx,
): void {
  if (report.result === 'stopped' && report.stoppedBy === null)
    context.addIssue({
      code: 'custom',
      path: ['stoppedBy'],
      message: 'A stopped report gives the product’s own words in stoppedBy.',
    });
}

// Getting in (access LLD §5, D7). `located` is never a getting-in result.

/** Why getting in was stopped: closed; `other` says what in `stoppedBy`. */
export const GETTING_IN_STOPPED_REASONS = [
  'captcha',
  'network_blocked',
  'phone',
  'card',
  'work_email',
  'plus_rejected',
  'mail_domain_rejected',
  'invite_or_waitlist',
  'sso_only',
  'sales_only',
  'mail_not_arrived',
  'rate_limited',
  'wrong_login',
  'second_factor',
  'email_code_required',
  'account_gone',
  'other',
] as const;
export const gettingInStoppedReasonSchema = z.enum(GETTING_IN_STOPPED_REASONS);
export type GettingInStoppedReason = z.infer<
  typeof gettingInStoppedReasonSchema
>;

export const gettingInReportSchema = z
  .strictObject({
    result: z.enum(['done', 'stopped', 'not_made']),
    /** How it signed in; set with `done`. */
    mode: z
      .enum(['signed_up', 'signed_in', 'state_valid', 'recovered'])
      .nullable(),
    stoppedReason: gettingInStoppedReasonSchema.nullable(),
    /** The product offers no account. */
    notMadeReason: z.enum(['no_sign_up']).nullable(),
    stoppedBy: z.string().min(1).nullable(),
    signedIn: z
      .strictObject({
        surface: z.enum(['web_app', 'sign_up']),
        url: z.string().min(1),
        event: citedEventSchema,
      })
      .nullable(),
    signUpUrl: z.string().min(1).nullable(),
    signInUrl: z.string().min(1).nullable(),
    method: z
      .enum(['password', 'email_link', 'emailed_code', 'sso'])
      .nullable(),
    steps: z.array(attemptStepSchema),
    leftBehind: z.array(z.string().min(1)),
    waitUntil: isoTimeSchema.nullable(),
  })
  .superRefine(stoppedByWithStopped);
export type GettingInReport = z.infer<typeof gettingInReportSchema>;

// Keys (access LLD §5, D10).

export const KEYS_STOPPED_REASONS = [
  'paid_plan',
  'interactive_only',
  'key_rejected',
  'rate_limited',
  /**
   * The sign-in a key needs goes only through GitHub or Google, where we
   * hold no account: the attempt ends as ours, never as the product's
   * refusal (decided 2026-11-20).
   */
  'sso_only',
  'other',
] as const;
export const keysStoppedReasonSchema = z.enum(KEYS_STOPPED_REASONS);

export const keysReportSchema = z
  .strictObject({
    result: z.enum(['done', 'stopped', 'not_made']),
    mode: z.enum(['key_made', 'key_valid']).nullable(),
    stoppedReason: keysStoppedReasonSchema.nullable(),
    /** The product offers no key for this surface. */
    /**
     * The product offers no key for this surface (`no_key_feature`), or the
     * surface has no read it refuses without a key, so none can be proven
     * here (`no_key_read`), or the only credential it gives is a sign-in
     * token that expires within the hour (`short_lived_token`).
     */
    notMadeReason: z
      .enum(['no_key_feature', 'no_key_read', 'short_lived_token'])
      .nullable(),
    stoppedBy: z.string().min(1).nullable(),
    /** The page the key was made on. */
    madeAt: z.string().min(1).nullable(),
    /** The call the key was accepted on; required with `done`. */
    accepted: citedEventSchema.nullable(),
    steps: z.array(attemptStepSchema),
    leftBehind: z.array(z.string().min(1)),
    waitUntil: isoTimeSchema.nullable(),
  })
  .superRefine((report, context) => {
    stoppedByWithStopped(report, context);
    if (report.result === 'done' && report.accepted === null)
      context.addIssue({
        code: 'custom',
        path: ['accepted'],
        message: 'A done keys report cites the call the key was accepted on.',
      });
  });
export type KeysReport = z.infer<typeof keysReportSchema>;

// Exploring (explore-attempts LLD §5.4). An MCP server is covered when its
// tools, resources and prompts were each read (plan §17 r: no cut). A
// section cites the page-log line where it was opened, and a stopped or
// not-made report says why in its closed reason: both in the schema, so the
// recorder's report tool tells the agent what to fix (LLD §5.5).

const exploredEntrySchema = z.strictObject({
  name: z.string().min(1),
  purpose: z.string().min(1),
  event: citedEventSchema,
});

export const exploreReportSchema = z
  .strictObject({
    result: z.enum(['done', 'stopped', 'not_made']),
    /** The web app's sections; empty for other surfaces. */
    sections: z.array(
      z.strictObject({
        name: z.string().min(1),
        url: z.string().min(1),
        /** One of the given lines, or null. */
        line: z.string().min(1).nullable(),
        purpose: z.string().min(1),
        canDo: z.array(
          z.strictObject({
            text: z.string().min(1),
            control: z.string().min(1),
          }),
        ),
        needsPlan: z.boolean(),
        event: citedEventSchema.extend({ file: z.literal('pages') }),
      }),
    ),
    tools: z.array(exploredEntrySchema),
    resources: z.array(exploredEntrySchema),
    prompts: z.array(exploredEntrySchema),
    commands: z.array(
      z.strictObject({
        command: z.string().min(1),
        purpose: z.string().min(1),
        event: citedEventSchema,
      }),
    ),
    cli: z
      .strictObject({
        install: z.string().min(1),
        binary: z.string().min(1),
        login: z.string().min(1),
      })
      .nullable(),
    notOpened: z.array(z.string().min(1)),
    forcedFirst: z.string().min(1).nullable(),
    stoppedReason: z
      .enum(['paid_plan', 'permission', 'product_error', 'other'])
      .nullable(),
    stoppedBy: z.string().min(1).nullable(),
    notMadeReason: z
      .enum(['surface_unreachable', 'signed_out', 'other'])
      .nullable(),
    /** What showed the stop or the not-made. */
    endedEvent: citedEventSchema.nullable(),
    leftBehind: z.array(z.string().min(1)),
  })
  .superRefine((report, context) => {
    if (report.result === 'stopped' && report.stoppedReason === null)
      context.addIssue({
        code: 'custom',
        path: ['stoppedReason'],
        message: 'A stopped report says why in stoppedReason.',
      });
    if (report.result === 'not_made' && report.notMadeReason === null)
      context.addIssue({
        code: 'custom',
        path: ['notMadeReason'],
        message: 'A not-made report says why in notMadeReason.',
      });
  });
export type ExploreReport = z.infer<typeof exploreReportSchema>;

// A job attempt (explore-attempts LLD §6.4).

export const JOB_STOPPED_REASONS = [
  'paid_plan',
  'quota',
  'rate_limit',
  'permission',
  'verification',
  'product_error',
  'other',
] as const;
export const JOB_NOT_MADE_REASONS = [
  'surface_unreachable',
  'signed_out',
  'not_offered_here',
  'needs_outside',
  'other',
] as const;

export const jobReportSchema = z
  .strictObject({
    result: brandAttemptResultSchema,
    steps: z.array(
      attemptStepSchema.extend({
        /** Set on a step that located the path. */
        found: attemptFoundSchema.nullable(),
      }),
    ),
    outcome: z
      .strictObject({ text: z.string().min(1), event: citedEventSchema })
      .nullable(),
    stoppedReason: z.enum(JOB_STOPPED_REASONS).nullable(),
    stoppedBy: z.string().min(1).nullable(),
    notMadeReason: z.enum(JOB_NOT_MADE_REASONS).nullable(),
    notMadeBecause: z.string().min(1).nullable(),
    /** The product's answer that stopped it, or what showed it could not be begun. */
    endedEvent: citedEventSchema.nullable(),
    neededFirst: z.string().min(1).nullable(),
    leftBehind: z.array(z.string().min(1)),
    waitUntil: isoTimeSchema.nullable(),
  })
  // What each ending must hold (explore-attempts LLD §6.5), in the schema so
  // the recorder's report tool tells the agent what is missing.
  .superRefine((report, context) => {
    const missing = (path: string, message: string) =>
      context.addIssue({ code: 'custom', path: [path], message });
    if (report.result === 'done' && report.outcome === null)
      missing(
        'outcome',
        'A done report gives the outcome: the product’s answer and the event that shows it.',
      );
    if (
      report.result === 'located' &&
      !report.steps.some(({ found }) => found !== null)
    )
      missing(
        'steps',
        'A located report has a step whose found gives the exact path.',
      );
    if (report.result === 'stopped' && report.stoppedReason === null)
      missing('stoppedReason', 'A stopped report says why in stoppedReason.');
    if (report.result === 'not_made') {
      if (report.notMadeReason === null)
        missing(
          'notMadeReason',
          'A not-made report says why in notMadeReason.',
        );
      if (report.notMadeBecause === null)
        missing(
          'notMadeBecause',
          'A not-made report says what showed it in notMadeBecause.',
        );
    }
  });
export type JobReport = z.infer<typeof jobReportSchema>;

/** Each kind's part of the report, the `report` tool's input for that kind. */
export const attemptAgentReportSchemas = {
  getting_in: gettingInReportSchema,
  keys: keysReportSchema,
  explore: exploreReportSchema,
  job: jobReportSchema,
} as const satisfies Record<BrandAttemptKind, z.ZodType>;

// What the agent's tools send and answer (A11; access LLD §6.4).

export const HOW_SUPPLIED_AS = ['header', 'variable', 'query', 'flag'] as const;

/**
 * How a saved key is supplied. `signInToken` and `check` mark a key that is
 * the token a sign-in returned, and the harmless read the product accepted
 * with it (access LLD §17.3); kept in the attempt's report, never a column.
 */
export const howSuppliedSchema = z.strictObject({
  as: z.enum(HOW_SUPPLIED_AS),
  name: z.string().min(1),
  scheme: z.string().min(1).optional(),
  hosts: z.array(z.string().min(1)).min(1),
  signInToken: z.literal(true).optional(),
  check: z
    .strictObject({ method: z.string().min(1), url: z.string().min(1) })
    .optional(),
});
export type HowSupplied = z.infer<typeof howSuppliedSchema>;

/**
 * "Read my mail": the recorder keeps both fields, never the model. With no
 * `after` (no read has returned mail yet) the API reads from the attempt's
 * own window, which can start before the agent did: an invitation or a late
 * confirmation sent earlier is handed over. `after` is then the newest
 * `received` handed over, and `seen` every message id handed over, since
 * mail is stamped in whole seconds and two can share one.
 */
export const readMailRequestSchema = z.strictObject({
  after: isoTimeSchema.optional(),
  seen: z.array(z.string().min(1)),
});
export const readMailResponseSchema = z.strictObject({
  /** Oldest first; possibly empty. */
  messages: z.array(
    z.strictObject({
      id: z.string().min(1),
      received: isoTimeSchema,
      from: z.string(),
      subject: z.string(),
      text: z.string(),
    }),
  ),
});

/** The fields of the "save credential" body and its tool input. */
const saveCredentialShape = {
  kind: z.enum(['login', 'emailed_code', 'api_key']),
  surface: z.strictObject({
    kind: simulationSurfaceSchema,
    url: z.string().min(1),
  }),
  login: z.string().min(1).optional(),
  secret: z.string().min(1).optional(),
  signInUrl: z.string().min(1).optional(),
  howSupplied: howSuppliedSchema.optional(),
};

function saveCredentialRules(
  body: {
    readonly kind: string;
    readonly login?: string | undefined;
    readonly secret?: string | undefined;
    readonly secretFromEnv?: string | undefined;
    readonly signInUrl?: string | undefined;
    readonly howSupplied?: HowSupplied | undefined;
  },
  context: z.RefinementCtx,
): void {
  const missing = (field: string) =>
    context.addIssue({
      code: 'custom',
      path: [field],
      message: `A ${body.kind} needs ${field}.`,
    });
  const forbidden = (field: string) =>
    context.addIssue({
      code: 'custom',
      path: [field],
      message: `A ${body.kind} does not take ${field}.`,
    });
  const hasSecret =
    body.secret !== undefined || body.secretFromEnv !== undefined;
  if (body.kind !== 'emailed_code' && !hasSecret) missing('secret');
  if (body.kind === 'emailed_code' && body.secret !== undefined)
    forbidden('secret');
  if (body.kind === 'emailed_code' && body.secretFromEnv !== undefined)
    forbidden('secretFromEnv');
  if (body.secret !== undefined && body.secretFromEnv !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['secretFromEnv'],
      message: 'Give secret or secretFromEnv, not both.',
    });
  if (body.kind !== 'api_key' && body.login === undefined) missing('login');
  if (body.kind !== 'api_key' && body.signInUrl === undefined)
    missing('signInUrl');
  if (body.kind === 'api_key' && body.login !== undefined) forbidden('login');
  if (body.kind === 'api_key' && body.signInUrl !== undefined)
    forbidden('signInUrl');
  if (body.kind === 'api_key' && body.howSupplied === undefined)
    missing('howSupplied');
}

/**
 * "Save credential", one flat object. `secret` is required unless the kind
 * is `emailed_code`; `login` and `signInUrl` for the two login kinds;
 * `howSupplied` for a key (access LLD §6.4).
 */
export const saveCredentialRequestSchema = z
  .strictObject(saveCredentialShape)
  .superRefine(saveCredentialRules);
export type SaveCredentialRequest = z.infer<typeof saveCredentialRequestSchema>;

/**
 * The `save_credential` tool's input: the API's body, or, in place of
 * `secret`, the name of a variable the agent was handed (`PRODUCT_KEY`),
 * which the recorder fills in before it sends the body. A key handed in is
 * so saved without ever entering the agent's text (parent's decision,
 * 2026-11-21).
 */
export const saveCredentialToolInputSchema = z
  .strictObject({
    ...saveCredentialShape,
    secretFromEnv: z.string().min(1).optional(),
  })
  .superRefine(saveCredentialRules);

export const saveCredentialResponseSchema = z.strictObject({
  saved: z.literal(true),
  surfaceEntityId: canonicalUuidSchema,
});

/**
 * A signed-in browser, in Playwright's storage-state shape plus the page it
 * was signed in on (access LLD D6). The recorder loads it before the agent
 * starts and reads it after a getting in ends done.
 */
export const browserStateSchema = z.strictObject({
  signedInUrl: z.string().min(1),
  cookies: z.array(
    z.strictObject({
      name: z.string(),
      value: z.string(),
      domain: z.string(),
      path: z.string(),
      expires: z.number(),
      httpOnly: z.boolean(),
      secure: z.boolean(),
      sameSite: z.enum(['Strict', 'Lax', 'None']),
    }),
  ),
  origins: z.array(
    z.strictObject({
      origin: z.string().min(1),
      localStorage: z.array(
        z.strictObject({ name: z.string(), value: z.string() }),
      ),
    }),
  ),
});
export type BrowserState = z.infer<typeof browserStateSchema>;

/** The document the API stores, encrypted: the state and when it was saved. */
export const storedBrowserStateSchema = browserStateSchema.extend({
  savedAt: isoTimeSchema,
});
export type StoredBrowserState = z.infer<typeof storedBrowserStateSchema>;

/** `PUT …/browser-state`, sent by the recorder, never a tool. */
export const browserStatePutRequestSchema = browserStateSchema.extend({
  surfaceEntityId: canonicalUuidSchema,
});

// The record's envelope (runner-recording LLD §4.5).

/** One entry per accepted "save credential"; no secret. */
export const attemptSavedSchema = z.strictObject({
  surfaceEntityId: canonicalUuidSchema,
  kind: z.enum(['login', 'emailed_code', 'api_key']),
  howSupplied: howSuppliedSchema.nullable(),
});
export type AttemptSaved = z.infer<typeof attemptSavedSchema>;

/** The parts of an attempt's record. */
export const ATTEMPT_RECORD_PARTS = [
  'stream',
  'stderr',
  'network',
  'setup',
  'browser',
  'session',
] as const;

/**
 * What the attempt's agent spent, as Claude Code's own last event says it:
 * its `modelUsage`, forwarded by the recorder as it was printed, as soon as
 * the agent ends and before the record is uploaded, so an attempt whose
 * record storage refused keeps its spend. The API reads it: each key's
 * `costUSD` (Claude Code's sum of each call at that call's rates, so a
 * call's long-context price is kept) under its canonical model. Only those
 * two fields are read; the rest are left as Claude Code prints them.
 */
export const attemptModelUsageSchema = z.strictObject({
  agentEndedAt: isoTimeSchema,
  modelUsage: z.record(
    z.string().min(1),
    z.object({
      costUSD: z.number().nonnegative(),
      canonicalModel: z.string().min(1).optional(),
    }),
  ),
});
export type AttemptModelUsage = z.infer<typeof attemptModelUsageSchema>;

/**
 * The report the recorder sends: how the agent ended and what each record
 * part holds (both the recorder's), the credentials saved, and the agent's
 * own part, null when it never reported.
 */
export function attemptReportEnvelope<Agent extends z.ZodType>(agent: Agent) {
  return z.strictObject({
    ended: z
      .strictObject({
        by: z.enum(ATTEMPT_ENDED_BY),
        exitCode: z.number().int().nullable(),
        agentVersion: z.string().nullable(),
        costUsd: z.number().nonnegative().nullable(),
        /**
         * When the agent was started and when it ended, kept by the
         * recorder: the API reads each cited event's phase against them
         * when it runs the report check again. Null exactly when the agent
         * never started, so no time that did not happen is stored.
         */
        agentStartedAt: isoTimeSchema.nullable(),
        agentEndedAt: isoTimeSchema.nullable(),
      })
      .superRefine((ended, context) => {
        const neverStarted = ended.by === 'could_not_start';
        for (const field of ['agentStartedAt', 'agentEndedAt'] as const) {
          if ((ended[field] === null) !== neverStarted)
            context.addIssue({
              code: 'custom',
              path: [field],
              message: neverStarted
                ? `An agent that never started has no ${field}.`
                : `An agent that started needs ${field}.`,
            });
        }
      }),
    recordParts: z.record(z.enum(ATTEMPT_RECORD_PARTS), partStateSchema),
    saved: z.array(attemptSavedSchema),
    /**
     * The last "read my mail" ended without the inbox read, for any reason
     * on our side, so the agent may have missed mail: its "mail did not
     * arrive" is ours, never the product's. A later read that reaches the
     * inbox clears it. Absent from a recorder older than this field.
     */
    mailUnreadable: z.boolean().optional(),
    agent: agent.nullable(),
  });
}

/** The recorder's input: one file, read and deleted before the agent starts. */
export const attemptRecorderInputSchema = z.strictObject({
  attemptId: canonicalUuidSchema,
  /**
   * Picks the `report` tool's input schema from
   * `attemptAgentReportSchemas`, so the schema has one definition.
   */
  kind: brandAttemptKindSchema,
  /** The routes are built from this and the id. */
  apiOrigin: z.url({ protocol: /^https?$/ }),
  prompt: z.string().min(1),
  model: z.string().min(1),
  /**
   * The model API's host. The recorder keeps the model's calls off our proxy
   * (NO_PROXY) so Vercel's firewall, whose rule the API owns, adds the key.
   */
  modelHost: z.string().min(1),
  maxTurns: z.number().int().positive(),
  timeBudgetMs: z.number().int().positive(),
  browser: z.boolean(),
  productHosts: z.array(z.string().min(1)),
  /**
   * The hosts of the one surface a keys attempt is for: its accepted call
   * must be on one of them (access LLD §5.3). Absent for other kinds.
   */
  surfaceHosts: z.array(z.string().min(1)).min(1).optional(),
  /**
   * The record's documentation surfaces, as entity keys (a host and a path,
   * or a URL): a keys attempt's stop never stands on a page or a response
   * under one of them. Absent for other kinds.
   */
  docsPaths: z.array(z.string().min(1)).optional(),
  tools: z.array(attemptToolSchema).min(1),
  /** Exact values replaced in the record. */
  secrets: z.array(z.string().min(1)),
  browserState: browserStateSchema.optional(),
  /**
   * Where the signed-in state is kept when the attempt saved no login (a
   * sign-in that found the state still valid, or a person's login): the
   * login's surface. A login the attempt saved wins.
   */
  stateSurfaceEntityId: canonicalUuidSchema.optional(),
  /** Read and send the signed-in state after a report is accepted done. */
  saveBrowserState: z.boolean(),
  /** Given to the agent's process; every value also joins `secrets`. */
  environment: z.record(z.string(), z.string()),
  /** Added to the agent's MCP file. */
  mcpServers: z.array(
    z.strictObject({
      name: z.string().min(1),
      url: z.string().min(1),
      headers: z.record(z.string(), z.string()),
    }),
  ),
  /** How long a "read my mail" call holds for mail. */
  mailWaitMs: z.number().int().positive().optional(),
  /** Fields whose words must be in their cited event's text. */
  literalFields: z.array(
    z.strictObject({ field: z.string().min(1), event: z.string().min(1) }),
  ),
  /**
   * What an outcome may cite, when the task's surface decides it: record
   * files (`network`, `pages`, …) and `browser_result`, a stream line that is
   * the browser's own showing of a product page (a page-showing browser
   * tool's result), never the agent's own words. A job on the API takes `network` and `pages`; one on
   * the web app takes `browser_result` too. Absent for any.
   */
  outcomeFiles: z
    .array(z.enum([...ATTEMPT_EVENT_FILES, 'browser_result']))
    .min(1)
    .optional(),
  /**
   * The report's steps must be listed in the order taken: within one record
   * file, no step cites a line before an earlier step's. A job's; absent
   * for a kind whose steps may cite out of order.
   */
  stepsInOrder: z.literal(true).optional(),
});
export type AttemptRecorderInput = z.infer<typeof attemptRecorderInputSchema>;

// Access (access LLD §6.5, §17.2).

/**
 * What an attempt is given to get into the product's surface, read inside
 * the runner's start step and never returned from it. Never crosses a wire.
 */
export type AttemptAccess =
  | 'none'
  | {
      readonly browserState?: StoredBrowserState;
      readonly environment?: Readonly<Record<string, string>>;
      readonly mcpServers?: readonly {
        readonly name: string;
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
      }[];
      /** Every secret value above, for the replace list. */
      readonly secrets: readonly string[];
      /** One sentence, no secret: "The key is in MAILER_API_KEY." */
      readonly howSupplied: string;
      /** The newest `updated_at` among the credential rows used. */
      readonly accessAt: string;
    };

/**
 * The words the Access page shows. `could_not_check`: the newest getting in
 * ended with a failure of ours, and nothing tries again until an Admin asks
 * or the next discovery run.
 */
export const ACCESS_STATES = [
  'signed_in',
  'refused',
  'still_trying',
  'could_not_check',
  'not_needed',
] as const;
export const accessStateSchema = z.enum(ACCESS_STATES);
export type AccessState = z.infer<typeof accessStateSchema>;

export const accessReadResponseSchema = z.strictObject({
  state: accessStateSchema,
  reason: z.enum([...GETTING_IN_STOPPED_REASONS, 'no_sign_up']).nullable(),
  stoppedBy: z.string().nullable(),
  surface: z
    .strictObject({
      id: canonicalUuidSchema,
      kind: simulationSurfaceSchema,
      name: z.string(),
      host: z.string(),
    })
    .nullable(),
  waysIn: z.array(z.enum(['share_login', 'invite_address'])),
  inviteAddress: z.string().nullable(),
  showAsk: z.boolean(),
});
export type AccessReadResponse = z.infer<typeof accessReadResponseSchema>;
