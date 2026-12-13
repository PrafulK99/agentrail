import { z } from 'zod';
import { journeyIpLocationSchema } from './ip-location.js';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  pageNumberQueryShape,
  pageNumberResponseSchema,
} from './auth-tenancy/common.js';
import { JOURNEY_SURFACES } from './journey-ingest.js';
import { journeyFilterQuerySchema } from './journey-filters.js';

/**
 * A workspace's agent journeys, as its members read them in the web app:
 * who walked each journey and how that is known, and each step with how it
 * was joined to the rest.
 */

/**
 * Who drove a journey, as far as its steps tell. A `crawler` reads the web for
 * an index or a training set and does nobody's task; the journeys list leaves
 * it out unless asked for it.
 */
export const JOURNEY_ACTOR_KINDS = [
  'agent',
  'person',
  'unknown',
  'crawler',
] as const;
export type JourneyActorKind = (typeof JOURNEY_ACTOR_KINDS)[number];

/**
 * How who walked it is known: `verified` by a credential the customer's
 * service checked (an agent's registration, a signed-in person), `declared`
 * by what the actor says of itself (its user agent, its MCP client),
 * `observed` by how its pages were used (the pointer path before clicks,
 * the typing cadence) or how its calls were made (its harness and model,
 * read from the wire), which nothing named or checked.
 */
export const JOURNEY_ACTOR_BASES = [
  'verified',
  'declared',
  'observed',
] as const;
export type JourneyActorBasis = (typeof JOURNEY_ACTOR_BASES)[number];

/** Who drove a browser step, from how its page was used. */
export const JOURNEY_STEP_DRIVERS = ['agent', 'person', 'unknown'] as const;
export type JourneyStepDriver = (typeof JOURNEY_STEP_DRIVERS)[number];

/** The rule that decided a step's driver (the engine's `DRIVER_RULES`). */
export const JOURNEY_STEP_DRIVER_RULES = [
  'no-evidence',
  'modality',
  'model',
  'teleport-clicks',
  'machine-typing',
  'scripted-input',
  'pointer-path',
  'human-typing',
  'mixed',
] as const;
export type JourneyStepDriverRule = (typeof JOURNEY_STEP_DRIVER_RULES)[number];

/**
 * How a step is in its journey: `anchor` is the step the others are joined
 * to, its first that signed in or else its first; `verified` was joined to it
 * by proofs (one trace, one session, a link marker, one registration);
 * `inferred` by the model, with its estimate; `ambiguous` has competing
 * placements. Legacy anchor labels do not encode placement; the inspection
 * response carries anchor role and placement separately.
 */
export const JOURNEY_STEP_EVIDENCE = [
  'anchor',
  'verified',
  'inferred',
  'ambiguous',
] as const;
export type JourneyStepEvidence = (typeof JOURNEY_STEP_EVIDENCE)[number];

/**
 * The proof or the model that joined a step to the rest, or the request a
 * server's untraced call ran inside (`nested_call`), which is no proof either.
 */
export const JOURNEY_STEP_JOINS = [
  'trace',
  'session',
  'marker',
  'registration',
  'inferred',
  'nested_call',
] as const;
export type JourneyStepJoin = (typeof JOURNEY_STEP_JOINS)[number];

/** The rule that named a journey's harness (the engine's `HARNESS_RULES`). */
export const JOURNEY_HARNESS_RULES = [
  'claude-code-mcp',
  'claude-code-mcp-ordered',
  'codex-mcp',
  'codex-mcp-ordered',
] as const;
export type JourneyHarnessRule = (typeof JOURNEY_HARNESS_RULES)[number];

/**
 * Why the wire rows named a journey's harness, or named none (the engine's
 * `WIRE_STATES`): `not_read`, no MCP `POST` carried the `Accept` and header
 * names a row reads; `no_match`, some did and none matched a row;
 * `outnumbered`, one row's calls matched but too few of the calls read to
 * name it; `mixed`, two rows matched; `matched`, a row named it.
 */
export const JOURNEY_WIRE_STATES = [
  'not_read',
  'no_match',
  'outnumbered',
  'mixed',
  'matched',
] as const;
export type JourneyWireState = (typeof JOURNEY_WIRE_STATES)[number];

