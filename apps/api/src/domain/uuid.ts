/**
 * Identifiers this API accepts from callers and from the provider.
 *
 * Version nibble 1-8 and variant nibble 8-b: the schema generates v7 through
 * `uuidv7()`, and WorkOS identifiers are v4, so both are admitted while nil,
 * max, and non-RFC values are not.
 *
 * `observability/sentry.ts` deliberately keeps a looser pattern for request
 * ids; Fastify's `genReqId` is not required to produce an RFC-shaped UUID and
 * a stricter test there would silently drop the field from error context.
 */
export const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function isCanonicalUuid(value: string): boolean {
  return CANONICAL_UUID_PATTERN.test(value);
}
