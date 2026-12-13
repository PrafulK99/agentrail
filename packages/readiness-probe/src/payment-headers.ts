import {
  decodeJson,
  paymentChallenges,
  object,
} from '@agentrail/agent-readiness';
import { hasAgentReadinessCredentialQuery } from '@agentrail/readiness-contracts';
// Public challenges only; credentials, receipts, authorization and unknown
// challenge fields are omitted rather than retained as arbitrary strings.
// The value has already passed boundedTree, so its depth is bounded.
function safeTree(value: unknown): boolean {
  if (typeof value === 'string') {
    if (/^https?:/i.test(value) && URL.canParse(value)) {
      const u = new URL(value);
      return (
        ['http:', 'https:'].includes(u.protocol) &&
        !u.username &&
        !u.password &&
        !hasAgentReadinessCredentialQuery(u)
      );
    }
    return !/\b(?:Bearer|Basic)\s+\S+/i.test(value);
  }
  if (Array.isArray(value)) return value.every((v) => safeTree(v));
  if (object(value))
    return Object.entries(value).every(
      ([key, v]) =>
        !/authorization|signature|credential|secret|password|token|receipt|private/i.test(
          key,
        ) && safeTree(v),
    );
  return (
    value === null || typeof value === 'number' || typeof value === 'boolean'
  );
}
export function retainPaymentRequired(value: string): string | null {
  const parsed = decodeJson(value);
  if (
    !parsed ||
    !object(parsed.value) ||
    !safeTree(parsed.value) ||
    Object.keys(parsed.value).some(
      (k) =>
        !['x402Version', 'error', 'resource', 'accepts', 'extensions'].includes(
          k,
        ),
    )
  )
    return null;
  return value;
}
export function retainPaymentChallenges(value: string): string[] | null {
  const parsed = paymentChallenges(value);
  if (!parsed.complete) return null;
  const output: string[] = [];
  for (const p of parsed.parameters) {
    if (
      Object.keys(p).some(
        (k) =>
          ![
            'id',
            'realm',
            'method',
            'intent',
            'request',
            'expires',
            'description',
            'digest',
            'header',
            'opaque',
          ].includes(k),
      )
    )
      return null;
    // Opaque challenges and method request objects can contain secrets. Retain
    // only a bounded public pricing subset; omitted data keeps proof unknown.
    if (
      p.opaque !== undefined ||
      Object.entries(p).some(([k, v]) => k !== 'request' && !safeTree(v))
    )
      return null;
    if (p.request !== undefined) {
      const request = decodeJson(p.request, true);
      if (
        !request ||
        !object(request.value) ||
        !safeTree(request.value) ||
        Object.keys(request.value).some(
          (k) =>
            ![
              'amount',
              'currency',
              'recipient',
              'decimals',
              'description',
            ].includes(k),
        )
      )
        return null;
    }
    output.push(
      'Payment ' +
        Object.entries(p)
          .map(
            ([k, v]) =>
              k +
              '="' +
              v.replaceAll('\\', '\\\\').replaceAll('"', '\\"') +
              '"',
          )
          .join(', '),
    );
  }
  return output;
}