/** The MCP calls a step names by what they called. */
export const JOURNEY_MCP_METHODS = [
  'tools/call',
  'resources/read',
  'prompts/get',
] as const;
export type JourneyMcpMethod = (typeof JOURNEY_MCP_METHODS)[number];

/**
 * Whether one harness was named, or two showed on one journey: `mixed`, two
 * that made calls; `conflict`, one a step declared or a check named and
 * another the calls were made by.
 */
export const JOURNEY_HARNESS_STATES = ['named', 'mixed', 'conflict'] as const;
export type JourneyHarnessState = (typeof JOURNEY_HARNESS_STATES)[number];

/** What proved who runs an agent: a verified signature, the operator's OAuth client, or the edge platform's directory of bots. */
export const JOURNEY_OPERATOR_VIA = [
  'signature',
  'oauth_client',
  'verified_bot',
] as const;
export type JourneyOperatorVia = (typeof JOURNEY_OPERATOR_VIA)[number];

/** Opt in to diagnostic flags; older strict readers receive their original shape. */
export const JOURNEY_DIAGNOSTICS_HEADER = 'x-argus-journey-diagnostics';
/**
 * Opt in to who runs the agent: a list item's `operator`, and an
 * inspection's behaviour `operator` and `harnessState` (the harness's
 * versions and whether two showed); older strict readers receive their
 * original shape.
 */
export const JOURNEY_IDENTITY_HEADER = 'x-argus-journey-identity';
/**
 * Opt in to `harnessState`'s wire reading (`wire`, `row`, `alsoDeclared`):
 * what a wire row could read of a journey's calls and which harness's row it
 * matched; older strict readers receive their original shape.
 */
export const JOURNEY_WIRE_HEADER = 'x-argus-journey-wire';
/**
 * Opt in to an inspection's behaviour `wireReading`: why the wire rows named
 * its harness or named none, with the calls read and matched, on a journey
 * of MCP calls whether or not a harness was named; older strict readers
 * receive their original shape.
 */
export const JOURNEY_WIRE_READING_HEADER = 'x-argus-journey-wire-reading';
/**
 * Opt in to a step's MCP call (`mcp`) and body sizes (`http.requestBytes`,
 * `http.responseBytes`); older strict readers receive their original shape.
 */
export const JOURNEY_MCP_HEADER = 'x-argus-journey-mcp';
/**
 * Opt in to the `crawler` actor kind on an inspection's journey; an older
 * strict reader receives `agent`, as it showed a crawler before the kind.
 */
export const JOURNEY_CRAWLER_HEADER = 'x-argus-journey-crawler';
/**
 * Opt in to a step's CLI command (`cli`) and the `same_egress` check on a
 * CLI session's links; an older strict reader receives neither, the check
 * as `other_condition`.
 */
export const JOURNEY_CLI_HEADER = 'x-argus-journey-cli';
/**
 * Opt in to the `scripted-input` driver rule on a step; an older strict
 * reader receives that step with no driver, as it knows no such rule.
 */
export const JOURNEY_SCRIPTED_INPUT_HEADER = 'x-argus-journey-scripted-input';
/**
 * Opt in to a list item's `location`, where its first step came from; an
 * older strict reader receives the item without it.
 */
export const JOURNEY_LOCATION_HEADER = 'x-argus-journey-location';
/**
 * Opt in to the `nested_call` join on a step and link rule on a page of
 * steps; an older strict reader receives `inferred` for both, as the model's
 * joins read.
 */
export const JOURNEY_NESTED_CALL_HEADER = 'x-argus-journey-nested-call';
export const journeyReadHeadersSchema = z
  .object({
    [JOURNEY_DIAGNOSTICS_HEADER]: z.literal('true').optional(),
    [JOURNEY_MCP_HEADER]: z.literal('true').optional(),
    [JOURNEY_IDENTITY_HEADER]: z.literal('true').optional(),
    [JOURNEY_WIRE_HEADER]: z.literal('true').optional(),
    [JOURNEY_WIRE_READING_HEADER]: z.literal('true').optional(),
    [JOURNEY_CRAWLER_HEADER]: z.literal('true').optional(),
    [JOURNEY_CLI_HEADER]: z.literal('true').optional(),
    [JOURNEY_SCRIPTED_INPUT_HEADER]: z.literal('true').optional(),
    [JOURNEY_LOCATION_HEADER]: z.literal('true').optional(),
    [JOURNEY_NESTED_CALL_HEADER]: z.literal('true').optional(),
  })
  .loose();

