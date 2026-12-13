/**
 * One request Agentrail's API answered that an agent may have made, as the
 * journey recorder reads it after the answer. Raw: the adapter hashes the
 * address and the principal before anything leaves the process.
 */
export interface RecordedRequest {
  /** When the request arrived and its answer ended, ms since the epoch. */
  readonly start: number;
  readonly end: number;
  /** `mcp` on the MCP server's paths, `http` everywhere else. */
  readonly surface: 'http' | 'mcp';
  /** `tool.call`, `mcp.<method>`, `mcp.request`, `http.request`, `http.discovery` or `session.identified`. */
  readonly kind: string;
  readonly method: string;
  /** The `Host` the client sent, never a forwarded one. */
  readonly host: string;
  /** The path without its query. */
  readonly path: string;
  /** The request had a query, which is never recorded. */
  readonly queryDropped: boolean;
  readonly status: number;
  /** A redirect's target, without its query or fragment. */
  readonly location: string | null;
  readonly locationQueryDropped: boolean;
  readonly contentType: string | null;
  /** The body the request carried, in bytes; null where not known. */
  readonly requestBytes: number | null;
  /** The body its answer carried, in bytes; null where not known. */
  readonly responseBytes: number | null;
  /** The tool an MCP `tools/call` named, never its arguments. */
  readonly tool: string | null;
  /** The caller's `traceparent`, as it sent it. */
  readonly traceparent: string | null;
  /** The client's address, as the load balancer saw it. */
  readonly address: string;
  readonly userAgent: string | null;
  /** The MCP client's own name, as its `clientInfo` gave it; a connected app's OAuth client id is the principal's. */
  readonly client: string | null;
  /** The MCP client's own version, where its request named one. */
  readonly clientVersion: string | null;
  /** The MCP protocol version the request spoke, where it named one. */
  readonly protocol: string | null;
  /** The `Accept` the request sent. */
  readonly accept: string | null;
  /** `Sec-Fetch-Site`, `-Mode` and `-Dest`, where a browser sent them. */
  readonly fetchMetadata: {
    readonly site: string;
    readonly mode: string;
    readonly dest: string;
  } | null;
  /**
   * A Web Bot Auth claim on the request: the agent URL `Signature-Agent`
   * named and the key id `Signature-Input` named. The API does not check
   * it, so it is recorded as unchecked: a claim, never an identity.
   */
  readonly signature: {
    readonly agent: string;
    readonly keyId: string | null;
  } | null;
  /**
   * How the client's HTTP library wrote the request: its header names as
   * they reached this process, what a proxy added left out and never a
   * value, and its `Accept-Encoding`.
   */
  readonly transport: {
    readonly headerNames: string;
    readonly acceptEncoding: string | null;
  } | null;
  /** Who a verified token said is calling, before hashing. */
  readonly principal: RecordedPrincipal | null;
  /**
   * The `Mcp-Session-Id` the request sent back or the response issued, where
   * it is one a server could have issued; hashed before it leaves the process,
   * and never logged.
   */
  readonly mcpSessionId: string | null;
  /**
   * Whether the MCP server issued or verified `mcpSessionId` (for example in
   * its response header). Without a verified principal, an unverified
   * client-supplied header is never treated as a session proof.
   */
  readonly mcpSessionVerified?: boolean;
  /**
   * What an MCP request's protocol envelope said, within the event's limits,
   * and the fields whose value was not taken (past a limit, or one no store
   * keeps); null on a request that is not MCP.
   */
  readonly content: {
    readonly jsonrpcId: string | null;
    /** Whether a `tools/call`'s answer said its tool failed; null otherwise. */
    readonly isError: boolean | null;
    /** The code of the JSON-RPC error the request was answered with, if one. */
    readonly errorCode: number | null;
    readonly progressToken: string | null;
    /** Null when the request carried no declaration. */
    readonly capabilities: readonly string[] | null;
    readonly notTaken: readonly (
      'jsonrpcId' | 'progressToken' | 'capabilities'
    )[];
  } | null;
}

export interface RecordedPrincipal {
  readonly kind: 'oauth_client' | 'agent_registration' | 'user';
  readonly id: string;
  /** The person the agent acts for; none on a person's own step. */
  readonly actingUserId: string | null;
  /** A connected app's OAuth client id, as its token named it; null for any other principal. */
  readonly client: string | null;
}

/**
 * A WorkOS event that is a journey step, as the auth webhook took it. Raw,
 * as a request is: the adapter hashes every id and the address before
 * anything leaves the process, and hashes each as it does a request's, so a
 * registration, the person who claimed it and the calls made under it are
 * the same values on both sides.
 */
export type RecordedAuthEvent =
  | {
      readonly kind: 'agent.registration';
      /** WorkOS's id for the event: a delivery repeated is the same step. */
      readonly id: string;
      /** When WorkOS says it happened, ms since the epoch. */
      readonly at: number;
      /** The registration, as an agent's token names it in `sub`. */
      readonly registration: string;
      readonly phase: 'created' | 'claim_completed';
      /** The person who claimed it, as a token names them in `act.sub`. */
      readonly claimedBy: string | null;
    }
  | {
      readonly kind: 'session.created';
      readonly id: string;
      readonly at: number;
      /** The person who signed in, as a token names them. */
      readonly userId: string;
      /** The address and user agent WorkOS saw, where it says. */
      readonly address: string | null;
      readonly userAgent: string | null;
    };

/** Sends what Agentrail's API answered to Agentrail's own journeys. */
export interface JourneyRecorder {
  /**
   * Resolves once the call carrying it has ended, taken or given up; a call
   * given up is told to the recorder's `onError`, never thrown here.
   */
  record(request: RecordedRequest): Promise<void>;
  /** As `record`, for an event WorkOS sent. */
  recordAuth(event: RecordedAuthEvent): Promise<void>;
}
