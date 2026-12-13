import { z } from 'zod';
import { ipLocationSchema } from './location.js';

/**
 * One step of an agent's journey as the linker reads it: a normalized event
 * from any surface (docs/research/agent-journey-correlation.md, Part 4).
 *
 * A step is an interval, not a point. For OpenTelemetry sources it is one
 * service's entry span (server or consumer), with the spans inside it folded
 * in: `subtreeSpanIds` lists them so a child step in another service can name
 * its parent. Field names follow OpenTelemetry's concepts (resource, span
 * kind, span links, `session.id`) so normalizing an OTLP span is close to a
 * copy.
 *
 * Every native identifier keeps its own name; none is collapsed into a
 * generic session id, because which identifier joined two events is the
 * proof the output reports.
 */

export const SURFACES = [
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
export type Surface = (typeof SURFACES)[number];

/**
 * Whose clock wrote `start` and `end`. Edge and backend clocks are servers;
 * browser clocks are not trusted; third-party clocks (WorkOS, a payment
 * processor) are trusted within a bound.
 */
export const CLOCK_SOURCES = [
  'edge',
  'backend',
  'browser',
  'third_party',
] as const;
export type ClockSource = (typeof CLOCK_SOURCES)[number];

export const SPAN_KINDS = [
  'server',
  'client',
  'internal',
  'producer',
  'consumer',
] as const;

/** What a verified principal is. Self-reported identity is never a principal. */
export const PRINCIPAL_KINDS = [
  'user',
  'agent_registration',
  'agent_instance',
  'oauth_client',
  'api_key',
] as const;

export const REGISTRATION_PHASES = [
  'created',
  'claim_completed',
  'expired',
  'revoked',
] as const;

/**
 * Who wrote the event. Our edge adapter, script and SDK are `argus`; a
 * customer's own OpenTelemetry setup, or anything else, is `other`. A trace
 * context is a proof only where we minted it.
 */
export const EMITTERS = ['argus', 'other'] as const;

/**
 * What became of a request's Web Bot Auth signature at the component that
 * saw it: checked against the keys the named agent publishes and right
 * (`verified`), checked and wrong, stale or of a key not published
 * (`invalid`), not checkable because the directory could not be read
 * (`directory_unreachable`) or because it uses what the checker does not
 * read (`unsupported`), or not checked at all by that component
 * (`unchecked`). Only `verified` says who sent the request.
 */
/**
 * The longest each of the caller's texts may be on an event, in UTF-16 code
 * units as the schema counts them. A component cuts to these before it
 * sends, so no caller's header or body can make the collector refuse the
 * call that carries it.
 */
export const ACTOR_LIMITS = {
  /** A client's own name or version, and a verified bot's name. */
  clientText: 128,
  protocol: 64,
  accept: 256,
  fetchMetadata: 32,
  ja4: 64,
  /** A signed agent's URL, and its key id. */
  agent: 256,
  keyId: 256,
  botCategory: 64,
  /** The request's header names, comma-joined. */
  headerNames: 512,
  /** How many of them. */
  headerCount: 40,
  acceptEncoding: 128,
  /** The tool an MCP `tools/call` named. */
  tool: 128,
} as const;

/**
 * The longest each value of a protocol envelope may be on an event, and how
 * many capability names it takes. A value past its limit is not taken, and
 * the event names it in `redactions`, so no client's envelope can make the
 * collector refuse the call that carries it.
 */
export const CONTENT_LIMITS = {
  /** A JSON-RPC id as sent, a number written in decimal. */
  jsonrpcId: 128,
  progressToken: 128,
  /** One top-level capability name a client declared, in code units. */
  capabilityName: 64,
  /** How many of them. */
  capabilities: 16,
} as const;

/** A capability's name as MCP names them: a word, or a reverse-domain key. */
export const CAPABILITY_NAME = new RegExp(
  `^[A-Za-z][A-Za-z0-9_.-]{0,${String(CONTENT_LIMITS.capabilityName - 1)}}$`,
  'u',
);

/**
 * Header names, comma-joined, in HTTP's own token alphabet. That refuses a
 * value with a space, a slash or a colon in it, and only those: one bare
 * token passes, so "names only" rests on what the sender reads
 * (`headerNamesOf`, which takes the name positions and nothing else).
 */
const HEADER_NAMES =
  /^[!#$%&'*+.^_`|~0-9A-Za-z-]+(?:,[!#$%&'*+.^_`|~0-9A-Za-z-]+)*$/u;

/**
 * A tool's name as MCP names them, with the `/` some servers use. Anything
 * else a client wrote is not taken into an event: one value the collector
 * refuses would refuse every event sent in the same call.
 */
export const TOOL_NAME = /^[A-Za-z0-9_./-]{1,128}$/u;

/** A bounded model identifier, including provider-qualified names. */
export const modelNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u);

/**
 * How a WebMCP tool run ended: it returned a result, it threw, or it
 * returned a result that said the tool failed (`isError`).
 */
export const WEBMCP_OUTCOMES = ['answered', 'threw', 'is_error'] as const;
export type WebMcpOutcome = (typeof WEBMCP_OUTCOMES)[number];

/**
 * How a CLI's run was started, as its `x-agentrail-cli` header says: by an
 * agent, in CI, by a person at a terminal, or by a script.
 */
const CLI_MODES = ['agent', 'ci', 'interactive', 'non-interactive'] as const;

/**
 * Where a CLI's session came from: the agent's own session, the CI run, one
 * the CLI kept on its machine, or the run alone.
 */
const CLI_SESSION_SOURCES = ['agent', 'ci', 'local', 'run'] as const;

/** The most of each CLI fact an event keeps, as `agentrail-cli-sdk` writes them. */
const CLI_LIMITS = { text: 64, command: 128, evidence: 8 } as const;

/** Printable ASCII, as an HTTP header holds, of at most `max` characters. */
function printable(max: number) {
  return z.string().regex(new RegExp(`^[\\x20-\\x7e]{1,${max}}$`, 'u'));
}

/**
 * What a CLI said of itself on a request to its own API, in its
 * `x-agentrail-cli` header, as a server SDK or the edge read it. Claims, all
 * of it: the CLI's name and version, the command by the words its code
 * declared (never its arguments), its run and the request's place in it,
 * the agent the CLI detected, and the names of the variables that said so.
 * The session the CLI named is the event's `session` (`CLI_SESSION_PREFIX`).
 */
export const cliSchema = z
  .object({
    name: printable(CLI_LIMITS.text),
    version: printable(CLI_LIMITS.text).nullable(),
    command: printable(CLI_LIMITS.command).nullable(),
    run: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u),
    sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    mode: z.enum(CLI_MODES),
    sessionFrom: z.enum(CLI_SESSION_SOURCES),
    agent: z
      .string()
      .regex(/^[a-z0-9._-]{1,64}$/u)
      .nullable(),
    agentVersion: printable(CLI_LIMITS.text).nullable(),
    evidence: z
      .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u))
      .max(CLI_LIMITS.evidence),
    sdkVersion: printable(CLI_LIMITS.text),
  })
  .strict();
