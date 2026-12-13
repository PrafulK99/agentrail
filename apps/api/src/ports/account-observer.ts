/**
 * Agentrail's own sign-ups, API keys, app approvals and invitation
 * acceptances, observed by a checkpoint after the flow has answered. Core
 * observes nothing; the hosted product hands in its account observer
 * through its API extension. Observation only: the flow never reads a
 * verdict, and the reporter never throws into it.
 */
export interface AccountObserver {
  /**
   * Starts the evaluation and returns at once. Never throws: reading the
   * request, building the event and reporting a failure all happen inside,
   * and the outcome never reaches the caller.
   */
  observe(request: AccountRequestSource, describe: () => AccountEvent): void;
  /** Stops new evaluations and waits, bounded, for those running. Never rejects. */
  drain(): Promise<void>;
}

type HeaderValue = string | readonly string[] | undefined;

/** The request a flow answered, as Fastify gives it. */
export interface AccountRequestSource {
  readonly ip: string;
  readonly headers: Readonly<Record<string, HeaderValue>>;
}

/** What one of Core's own flows knows about what just happened. */
export interface AccountEvent {
  readonly surface: 'browser' | 'cli' | 'mcp';
  readonly checkpoint:
    'signup' | 'account_joined' | 'credential_created' | 'api_key_created';
  readonly authMethod: 'unknown' | 'cli_device_code' | 'mcp_oauth';
  readonly principalId: string;
  readonly account: { readonly kind: 'user' | 'org'; readonly id: string };
  /** Unique per event, so a retried request is one checkpoint. */
  readonly idempotencyKey: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly credentialKind?: 'cli_token' | 'mcp_oauth' | 'api_key';
}
