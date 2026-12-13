import type { Observation } from '@agentrail/readiness-contracts';
import { declaredOpenApi, document } from '../api-auth/metadata.js';
import { fields, decodeJson, object, verdict } from './common.js';
export function paymentChallenges(value: string): {
  parameters: Record<string, string>[];
  complete: boolean;
} {
  const pieces = value.match(/(?:[^,"\\]|"(?:[^"\\]|\\.)*")+/g) ?? [];
  const parameters: Record<string, string>[] = [];
  let current: Record<string, string> | null = null;
  let complete =
    pieces.join(',').replace(/\s/g, '') === value.replace(/\s/g, '');
  for (let piece of pieces) {
    piece = piece.trim();
    // BWS before '=' belongs to an auth-param, never a new scheme.
    const start = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+[ \t]*=/.test(piece)
      ? null
      : /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)(?:\s+|$)/.exec(piece);
    if (start) {
      current = (start[1] ?? '').toLowerCase() === 'payment' ? {} : null;
      if (current) parameters.push(current);
      piece = piece.slice(start[0].length);
    }
    if (!current) continue;
    const p =
      /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([!#$%&'*+.^_`|~0-9A-Za-z-]+))$/.exec(
        piece,
      );
    if (!p || Object.hasOwn(current, (p[1] ?? '').toLowerCase())) {
      complete = false;
      continue;
    }
    Object.defineProperty(current, (p[1] ?? '').toLowerCase(), {
      value: (p[2] ?? p[3] ?? '').replace(/\\(.)/g, '$1'),
      enumerable: true,
    });
  }
  return { parameters, complete };
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (object(v))
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(v);
}
export function inspectMpp(o: Observation) {
  if (fields(o, 'x-agentrail-payment-coverage').length)
    return verdict(o, 'mpp.omitted_challenge');
  const parsed = paymentChallenges(fields(o, 'www-authenticate').join(', '));
  if (!parsed.parameters.length) return verdict(o, 'absent');
  if (!parsed.complete) return verdict(o, 'mpp.invalid_challenge');
  for (const p of parsed.parameters) {
    if (
      o.response.status !== 402 ||
      !p.id ||
      p.realm === undefined ||
      !p.method ||
      !/^[a-z]+$/.test(p.method) ||
      !p.intent ||
      !p.request
    )
      return verdict(o, 'mpp.invalid_challenge');
    if (!['charge', 'session', 'authorize'].includes(p.intent))
      return verdict(o, 'mpp.unsupported_intent');
    const request = decodeJson(p.request, true);
    if (
      !request ||
      !object(request.value) ||
      canonical(request.value) !== request.text
    )
      return verdict(o, 'mpp.invalid_request');
    if (
      p.expires !== undefined &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
        p.expires,
      ) ||
        !Number.isFinite(Date.parse(p.expires)))
    )
      return verdict(o, 'mpp.invalid_expiry');
    if (p.header !== undefined && p.header !== 'Payment-Authorization')
      return verdict(o, 'mpp.invalid_credential_header');
    if (p.digest !== undefined) return verdict(o, 'mpp.unsupported_digest');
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
            'digest',
            'description',
            'header',
            'opaque',
          ].includes(k),
      )
    )
      return verdict(o, 'mpp.unsupported_parameter');
  }
  return verdict(o, null);
}
export function inspectMppDiscovery(o: Observation) {
  const d = document(o, true);
  if (d.reason) return verdict(o, d.reason);
  const v = d.value;
  // MPP discovery is an OpenAPI document; another kind of description is not
  // one, unless it was said to be.
  if (
    object(v) &&
    !('openapi' in v) &&
    !('swagger' in v) &&
    !declaredOpenApi(o)
  )
    return verdict(o, 'absent');
  if (!object(v) || !object(v.paths))
    return verdict(o, 'mpp.invalid_discovery');
  const operations = Object.values(v.paths)
    .filter(object)
    .flatMap((path) =>
      Object.entries(path)
        .filter(([k]) =>
          [
            'get',
            'post',
            'put',
            'patch',
            'delete',
            'head',
            'options',
            'trace',
          ].includes(k),
        )
        .map(([, v]) => v),
    )
    .filter(object)
    .filter((op) => op['x-payment-info'] !== undefined);
  if (!operations.length) return verdict(o, 'absent');
  if (typeof v.openapi !== 'string' || !/^3\.[01]\.\d+$/.test(v.openapi))
    return verdict(o, 'mpp.unsupported_openapi');
  for (const op of operations) {
    const info = op['x-payment-info'];
    if (!object(info) || !object(op.responses) || !object(op.responses['402']))
      return verdict(o, 'mpp.invalid_discovery');
    if (
      Object.hasOwn(info, 'offers') &&
      Object.keys(info).some((key) => key !== 'offers')
    )
      return verdict(o, 'mpp.invalid_offer');
    const offers: unknown[] = Object.hasOwn(info, 'offers')
      ? Array.isArray(info.offers)
        ? info.offers
        : []
      : [info];
    if (!offers.length || !offers.every(validOffer))
      return verdict(o, 'mpp.invalid_offer');
  }
  return verdict(o, null);
}

// Fixed Appendix D rules only; publisher-selected schemas are never executed.
function validOffer(offer: unknown): boolean {
  return (
    object(offer) &&
    typeof offer.intent === 'string' &&
    ['charge', 'session'].includes(offer.intent) &&
    typeof offer.method === 'string' &&
    /^[a-z]+$/.test(offer.method) &&
    (offer.amount === null ||
      (typeof offer.amount === 'string' &&
        /^(?:0|[1-9]\d*)$/.test(offer.amount))) &&
    ['currency', 'description'].every(
      (key) => !Object.hasOwn(offer, key) || typeof offer[key] === 'string',
    ) &&
    Object.keys(offer).every((key) =>
      ['intent', 'method', 'amount', 'currency', 'description'].includes(key),
    )
  );
}