export type CliFacts = z.infer<typeof cliSchema>;

/**
 * The JSON-RPC error codes an event keeps. JSON-RPC names integers, and
 * every code an MCP SDK answers with is a 32-bit one, as the analytics column
 * that stores it is: a code outside it is refused, never a database error.
 */
export const JSON_RPC_CODE = {
  min: -2_147_483_648,
  max: 2_147_483_647,
} as const;

export const SIGNATURE_OUTCOMES = [
  'verified',
  'invalid',
  'directory_unreachable',
  'unsupported',
  'unchecked',
] as const;
export type SignatureOutcome = (typeof SIGNATURE_OUTCOMES)[number];

/**
 * How a step's session identifier was established: a visit cookie (`cookie`),
 * an unconfirmed first-visit token (`ephemeral`), an MCP session id (`mcp`),
 * a CLI session id (`cli`), or a connected app's consent (`consent`).
 */
export const SESSION_SOURCES = [
  'cookie',
  'ephemeral',
  'mcp',
  'cli',
  'consent',
] as const;
export type SessionSource = (typeof SESSION_SOURCES)[number];

const id = z.string().min(1);

const spanContextSchema = z.object({ traceId: id, spanId: id }).strict();

const byteCount = z.number().int().nonnegative().nullable().default(null);