const id = z.string().min(1);
const count = z.number().int().min(0);
const share = z.number().min(0).max(1);

export const journeyParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, journeyId: id.max(300) })
  .strict();
export type JourneyParams = z.infer<typeof journeyParamsSchema>;

/** The Journeys table, paged by number. */
export const journeyListQuerySchema = journeyFilterQuerySchema
  .safeExtend(pageNumberQueryShape)
  .meta({ id: 'JourneyListQuery' });
export type JourneyListQuery = z.infer<typeof journeyListQuerySchema>;

const actorSchema = z
  .object({
    kind: z.enum(JOURNEY_ACTOR_KINDS),
    /**
     * The agent's name as it gives it (`Claude`, `ChatGPT`), or an unknown
     * actor's program (`curl`), which says nothing of who drove it; null
     * when nothing names one.
     */
    name: z.string().nullable(),
    /** Null when the actor is unknown. */
    basis: z.enum(JOURNEY_ACTOR_BASES).nullable(),
    /**
     * Whether a verified person's account was used on it, whoever drove it:
     * a person signed in, an agent acting for one or signed in with theirs,
     * or a program that is not known to be either (`curl` with a person's
     * session).
     */
    signedIn: z.boolean(),
  })
  .strict();
export type JourneyActor = z.infer<typeof actorSchema>;

const httpSchema = z
  .object({
    method: z.string(),
    host: z.string(),
    path: z.string(),
    status: z.number().int().nullable(),
  })
  .strict();

const byteCount = z.number().int().min(0).nullable().optional();

/**
 * A step's request, with the body sizes its source measured. The sizes are
 * optional so this reader also takes an API from before them.
 */
const stepHttpSchema = httpSchema
  .extend({
    /** The body the request carried, in bytes; null where not measured. */
    requestBytes: byteCount,
    /** The body its answer carried, in bytes; null where not measured. */
    responseBytes: byteCount,
  })
  .strict();

export const journeySchema = z
  .object({
    id,
    /** True for a record containing only unsupported MCP GET/HEAD/DELETE 405 attempts. */
    diagnostic: z.boolean().optional(),
    actor: actorSchema,
    /** The harness its calls were made by, from how they were made; null where nothing showed one. */
    harness: z.string().nullable(),
    /**
     * Who runs the agent or the crawler, where a check said (a verified
     * signature, the operator's OAuth client, the edge platform's directory);
     * null where none did. Only on a list item, and only with
     * `x-argus-journey-identity`: an inspection gives it in its behaviour.
     */
    operator: z.string().nullable().optional(),
    /**
     * Where its first step came from, as that step's approximate IP location
     * (display context, never linkage evidence): what the row shows and whose
     * database said so; null where it recorded none. Only on a list item,
     * and only with `x-argus-journey-location`.
     */
    location: journeyIpLocationSchema
      .omit({ observedAt: true })
      .nullable()
      .optional(),
    steps: count,
    /** Steps joined by proofs, the anchor among them; diagnostic-only records report zero. */
    verified: count,
    inferred: count,
    ambiguous: count,
    /** Every surface its steps touched. */
    surfaces: z.array(z.enum(JOURNEY_SURFACES)),
    /** Its first step, which is not its anchor when a later step signed in. */
    entry: z
      .object({
        surface: z.enum(JOURNEY_SURFACES),
        kind: z.string(),
        http: httpSchema.nullable(),
      })
      .strict(),
    /** On its sources' own clocks. */
    startedAt: canonicalDateTimeSchema,
    endedAt: canonicalDateTimeSchema,
    /** When its last step arrived. */
    lastReceivedAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'Journey' });
export type Journey = z.infer<typeof journeySchema>;

/** Past this a list stops counting: a page never pays for a whole workspace. */
export const JOURNEY_COUNT_CAP = 10_000;

/**
 * One numbered page of a workspace's journeys, the one that last received a
 * step first. `total` is how many journeys match the filters, across every
 * page, counted up to one past `JOURNEY_COUNT_CAP`: a total above the cap
 * means more than it, and the table offers pages only up to the cap.
 */
