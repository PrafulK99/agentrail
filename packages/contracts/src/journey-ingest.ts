import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  displayNameSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
  searchTextSchema,
} from './auth-tenancy/common.js';

/**
 * A workspace's journey sources: each component it installs to send events, with the
 * secret that component sends them with. Admins only. A secret, and the
 * workspace's hash key, are in the creation answer and nowhere else.
 *
 * What a source sends is the linker's own event format, which contracts does
 * not depend on, so those schemas live with the API's ingest route.
 */

/**
 * Which component a source is; the kind decides how it sends. A `browser`
 * source's key is public, since it goes into the page: it writes that
 * source's browser events and nothing else.
 */
export const JOURNEY_SOURCE_KINDS = [
  'edge',
  'node',
  'cloudflare_logs',
  'vercel_logs',
  'browser',
  'clickhouse',
  'hosted_mcp',
] as const;
export type JourneySourceKind = (typeof JOURNEY_SOURCE_KINDS)[number];

/** The linker's surfaces; the lab's (`JOURNEY_LAB_SURFACES`) are these. */
export const JOURNEY_SURFACES = [
  'edge',
  'firewall',
  'browser',
  'http',
  'mcp',
  'a2a',
  'genai',
  'auth',
  'payment',
  'custom',
] as const;
export type JourneySurface = (typeof JOURNEY_SURFACES)[number];

export const journeySourceParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    sourceId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'JourneySourceParams' });

export const journeySourceCreateRequestSchema = z
  .object({
    kind: z.enum(JOURNEY_SOURCE_KINDS).exclude(['clickhouse', 'hosted_mcp']),
    /** What the Admin calls it, e.g. "www edge" or "API servers". */
    label: displayNameSchema,
  })
  .strict()
  .meta({ id: 'JourneySourceCreateRequest' });

/**
 * Opt in to a source's `payloadCapture`; older strict readers receive their
 * original shape, and a reader of an older API gets none.
 */
export const JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER =
  'x-argus-journey-payload-capture';
export const journeySourceReadHeadersSchema = z
  .object({
    [JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER]: z.literal('true').optional(),
  })
  .loose();

/** A source as listed: never its secret, only the secret's last characters. */
export const journeySourceSchema = z
  .object({
    id: canonicalUuidSchema,
    kind: z.enum(JOURNEY_SOURCE_KINDS),
    label: z.string().min(1),
    hint: z.string().min(1),
    /** What the component last said it captures; empty until it first sends. */
    surfaces: z.array(z.enum(JOURNEY_SURFACES)),
    createdAt: canonicalDateTimeSchema,
    /** When it last sent events; null until it first does. */
    lastSeenAt: canonicalDateTimeSchema.nullable(),
    /**
     * A browser source's public key, which its script tag carries on every
     * page, so it is shown whenever the source is; null for every other
     * kind, whose secret is shown only when it is created.
     */
    publicKey: z.string().min(32).nullable(),
    /**
     * Whether the collector keeps the request and result content this
     * source's SDK sends, for an Admin who turned it on. Off for every
     * source until then. Only for a reader that sends
     * `JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER`.
     */
    payloadCapture: z.boolean().optional(),
  })
  .strict()
  .meta({ id: 'JourneySource' });

export const journeySourceListQuerySchema = paginationQuerySchema
  .extend({
    q: searchTextSchema.optional(),
    state: z.enum(['awaiting_first_event', 'receiving']).optional(),
    kind: z.enum(JOURNEY_SOURCE_KINDS).optional(),
  })
  .meta({ id: 'JourneySourceListQuery' });

export type JourneySourceListQuery = z.infer<
  typeof journeySourceListQuerySchema
>;

export const journeySourceListResponseSchema = paginatedResponseSchema(
  journeySourceSchema,
  'JourneySourceListResponse',
);

/**
 * A new source, the one time its secret is shown, with the key every
 * component of the workspace hashes client addresses and principals with.
 * For a browser source the secret is its public key, and there is no hash
 * key: a page hashes nothing, and the key must never go into one.
 */
export const journeySourceCreatedSchema = journeySourceSchema
  .extend({
    secret: z.string().min(32),
    hashKey: z.string().min(32).nullable(),
  })
  .strict()
  .meta({ id: 'JourneySourceCreated' });

export const journeySourceRevocationResponseSchema = z
  .object({ revokedSourceId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'JourneySourceRevocationResponse' });

/**
 * The workspace's new hash key, which replaced the old one: every edge and
 * server component must be given it, and an edge source created from now
 * on is shown it. The old key is gone.
 */
export const journeyHashKeyReplacedSchema = z
  .object({ hashKey: z.string().min(32) })
  .strict()
  .meta({ id: 'JourneyHashKeyReplaced' });

export type JourneySourceParams = z.infer<typeof journeySourceParamsSchema>;
export type JourneySourceCreateRequest = z.infer<
  typeof journeySourceCreateRequestSchema
>;
export type JourneySource = z.infer<typeof journeySourceSchema>;

/**
 * What a site is missing when the browser script is the only source that has
 * sent events. The script runs only where a page loads it, so such a site
 * records no agent that never runs JavaScript and no visitor whose browser
 * never loads the script. The Sources page and the Get started checklist
 * both ask it, so they cannot disagree.
 *
 * `add` when nothing else is listed. `finish` when another source is listed
 * and still waiting for its first event: it is installed, not added again.
 * `null` when another source has sent events, or none has.
 */
export function recordingGap(
  sources: readonly Pick<JourneySource, 'kind' | 'lastSeenAt'>[],
): 'add' | 'finish' | null {
  const recording = sources.filter((source) => source.lastSeenAt !== null);
  if (
    recording.length === 0 ||
    recording.some((source) => source.kind !== 'browser')
  )
    return null;
  return sources.some((source) => source.kind !== 'browser') ? 'finish' : 'add';
}
export type JourneySourceListResponse = z.infer<
  typeof journeySourceListResponseSchema
>;
export type JourneySourceCreated = z.infer<typeof journeySourceCreatedSchema>;
export type JourneyHashKeyReplaced = z.infer<
  typeof journeyHashKeyReplacedSchema
>;

/** Additive `trust` payload carried on `POST /ingest/browser` (aligned with `agentrail-browser`). */
export const browserTrustCadenceSchema = z
  .object({
    modality: z.enum(['mouse', 'touch', 'pen', 'keyboard', 'unknown']),
    clicks: z.number().int().nonnegative(),
    teleportClicks: z.number().int().nonnegative(),
    pointerMoves: z.number().int().nonnegative(),
    dispatchedMoveShare: z.number().min(0).max(1),
    keyPresses: z.number().int().nonnegative(),
    interkeyMedianMs: z.number().nonnegative().nullable(),
    holdMedianMs: z.number().nonnegative().nullable(),
    scriptedFields: z.number().int().nonnegative(),
    formFillMs: z.number().nonnegative().nullable(),
    zeroExploration: z.boolean(),
    llmPauseBurstRatio: z.number().min(0).max(1),
    browserAgentHandoff: z.boolean().optional(),
    webmcpToolExecuted: z.boolean().optional(),
  })
  .strict();
export type BrowserTrustCadence = z.infer<typeof browserTrustCadenceSchema>;

export const browserTrustPayloadSchema = z
  .object({
    baseToken: z.string().min(1).max(4096).optional(),
    cadence: browserTrustCadenceSchema.optional(),
    selfTestToken: z.string().min(1).max(128).optional(),
  })
  .strict();
export type BrowserTrustPayload = z.infer<typeof browserTrustPayloadSchema>;
