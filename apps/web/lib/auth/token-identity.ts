import { z } from 'zod';

const tokenIdentitySchema = z.object({
  sub: z.string(),
  sid: z.string(),
  org_id: z.string().optional(),
});
export interface SessionIdentity {
  userId: string | undefined;
  sessionId: string | undefined;
  organizationId: string | undefined;
}

// Consistency only: the API verifies signatures and authorizes every request.
export function tokenMatchesSession(token: string, identity: SessionIdentity) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return false;
    const encoded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload: unknown = JSON.parse(
      atob(encoded + '='.repeat((4 - (encoded.length % 4)) % 4)),
    );
    const parsed = tokenIdentitySchema.safeParse(payload);
    return (
      parsed.success &&
      parsed.data.sub === identity.userId &&
      parsed.data.sid === identity.sessionId &&
      parsed.data.org_id === identity.organizationId
    );
  } catch (error) {
    // Not a decodable JWT: `atob` refuses the characters, or the payload is
    // not JSON. Either way it cannot be this session's token.
    if (
      error instanceof SyntaxError ||
      (error instanceof DOMException && error.name === 'InvalidCharacterError')
    )
      return false;
    throw error;
  }
}
