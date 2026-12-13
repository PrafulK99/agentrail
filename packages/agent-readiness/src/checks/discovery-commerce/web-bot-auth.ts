import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import { document } from '../api-auth/metadata.js';
import { mediaType } from '../foundations/http.js';
import {
  object,
  verdict,
  nonempty,
  base64Bytes,
  encodeBase64,
} from './common.js';
export function publicKeyReason(
  v: unknown,
  referenceTime: string,
  ucp = false,
): string | null {
  if (
    !object(v) ||
    ((ucp || Object.hasOwn(v, 'kid')) && !nonempty(v.kid)) ||
    !nonempty(v.kty) ||
    ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some((k) =>
      Object.hasOwn(v, k),
    )
  )
    return 'key.invalid_public_key';
  if (v.use !== undefined && v.use !== 'sig') return 'key.invalid_use';
  const size =
    v.kty === 'OKP' && v.crv === 'Ed25519'
      ? 32
      : v.kty === 'EC' && v.crv === 'P-256'
        ? 32
        : v.kty === 'EC' && v.crv === 'P-384'
          ? 48
          : null;
  if (!size) return 'key.unsupported_algorithm';
  const algorithm = ucp
    ? v.crv === 'Ed25519'
      ? 'EdDSA'
      : v.crv === 'P-256'
        ? 'ES256'
        : 'ES384'
    : v.crv === 'Ed25519'
      ? 'ed25519'
      : v.crv === 'P-256'
        ? 'ecdsa-p256-sha256'
        : 'ecdsa-p384-sha384';
  if (v.alg !== undefined && v.alg !== algorithm)
    return 'key.unsupported_algorithm';
  for (const field of v.kty === 'EC' ? ['x', 'y'] : ['x']) {
    const coordinate = v[field];
    const bytes =
      typeof coordinate === 'string' && /^[a-zA-Z0-9_-]+$/.test(coordinate)
        ? base64Bytes(coordinate)
        : null;
    if (
      !bytes ||
      bytes.length !== size ||
      encodeBase64(bytes, true) !== coordinate
    )
      return 'key.invalid_coordinate';
  }
  const now = Date.parse(referenceTime) / 1000;
  for (const name of ['nbf', 'exp'])
    if (v[name] !== undefined && !Number.isSafeInteger(v[name]))
      return 'key.invalid_time';
  if (
    (typeof v.nbf === 'number' && v.nbf > now) ||
    (typeof v.exp === 'number' && v.exp <= now)
  )
    return 'key.inactive';
  return null;
}
export function inspectWebBotAuth(o: Observation, b: CaptureBundle) {
  if (o.state === 'missing')
    return verdict(o, 'bot.invalid_advertised_directory');
  if (!o.finalUrl.startsWith('https:'))
    return verdict(o, 'bot.invalid_transport');
  if (mediaType(o) !== 'application/http-message-signatures-directory+json')
    return verdict(o, 'bot.invalid_media_type');
  // A complete non-200 success response violates the draft's status rule.
  if (
    o.response.status !== 200 &&
    (o.response.status ?? 0) >= 200 &&
    (o.response.status ?? 0) < 300
  )
    return verdict(o, 'bot.invalid_discovery_status');
  const d = document({
    ...o,
    response: {
      ...o.response,
      headers: [{ name: 'content-type', value: 'application/json' }],
    },
  });
  if (d.reason) return verdict(o, d.reason);
  if (!object(d.value) || !Array.isArray(d.value.keys))
    return verdict(o, 'bot.invalid_directory');
  const seen = new Set<string>();
  for (const k of d.value.keys) {
    const reason = publicKeyReason(k, b.referenceTime);
    if (reason) return verdict(o, reason);
    if (object(k) && typeof k.kid === 'string') {
      if (seen.has(k.kid)) return verdict(o, 'bot.invalid_duplicate_key');
      seen.add(k.kid);
    }
  }
  return verdict(o, d.value.keys.length ? null : 'bot.no_active_keys');
}
