import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import {
  document,
  object,
  strings,
  httpsUrl,
  metadata,
  result,
} from './metadata.js';
// An address with no path names its root: "https://a.example" is
// "https://a.example/". Nothing else about the address is rewritten.
const withRootPath = (value: unknown) =>
  typeof value === 'string'
    ? value.replace(/^(https:\/\/[^/?#]+)(?=[?#]|$)/, '$1/')
    : value;
export function inspectOAuthResource(o: Observation): Assertion[] {
  const parsed = document(o),
    d = parsed.value;
  let shape = parsed.reason;
  if (!shape) {
    const lists = [
      'authorization_servers',
      'scopes_supported',
      'bearer_methods_supported',
      'resource_signing_alg_values_supported',
      'resource_encryption_alg_values_supported',
      'resource_encryption_enc_values_supported',
    ];
    const urls = [
      'jwks_uri',
      'resource_documentation',
      'resource_policy_uri',
      'resource_tos_uri',
    ];
    if (
      !object(d) ||
      !httpsUrl(d.resource) ||
      lists.some((k) => d[k] !== undefined && !strings(d[k])) ||
      urls.some((k) => d[k] !== undefined && !httpsUrl(d[k])) ||
      (strings(d.authorization_servers) &&
        d.authorization_servers.some((u) => !httpsUrl(u, true))) ||
      (strings(d.resource_signing_alg_values_supported) &&
        d.resource_signing_alg_values_supported.includes('none')) ||
      (d.signed_metadata !== undefined &&
        (typeof d.signed_metadata !== 'string' ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
            d.signed_metadata,
          ))) ||
      (d.resource_name !== undefined && typeof d.resource_name !== 'string') ||
      (d.tls_client_certificate_bound_access_tokens !== undefined &&
        typeof d.tls_client_certificate_bound_access_tokens !== 'boolean') ||
      (d.authorization_details_types_supported !== undefined &&
        !strings(d.authorization_details_types_supported))
    )
      shape = 'oauth_resource.invalid_metadata';
  }
  const expected = metadata(o)?.expectedIdentifier;
  const consistency =
    shape ??
    (!expected
      ? 'oauth_resource.identifier_unobserved'
      : object(d) && withRootPath(d.resource) !== withRootPath(expected)
        ? 'oauth_resource.resource_mismatch'
        : object(d) && d.signed_metadata !== undefined
          ? 'oauth_resource.signature_unverified'
          : null);
  return [
    result('metadata-shape', shape, o),
    result('metadata-consistency', consistency, o),
  ];
}
