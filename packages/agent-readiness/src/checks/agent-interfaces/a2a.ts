import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import { document, object, result, httpsUrl } from '../api-auth/metadata.js';
import { a2aValidator } from './schema.js';
export function inspectA2a(o: Observation): Assertion[] {
  const d = document(o);
  let reason = d.reason,
    consistency: string | null = null;
  if (!reason) {
    const v = d.value;
    if (!object(v)) reason = 'a2a.invalid_card';
    else if (
      Array.isArray(v.supportedInterfaces) &&
      v.supportedInterfaces.some(
        (i) =>
          object(i) &&
          typeof i.protocolVersion === 'string' &&
          i.protocolVersion !== '1.0',
      )
    )
      reason = 'a2a.unsupported_version';
    else if (!a2aValidator(v)) reason = 'a2a.invalid_card';
    else {
      const interfaces = v.supportedInterfaces as Record<string, unknown>[];
      if (!interfaces.length) consistency = 'a2a.invalid_interfaces';
      for (const i of interfaces) {
        if (
          !['JSONRPC', 'HTTP+JSON', 'GRPC'].includes(String(i.protocolBinding))
        )
          consistency ??= 'a2a.unsupported_binding';
        else if (i.protocolBinding === 'GRPC') {
          if (
            typeof i.url !== 'string' ||
            !/^([a-zA-Z0-9.-]+):[0-9]+$/.test(i.url)
          )
            consistency = 'a2a.invalid_interface_url';
        } else if (!httpsUrl(i.url)) consistency = 'a2a.invalid_interface_url';
      }
      const schemes = object(v.securitySchemes) ? v.securitySchemes : {};
      const requirements: unknown[] = [
        ...(Array.isArray(v.securityRequirements)
          ? (v.securityRequirements as unknown[])
          : []),
        ...(Array.isArray(v.skills)
          ? (v.skills as unknown[]).flatMap((s) =>
              object(s) && Array.isArray(s.securityRequirements)
                ? (s.securityRequirements as unknown[])
                : [],
            )
          : []),
      ];
      for (const r of requirements)
        if (
          object(r) &&
          object(r.schemes) &&
          Object.keys(r.schemes).some((k) => !Object.hasOwn(schemes, k))
        )
          consistency = 'a2a.security_reference_mismatch';
      if (
        object(v.capabilities) &&
        Array.isArray(v.capabilities.extensions) &&
        v.capabilities.extensions.some((e) => object(e) && e.required === true)
      )
        consistency ??= 'a2a.unsupported_extension';
    }
  }
  return [
    result('metadata-shape', reason, o),
    result('metadata-consistency', reason ?? consistency, o),
  ];
}