export const journeyListResponseSchema = pageNumberResponseSchema(
  journeySchema,
  'JourneyListResponse',
);
export type JourneyListResponse = z.infer<typeof journeyListResponseSchema>;

export const journeyStepSchema = z
  .object({
    eventId: id,
    /** Diagnostic attempts do not establish session or task membership. */
    diagnostic: z.boolean().optional(),
    /** On its source's clock, with the source's estimated offset removed. */
    at: canonicalDateTimeSchema,
    /** Null for a step with no end, as a page view. */
    durationMs: z.number().min(0).nullable(),
    surface: z.enum(JOURNEY_SURFACES),
    /** What happened: `page.view`, `http.request`, `mcp.tools/call`, … */
    kind: z.string(),
    service: z.string(),
    http: stepHttpSchema.nullable(),
    /**
     * The MCP tool, resource or prompt a step called, by the name it was
     * registered under, never its arguments or what it answered; and
     * whether it failed. A recording of the MCP request says it failed when
     * the tool's result did (null where the answer was no result or was not
     * read); a server SDK says so when the handler threw or the tool's result
     * said it failed. Null for any other step; optional so this reader also
     * takes an API from before it.
     */
    mcp: z
      .object({
        method: z.enum(JOURNEY_MCP_METHODS),
        name: id,
        failed: z.boolean().nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * What a customer's CLI said it ran, from its `x-agentrail-cli` header:
     * the CLI's name and the command by the words its code declared (never
     * its arguments; null where the CLI named none).
     * Null for any other step; optional so this reader also takes an API
     * from before it.
     */
    cli: z
      .object({
        name: id,
        command: z.string().nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    /** The MCP client the actor named. */
    client: z.string().nullable(),
    userAgent: z.string().nullable(),
    location: journeyIpLocationSchema.nullable().optional(),
    evidence: z.enum(JOURNEY_STEP_EVIDENCE),
    /** The last link on its way to the anchor; null for the anchor. */
    joinedBy: z.enum(JOURNEY_STEP_JOINS).nullable(),
    /** Model estimate for membership in the anchor’s journey; 1 for a proof-only path. Not a measured real-traffic accuracy guarantee. */
    confidence: share,
    /**
     * Who drove a page view, from how the page was used, and which rule
     * said so; null for any other step, and for a page that recorded nothing.
     * `changedFrom` is who drove the same tab before it, when that was
     * someone else: the handoff, which is per tab, since one journey can
     * hold two tabs at once.
     */
    driver: z
      .object({
        kind: z.enum(JOURNEY_STEP_DRIVERS),
        rule: z.enum(JOURNEY_STEP_DRIVER_RULES),
        /** The driver model's probability that software drove it; null where no model scored it. */
        p: z.number().min(0).max(1).nullable(),
        changedFrom: z.enum(JOURNEY_STEP_DRIVERS).nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type JourneyStep = z.infer<typeof journeyStepSchema>;

/** Exact counts and the latest eight matching journeys, from one snapshot. */
export const journeySummaryResponseSchema = z
  .object({
    total: count,
    agents: count,
    allProven: count,
    withInferred: count,
    withAmbiguous: count,
    surfaces: z.array(
      z.object({ surface: z.enum(JOURNEY_SURFACES), journeys: count }).strict(),
    ),
    recent: z.array(
      journeySchema.pick({
        id: true,
        diagnostic: true,
        actor: true,
        entry: true,
        steps: true,
        verified: true,
        inferred: true,
        ambiguous: true,
        lastReceivedAt: true,
      }),
    ),
    /**
     * A workspace whose raw events reach ClickHouse alone (`clickhouse`
     * mode) links no unkeyed crawler visit into a journey; they are counted
     * here instead, exactly, received in the date range and on the surfaces
     * asked for. Absent for every other workspace, whose crawler visits are
     * journeys.
     */
    crawlerVisits: z
      .object({
        total: count,
        byCrawler: z.array(
          z.object({ crawler: z.string(), visits: count }).strict(),
        ),
      })
      .strict()
      .optional(),
  })
  .strict()
  .meta({ id: 'JourneySummaryResponse' });
export type JourneySummaryResponse = z.infer<
  typeof journeySummaryResponseSchema
>;
