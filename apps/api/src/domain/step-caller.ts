import type { LinkageEvent } from '@agentrail/capture-schema';

/** The OpenTelemetry `service.name` of Agentrail's own API recorder. */
export const RECORDER_SERVICE_NAME = 'agentrail-api';

/** What a step says of the client that sent it. */
export interface StepCaller {
  /** What the client calls itself: its MCP `clientInfo` name, or another self-description. */
  readonly name: string | null;
  /** The OAuth client a validated token was issued to, where its source read one. */
  readonly oauthClient: string | null;
}

/**
 * A step's client, in either shape Agentrail's own recorder has stored a
 * connected app's call. Before the token's client id had a field of its own
 * (`principal.client`), the recorder wrote it where the client's own name
 * goes and kept no name: such a step names no client, and its id is read from
 * there; it minted its own ids, never a span's. Every other source's
 * `actor.client` is the client's own word, which is never a token's.
 */
export function stepCallerOf(
  event: Pick<LinkageEvent, 'id' | 'actor' | 'principal' | 'resource'>,
): StepCaller {
  const { actor, principal, resource } = event;
  if (
    principal?.kind === 'oauth_client' &&
    principal.client === undefined &&
    resource.serviceName === RECORDER_SERVICE_NAME &&
    // A span's step (`otel:<trace>:<span>`), as agentrail-node in the API
    // sends one under the same service name, is never the recorder's.
    !event.id.startsWith('otel:')
  )
    return { name: null, oauthClient: actor.client };
  return { name: actor.client, oauthClient: principal?.client ?? null };
}
