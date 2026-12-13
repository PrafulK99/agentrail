import {
  CLI_SESSION_PREFIX,
  CONSENT_SESSION_PREFIX,
  MCP_SESSION_PREFIX,
  parseMarker,
  type LinkageEvent,
} from '@agentrail/capture-schema';

/**
 * A session with no idle timeout of its own: a connected app's consent, an
 * MCP server's session, or a CLI's, each kept for a whole day. Work that
 * stops for longer than `CONSENT_IDLE_MS` and starts again is another piece
 * of work, as a browser's session would have ended.
 */
export function isDaySession(sessionId: string): boolean {
  return (
    sessionId.startsWith(CONSENT_SESSION_PREFIX) ||
    sessionId.startsWith(MCP_SESSION_PREFIX) ||
    sessionId.startsWith(CLI_SESSION_PREFIX)
  );
}

export function canRotate(
  session: NonNullable<LinkageEvent['session']>,
): boolean {
  const source = 'source' in session ? session.source : null;
  return !isDaySession(session.id) && (source == null || source === 'cookie');
}

/**
 * A visit cookie can name the previous visit, unless that id proves it
 * belonged to a server session. The linker also checks the previous visit's
 * provenance once the store has reopened it.
 */
export function rotatedFrom({ session }: LinkageEvent): string | null {
  if (
    session === null ||
    session.previousId === null ||
    session.previousId === session.id ||
    !canRotate(session) ||
    isDaySession(session.previousId)
  )
    return null;
  return session.previousId;
}

/** The session ids an event carries: its own and the one it continues. */
export function sessionIdsOf(event: LinkageEvent): string[] {
  if (event.session === null) return [];
  const previous = rotatedFrom(event);
  return previous === null ? [event.session.id] : [event.session.id, previous];
}

/** The registration ids an event carries: its own, and its principal's. */
export function registrationIdsOf(event: LinkageEvent): string[] {
  const ids: string[] = [];
  if (event.registration !== null) ids.push(event.registration.id);
  if (
    event.principal?.kind === 'agent_registration' &&
    !ids.includes(event.principal.id)
  )
    ids.push(event.principal.id);
  return ids;
}

/**
 * Every explicit correlation value an event carries, each named by its kind:
 * a session id, a trace id, a marker's base (served or seen), a registration
 * id. A journey's events are stored under these, hashed, so a later run finds
 * the journey a new event shares one with; the format is therefore a stored
 * contract, read by every engine that links into the same store.
 */
export function joinKeysOf(event: LinkageEvent): string[] {
  const keys = new Set<string>();
  for (const id of sessionIdsOf(event)) keys.add(`session:${id}`);
  if (event.span !== null) keys.add(`trace:${event.span.traceId}`);
  for (const value of [
    ...event.markers.served.map((served) => served.value),
    ...event.markers.seen,
  ]) {
    const parsed = parseMarker(value);
    if (parsed.valid) keys.add(`marker:${parsed.base}`);
  }
  for (const id of registrationIdsOf(event)) keys.add(`registration:${id}`);
  return [...keys];
}
