import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import {
  document,
  object,
  strings,
  httpsUrl,
  metadata,
  result,
} from './metadata.js';
function documentationUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  );
}
export function inspectOAuthServer(o: Observation): Assertion[] {
  const parsed = document(o),
    d = parsed.value;
  let shape = parsed.reason;
  if (!shape) {
    if (
      !object(d) ||
      !httpsUrl(d.issuer, true) ||
      !strings(d.response_types_supported)
    )
      shape = 'oauth_server.invalid_metadata';
    else {
      const lists = [
        'scopes_supported',
        'response_modes_supported',
        'grant_types_supported',
        'token_endpoint_auth_methods_supported',
        'token_endpoint_auth_signing_alg_values_supported',
        'ui_locales_supported',
        'revocation_endpoint_auth_methods_supported',
        'revocation_endpoint_auth_signing_alg_values_supported',
        'introspection_endpoint_auth_methods_supported',
        'introspection_endpoint_auth_signing_alg_values_supported',
        'code_challenge_methods_supported',
      ];
      const urls = [
        'authorization_endpoint',
        'token_endpoint',
        'jwks_uri',
        'registration_endpoint',
        'revocation_endpoint',
        'introspection_endpoint',
      ];
      const grants = strings(d.grant_types_supported)
        ? d.grant_types_supported
        : ['authorization_code', 'implicit'];
      if (
        (d.signed_metadata !== undefined &&
          (typeof d.signed_metadata !== 'string' ||
            !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
              d.signed_metadata,
            ))) ||
        lists.some((k) => d[k] !== undefined && !strings(d[k])) ||
        urls.some((k) => d[k] !== undefined && !httpsUrl(d[k])) ||
        ['service_documentation', 'op_policy_uri', 'op_tos_uri'].some(
          (k) => d[k] !== undefined && !documentationUrl(d[k]),
        ) ||
        (grants.some((g) => ['authorization_code', 'implicit'].includes(g)) &&
          !httpsUrl(d.authorization_endpoint)) ||
        (!(grants.length === 1 && grants[0] === 'implicit') &&
          !httpsUrl(d.token_endpoint))
      )
        shape = 'oauth_server.invalid_metadata';
      for (const prefix of [
        'token_endpoint',
        'revocation_endpoint',
        'introspection_endpoint',
      ]) {
        const methods = d[prefix + '_auth_methods_supported'];
        const algorithms = d[prefix + '_auth_signing_alg_values_supported'];
        if (
          (strings(algorithms) && algorithms.includes('none')) ||
          (strings(methods) &&
            methods.some((m) =>
              ['private_key_jwt', 'client_secret_jwt'].includes(m),
            ) &&
            (!strings(algorithms) ||
              !algorithms.length ||
              algorithms.includes('none')))
        )
          shape = 'oauth_server.invalid_metadata';
      }
    }
  }
  const expected = metadata(o)?.expectedIdentifier;
  const consistency =
    shape ??
    (!expected
      ? 'oauth_server.identifier_unobserved'
      : object(d) && d.issuer !== expected
        ? 'oauth_server.issuer_mismatch'
        : object(d) && d.signed_metadata !== undefined
          ? 'oauth_server.signature_unverified'
          : null);
  return [
    result('metadata-shape', shape, o),
    result('metadata-consistency', consistency, o),
  ];
}
