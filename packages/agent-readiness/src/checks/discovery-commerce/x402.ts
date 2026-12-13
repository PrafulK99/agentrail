import type { Observation } from '@agentrail/readiness-contracts';
import {
  fields,
  decodeJson,
  object,
  verdict,
  publicUrl,
  nonempty,
} from './common.js';
function extensionSchema(schema: Record<string, unknown>): string | null {
  if (
    schema.$schema !== undefined &&
    schema.$schema !== 'https://json-schema.org/draft/2020-12/schema'
  )
    return 'x402.unsupported_extension_dialect';
  if (
    Object.keys(schema).some(
      (k) =>
        ![
          '$schema',
          'type',
          'properties',
          'required',
          'additionalProperties',
          'title',
          'description',
        ].includes(k),
    )
  )
    return 'x402.unsupported_extension_schema';
  if (
    schema.type !== 'object' ||
    !object(schema.properties) ||
    (schema.additionalProperties !== undefined &&
      typeof schema.additionalProperties !== 'boolean')
  )
    return 'x402.invalid_extension_schema';
  if (
    ['title', 'description'].some(
      (k) => schema[k] !== undefined && typeof schema[k] !== 'string',
    )
  )
    return 'x402.invalid_extension_schema';
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      schema.required.some((k) => typeof k !== 'string') ||
      new Set(schema.required).size !== schema.required.length)
  )
    return 'x402.invalid_extension_schema';
  for (const leaf of Object.values(schema.properties)) {
    if (!object(leaf)) return 'x402.unsupported_extension_schema';
    if (
      Object.keys(leaf).some(
        (k) => !['type', 'title', 'description'].includes(k),
      )
    )
      return 'x402.unsupported_extension_schema';
    if (!['string', 'boolean', 'number', 'integer'].includes(String(leaf.type)))
      return 'x402.unsupported_extension_schema';
    if (
      ['title', 'description'].some(
        (k) => leaf[k] !== undefined && typeof leaf[k] !== 'string',
      )
    )
      return 'x402.invalid_extension_schema';
  }
  return null;
}
function extensionInstance(
  schema: Record<string, unknown>,
  info: Record<string, unknown>,
): boolean {
  if (!object(schema.properties)) return false;
  if (
    Array.isArray(schema.required) &&
    schema.required.some(
      (k) => typeof k !== 'string' || !Object.hasOwn(info, k),
    )
  )
    return false;
  for (const [key, value] of Object.entries(info)) {
    const leaf: unknown = Object.hasOwn(schema.properties, key)
      ? schema.properties[key]
      : undefined;
    if (leaf === undefined) {
      if (schema.additionalProperties === false) return false;
      continue;
    }
    if (
      !object(leaf) ||
      (leaf.type === 'integer'
        ? !Number.isSafeInteger(value)
        : typeof value !== leaf.type)
    )
      return false;
  }
  return true;
}
export function inspectX402(o: Observation) {
  const headers = fields(o, 'payment-required');
  if (fields(o, 'x-agentrail-payment-coverage').length)
    return verdict(o, 'x402.omitted_challenge');
  if (!headers.length) return verdict(o, 'absent');
  if (headers.length !== 1) return verdict(o, 'x402.invalid_duplicate');
  const v = decodeJson(headers[0] ?? '')?.value;
  if (!object(v)) return verdict(o, 'x402.invalid_base64_json');
  if (typeof v.x402Version !== 'number')
    return verdict(o, 'x402.invalid_version');
  if (v.x402Version !== 2) return verdict(o, 'x402.unsupported_version');
  if (
    o.response.status !== 402 ||
    !object(v.resource) ||
    !publicUrl(v.resource.url) ||
    !Array.isArray(v.accepts) ||
    !v.accepts.length
  )
    return verdict(o, 'x402.invalid_challenge');
  const resource = v.resource;
  if (resource.url !== o.finalUrl) return verdict(o, 'x402.resource_mismatch');
  if (
    ['description', 'mimeType'].some(
      (k) => resource[k] !== undefined && typeof resource[k] !== 'string',
    ) ||
    (v.error !== undefined && typeof v.error !== 'string')
  )
    return verdict(o, 'x402.invalid_resource');
  if (
    resource.serviceName !== undefined &&
    (typeof resource.serviceName !== 'string' ||
      !/^[\x20-\x7e]{0,32}$/.test(resource.serviceName))
  )
    return verdict(o, 'x402.invalid_resource');
  if (
    resource.tags !== undefined &&
    (!Array.isArray(resource.tags) ||
      resource.tags.length > 5 ||
      resource.tags.some(
        (t) => typeof t !== 'string' || !/^[\x20-\x7e]{0,32}$/.test(t),
      ))
  )
    return verdict(o, 'x402.invalid_resource');
  if (resource.iconUrl !== undefined && !publicUrl(resource.iconUrl))
    return verdict(o, 'x402.invalid_resource');
  for (const r of v.accepts)
    if (
      !object(r) ||
      !['scheme', 'network', 'amount', 'asset', 'payTo'].every((k) =>
        nonempty(r[k]),
      ) ||
      !/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/.test(String(r.network)) ||
      !/^\d+$/.test(String(r.amount)) ||
      !Number.isSafeInteger(r.maxTimeoutSeconds) ||
      Number(r.maxTimeoutSeconds) < 0 ||
      (r.extra !== undefined && !object(r.extra))
    )
      return verdict(o, 'x402.invalid_requirements');
  const core = verdict(o, null, 'core').map((a) => ({
    ...a,
    reasonCode: 'x402.core_v2_valid',
  }));
  if (v.extensions === undefined) return core;
  const shape = (reason: string) => [
    ...core,
    ...verdict(o, reason, 'extension-schema'),
    ...verdict(o, 'x402.extension_not_evaluated', 'extension-instance'),
  ];
  if (!object(v.extensions)) return shape('x402.invalid_extensions');
  let instanceValid = true;
  for (const ext of Object.values(v.extensions)) {
    if (!object(ext) || !object(ext.info) || !object(ext.schema))
      return shape('x402.invalid_extension');
    const reason = extensionSchema(ext.schema);
    if (reason) return shape(reason);
    instanceValid &&= extensionInstance(ext.schema, ext.info);
  }
  return [
    ...core,
    ...verdict(o, null, 'extension-schema').map((a) => ({
      ...a,
      reasonCode: 'x402.agentrail_extension_subset_v1_schema',
    })),
    ...verdict(
      o,
      instanceValid ? null : 'x402.invalid_extension_info',
      'extension-instance',
    ).map((a) => ({
      ...a,
      reasonCode: instanceValid
        ? 'x402.agentrail_extension_subset_v1_instance'
        : a.reasonCode,
    })),
  ];
}