export const linkageEventSchema = z
  .object({
    /** Bumped when a field's meaning changes; stored events are read back. */
    schemaVersion: z.literal(1),
    /** Minted at the source, so a duplicate delivery is the same event. */
    id,
    tenant: id,
    surface: z.enum(SURFACES),
    /** What happened, e.g. `http.request`, `agent.registration`, `tool.call`. */
    kind: id,
    /** Source clock, milliseconds since the epoch. */
    start: z.number(),
    /** Null for a point event. */
    end: z.number().nullable(),
    /** Our clock: when the collector received it. */
    observedAt: z.number(),
    /**
     * The id of the workspace hash key its address, principal and
     * registration were hashed with: the one the call that sent it named, or
     * for a browser step, whose address the collector hashes, the workspace's
     * own; null when it carries none. Two values hashed with different keys say
     * nothing about each other: never the same, and never different.
     */
    hashKeyId: id.nullable(),
    clock: z.enum(CLOCK_SOURCES),
    emittedBy: z.enum(EMITTERS),
    /** OpenTelemetry resource: `service.name` and `service.instance.id`. */
    resource: z
      .object({
        serviceName: id,
        serviceInstanceId: id.nullable(),
      })
      .strict(),
    span: z
      .object({
        traceId: id,
        spanId: id,
        parentSpanId: id.nullable(),
        kind: z.enum(SPAN_KINDS),
        /**
         * The step entered from outside: a public endpoint. A parent it
         * names came from whoever called it.
         */
        publicEntry: z.boolean(),
        subtreeSpanIds: z.array(id),
        links: z.array(spanContextSchema),
      })
      .strict()
      .nullable(),
    /**
     * `session.id`, `session.previous_id`, and optional provenance
     * (`session.source`): a visit, as our edge or browser script set it; one
     * connected app's consent on one day, as the API sets it; one MCP session
     * hashed on one day (`MCP_SESSION_PREFIX`), as a server SDK or the API
     * records it; or one CLI session, on one day (`CLI_SESSION_PREFIX`),
     * hashed by a server SDK or the edge from the CLI's header.
     */
    session: z
      .object({
        id,
        previousId: id.nullable(),
        source: z.enum(SESSION_SOURCES).nullable().optional(),
      })
      .strict()
      .nullable(),
    http: z
      .object({
        method: id,
        host: id,
        /** Path with the allowlisted query. */
        path: z.string(),
        status: z.number().int().nullable(),
        location: z.string().nullable(),
        contentType: z.string().nullable(),
        /**
         * The addresses an agent-facing response named (host, path and
         * query), as our edge read them; hashed in production, so only
         * equality is ever used, and only a request our edge sees can match
         * one. Empty when it named none or the edge did not read it.
         */
        linksOut: z.array(z.string()),
        /**
         * The body the request carried and the one its answer did, in bytes;
         * for a server SDK's MCP step, the JSON-RPC message and its answer as
         * the SDK measured them. Null where not known.
         */
        requestBytes: byteCount,
        responseBytes: byteCount,
        /** The tool an MCP `tools/call` named, never its arguments. */
        tool: z
          .string()
          .max(ACTOR_LIMITS.tool)
          .regex(TOOL_NAME)
          .nullable()
          .default(null),
      })
      .strict()
      .nullable(),
    /**
     * Self-reported or network facts: features, never proofs, and what a
     * classifier of who the caller is reads. Each field a component did not
     * capture is null, as is each a component older than the field sends
     * nothing for.
     */
    actor: z
      .object({
        /** Keyed hash of the client address. */
        egress: id.nullable(),
        location: ipLocationSchema.nullable().optional(),
        userAgent: z.string().nullable(),
        /** MCP `clientInfo` name, or another client self-description. */
        client: z.string().nullable(),
        /** Its OTLP model declaration. Null marks conflicting models on folded spans. */
        model: modelNameSchema.nullable().optional(),
        /** The client software's own version: an MCP `clientInfo.version`. */
        clientVersion: z
          .string()
          .max(ACTOR_LIMITS.clientText)
          .nullable()
          .default(null),
        /** The protocol version the client spoke, as MCP names one per request. */
        protocol: z
          .string()
          .max(ACTOR_LIMITS.protocol)
          .nullable()
          .default(null),
        /** The `Accept` the request sent: agents ask for Markdown, browsers for HTML. */
        accept: z.string().max(ACTOR_LIMITS.accept).nullable().default(null),
        /** `Sec-Fetch-Site`, `-Mode` and `-Dest`, which a browser sends and a programmatic fetcher does not. */
        fetchMetadata: z
          .object({
            site: z.string().max(ACTOR_LIMITS.fetchMetadata),
            mode: z.string().max(ACTOR_LIMITS.fetchMetadata),
            dest: z.string().max(ACTOR_LIMITS.fetchMetadata),
          })
          .strict()
          .nullable()
          .default(null),
        /**
         * What the network said of the client, where the edge's platform
         * tells it: its autonomous system, its country and its TLS client
         * fingerprint (JA4). A fingerprint is shared by every copy of one
         * client: a feature, never a key.
         */
        network: z
          .object({
            asn: z.number().int().nonnegative().nullable(),
            country: z.string().length(2).nullable(),
            ja4: z.string().max(ACTOR_LIMITS.ja4).nullable(),
          })
          .strict()
          .nullable()
          .default(null),
        /**
         * A Web Bot Auth signature on the request: the HTTPS URL the agent
         * named itself by (where it publishes its keys), the key id it
         * signed with, and what became of the check.
         */
        signature: z
          .object({
            agent: z.string().min(1).max(ACTOR_LIMITS.agent),
            keyId: z.string().max(ACTOR_LIMITS.keyId).nullable(),
            outcome: z.enum(SIGNATURE_OUTCOMES),
          })
          .strict()
          .nullable()
          .default(null),
        /** A bot the edge's platform verified against its own directory: its category, and its name where given. */
        verifiedBot: z
          .object({
            category: z.string().min(1).max(ACTOR_LIMITS.botCategory),
            name: z.string().max(ACTOR_LIMITS.clientText).nullable(),
          })
          .strict()
          .nullable()
          .default(null),
        /**
         * How the client's HTTP library wrote the request, which it does not
         * choose call by call: the header names as they arrived, in their
         * order and their case (lower-cased and sorted from a Fetch
         * `Headers`), with what a proxy added left out (never a value), and
         * its `Accept-Encoding`. A proxy may change the case, so a reader
         * compares names without it.
         */
        transport: z
          .object({
            headerNames: z
              .string()
              .max(ACTOR_LIMITS.headerNames)
              .regex(HEADER_NAMES),
            acceptEncoding: z
              .string()
              .max(ACTOR_LIMITS.acceptEncoding)
              .nullable(),
          })
          .strict()
          .nullable()
          .default(null),
      })
      .strict(),
    /** A verified identity: a validated token's subject, or an `identify` call. */
    principal: z
      .object({
        kind: z.enum(PRINCIPAL_KINDS),
        id,
        /** `act.sub`: the user an agent acts for. */
        actingUserId: id.nullable(),
        /**
         * The OAuth client a validated token was issued to (its `client_id`),
         * on an `oauth_client` principal whose source read one: a client
         * metadata URL such as `https://chatgpt.com/oauth/…/client.json`, or
         * an issuer's own id. An app's id, never a person's, so kept as it
         * came. What the client calls itself is `actor.client`. Absent on every
         * event stored before it and from every source that reads none.
         */
        client: z.string().min(1).nullable().optional(),
      })
      .strict()
      .nullable(),
    registration: z
      .object({
        id,
        phase: z.enum(REGISTRATION_PHASES),
        claimedBy: id.nullable(),
      })
      .strict()
      .nullable(),
    markers: z
      .object({
        /** Markers our edge planted in this step's response. */
        served: z.array(
          z
            .object({
              value: id,
              /** Lives in a configuration (an MCP URL), not a single link. */
              durable: z.boolean(),
            })
            .strict(),
        ),
        /** Marker strings found in this step's request, as received. */
        seen: z.array(z.string()),
      })
      .strict(),
    /**
     * The protocol envelope of an MCP request and its answer, where the
     * source reads one: never a tool's arguments or its result, only what
     * the protocol itself carries. A server SDK's MCP step span, sent as
     * OTLP, carries `isError`, `errorCode` and, where the SDK sends request
     * facts, `jsonrpcId`, and nothing else of it. Null
     * from a source that reads none (the browser script, the edge, any other
     * OTLP span) and on every event stored before it.
     */
    content: z
      .object({
        /** The JSON-RPC id the request named; null for a notification, which has none. */
        jsonrpcId: z.string().min(1).max(CONTENT_LIMITS.jsonrpcId).nullable(),
        /**
         * Whether a `tools/call` answered with a result that said it failed;
         * null for any other request, and for an answer that was no result
         * (a JSON-RPC error) or that the source could not read.
         */
        isError: z.boolean().nullable(),
        /** The progress token the request asked its notifications to carry. */
        progressToken: z
          .string()
          .min(1)
          .max(CONTENT_LIMITS.progressToken)
          .nullable(),
        /**
         * The top-level capability names the client declared: in the
         * request's `_meta` (MCP 2026-07-28), or in an `initialize`'s params
         * before; empty when it declared none, null when the request carried
         * no declaration.
         */
        capabilities: z
          .array(z.string().regex(CAPABILITY_NAME))
          .max(CONTENT_LIMITS.capabilities)
          .nullable(),
        /**
         * The code of the JSON-RPC error the request was answered with; null
         * for an answer that was a result, a notification, and wherever the
         * source did not read the answer.
         */
        errorCode: z
          .number()
          .int()
          .min(JSON_RPC_CODE.min)
          .max(JSON_RPC_CODE.max)
          .nullable()
          .optional(),
      })
      .strict()
      .nullable()
      .default(null),
    /**
     * A WebMCP tool the page gave, as an agent ran it: the tool's name (null
     * where the page named it outside `TOOL_NAME`), how the run ended, and
     * the size of its arguments and its result as JSON. Never their content.
     * Null on every other step. Analytics reads it; linking never does.
     */
    webmcp: z
      .object({
        tool: z.string().max(ACTOR_LIMITS.tool).regex(TOOL_NAME).nullable(),
        outcome: z.enum(WEBMCP_OUTCOMES),
        argumentBytes: byteCount,
        resultBytes: byteCount,
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * What a CLI said of itself on this request (`cliSchema`); null on every
     * other step, and optional, as events stored before it have none.
     */
    cli: cliSchema.nullable().optional(),
    /** What was hashed or dropped at the source, and why. */
    redactions: z.array(z.object({ field: id, reason: id }).strict()),
  })
  .strict();

export type LinkageEvent = z.infer<typeof linkageEventSchema>;

/**
 * Event facts before the collector stamps `tenant` from the workspace and
 * `observedAt` from its clock (research doc 12.11). It stamps `hashKeyId`
 * from the key the call names, or from the workspace's own key when hashing
 * the address on a browser step.
 */
export const unstampedLinkageEventSchema = linkageEventSchema.omit({
  tenant: true,
  observedAt: true,
  hashKeyId: true,
});

export type UnstampedLinkageEvent = z.infer<typeof unstampedLinkageEventSchema>;

// Recognize the field so HTTP intake rejects it instead of stripping it.
// Phase 1 keeps SDK capture readable by workers with the old strict actor schema.
export const ingestEventSchema = unstampedLinkageEventSchema.extend({
  actor: unstampedLinkageEventSchema.shape.actor.extend({
    model: z.never().optional(),
  }),
});

export type IngestEvent = z.infer<typeof ingestEventSchema>;

/**
 * The event as a component may send it: every field the collector fills
 * when it is absent (a caller fact a component does not capture) is
 * optional here. What the SDKs' types are held equal to.
 */
export type IngestEventInput = z.input<typeof ingestEventSchema>;

/**
 * A step that names a browser session's person: a call the server verified,
 * made by a page and joined to it by its trace. It stands for the browser
 * that made it, so inference treats it as one (`clientAddress`, `couldBeOne`).
 */
export const SESSION_IDENTIFIED = 'session.identified';

/**
 * A read of a discovery document before any token: the agent sign-up
 * instructions, the API's description, the OAuth metadata. It names no one;
 * all it says is that the agent that signs in next may have started here.
 */
export const HTTP_DISCOVERY = 'http.discovery';

/**
 * Whether a step can only say where what follows it began: a discovery read
 * by a caller with no token, or an MCP request refused that sent none. It
 * names no one, so inference attaches it to what comes after it and never to
 * what came before: on a shared address it would otherwise join whichever
 * journey ended last. The stream layer reads only addresses and times, and is
 * for addresses that are not shared, so it does not apply this. A caller that
 * sent a credential may be mid-journey (a token
 * that lapsed), and what it sent is read from its header names; where those
 * are not known or were cut at the event's limits, the step is left as any
 * other.
 */
export function attachesForwardOnly(
  event: Pick<LinkageEvent, 'kind' | 'surface' | 'http' | 'actor'>,
): boolean {
  if (event.kind === HTTP_DISCOVERY) return true;
  if (event.surface !== 'mcp' || event.http?.status !== 401) return false;
  const names = event.actor.transport?.headerNames;
  if (names === undefined) return false;
  const sent = names.toLowerCase().split(',');
  const whole =
    sent.length < ACTOR_LIMITS.headerCount &&
    names.length + ',authorization'.length <= ACTOR_LIMITS.headerNames;
  return whole && !sent.includes('authorization');
}

/**
 * Whether a step is a person acting as themself: a call that names their
 * browser's session, or a call under their own account that a browser made.
 * An agent acting for them has an agent's principal, and an agent using a
 * person's API token sends no `Sec-Fetch-*`: in the recorded lab traffic
 * every call with a `user` principal came from `curl` or `python-urllib`.
 * The auth surface's steps are the identity events inference may pair
 * anything with.
 */
export function namesPerson(
  event: Pick<LinkageEvent, 'kind' | 'surface' | 'principal' | 'actor'>,
): boolean {
  return (
    event.kind === SESSION_IDENTIFIED ||
    (event.principal?.kind === 'user' &&
      event.surface !== 'auth' &&
      event.actor.fetchMetadata !== null)
  );
}

/** Whether a step says whose a session is: a sign-in, or a person acting as themself. */
export function namesSession(
  event: Pick<LinkageEvent, 'kind' | 'surface' | 'principal' | 'actor'>,
): boolean {
  return event.kind === 'session.created' || namesPerson(event);
}

/**
 * The client's address as the linker may read it. A browser step's is held,
 * not read: the collector stamps it, but the bundled model has never seen a
 * pair with one, and nothing yet measures what such pairs do. It joins the
 * reading here, in one place, when a retrain has. A step of a person acting
 * as themself is held with them: it is that browser's address.
 */
export function clientAddress(
  event: Pick<LinkageEvent, 'surface' | 'kind' | 'actor' | 'principal'>,
): string | null {
  return event.surface === 'browser' || namesPerson(event)
    ? null
    : event.actor.egress;
}

/**
 * The address a step shows someone on, for the crowded-address check alone. A
 * person's own call on the edge is held from everything else (`clientAddress`),
 * but two people signed in on one address show it is shared however they got
 * there. A browser step's and a named session's stay held: nothing measures
 * them, and a named session is that browser's.
 */
export function crowdAddress(
  event: Pick<LinkageEvent, 'surface' | 'kind' | 'actor'>,
): string | null {
  return event.surface === 'browser' || event.kind === SESSION_IDENTIFIED
    ? null
    : event.actor.egress;
}

/**
 * What starts a session id the API mints from a connected app's consent, and
 * nothing else's (`consent:<consent>:<day>`): a session with no idle timeout
 * of its own.
 */
export const CONSENT_SESSION_PREFIX = 'consent:';

/**
 * What starts a session id made from an MCP session: the keyed hash of the
 * `Mcp-Session-Id` a server issued, as a server SDK sends it, and the UTC day
 * the step started (`mcp:<hash>:<day>`).
 */
export const MCP_SESSION_PREFIX = 'mcp:';

/**
 * What starts a session id made from a CLI's session: the keyed hash of the
 * session its `x-agentrail-cli` header named, as a server SDK or the edge
 * sends it, and the UTC day the step started (`cli:<hash>:<day>`).
 */
export const CLI_SESSION_PREFIX = 'cli:';

/**
 * Whether an event carries a value hashed with the workspace's key: a client
 * address, a principal, a registration (whose ids are principals'), or an
 * MCP or CLI session a server SDK or the edge hashed.
 */
export function carriesKeyedHash(
  event: Pick<UnstampedLinkageEvent, 'actor' | 'principal' | 'registration'> &
    Partial<Pick<UnstampedLinkageEvent, 'session'>>,
): boolean {
  return (
    event.actor.egress !== null ||
    event.principal !== null ||
    event.registration !== null ||
    // An MCP or a CLI session's id is hashed with the key the call names.
    event.session?.id.startsWith(MCP_SESSION_PREFIX) === true ||
    event.session?.id.startsWith(CLI_SESSION_PREFIX) === true
  );
}

export const MCP_DIAGNOSTIC_METHODS: readonly string[] = [
  'GET',
  'HEAD',
  'DELETE',
];

/** Refused MCP transport attempts are inspectable diagnostics, never link evidence. */
export function isMcpTransportDiagnostic(event: {
  readonly surface: Surface;
  readonly http: {
    readonly method: string;
    readonly status: number | null;
  } | null;
}): boolean {
  return (
    event.surface === 'mcp' &&
    event.http?.status === 405 &&
    MCP_DIAGNOSTIC_METHODS.includes(event.http.method)
  );
}
