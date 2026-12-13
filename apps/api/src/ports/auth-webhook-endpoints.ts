/**
 * One webhook endpoint of the auth provider's environment: where it posts,
 * whether it is on, and the event types it carries. Its signing secret is
 * never part of it.
 */
export interface AuthWebhookEndpoint {
  readonly url: string;
  readonly enabled: boolean;
  readonly events: readonly string[];
}

/** Reads every webhook endpoint of the environment the API key belongs to. */
export interface AuthWebhookEndpointReader {
  listWebhookEndpoints(): Promise<AuthWebhookEndpoint[]>;
}
