import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import card from '../../specifications/agent-interfaces/mcp-card.json' with { type: 'json' };
import a2a from '../../specifications/agent-interfaces/a2a-card.json' with { type: 'json' };
import ard from '../../specifications/agent-interfaces/ard.json' with { type: 'json' };
import mcp2025 from '../../specifications/agent-interfaces/mcp-2025.json' with { type: 'json' };
import mcp2026 from '../../specifications/agent-interfaces/mcp-2026.json' with { type: 'json' };
import { boundedTree, object } from '../api-auth/metadata.js';
const ajv = new Ajv2020({ strict: false, validateFormats: true });
addFormats.default(ajv);
export const cardValidator = ajv.compile({
  ...card,
  $ref: '#/$defs/ServerCard',
});
export const a2aValidator = ajv.compile(a2a);
export const ardValidator = ajv.compile({
  ...ard,
  $ref: '#/$defs/ArdManifest',
});
export const ardEntryValidator = ajv.compile({
  ...ard,
  $id: 'urn:agentrail:ard-entry',
  $ref: '#/$defs/ArdEntry',
});
export const ardTrustValidator = ajv.compile({
  ...ard,
  $id: 'urn:agentrail:ard-trust',
  $ref: '#/$defs/TrustManifest',
});
// Captured parameter schemas are data; never compile them or resolve remote refs.
export function parameterSchema(value: unknown): string | null {
  if (!object(value)) return 'agent.invalid_parameter_schema';
  if (!boundedTree(value)) return 'agent.schema_limit';
  if (
    value.$schema !== undefined &&
    value.$schema !== 'https://json-schema.org/draft/2020-12/schema'
  )
    return 'agent.unsupported_schema_dialect';
  if (!ajv.validateSchema(value)) return 'agent.invalid_parameter_schema';
  const pending: unknown[] = [value];
  let unsupported = false;
  while (pending.length) {
    const v = pending.pop();
    if (typeof v === 'boolean') continue;
    if (!object(v)) return 'agent.invalid_parameter_schema';
    if (
      v.$ref !== undefined ||
      v.$dynamicRef !== undefined ||
      v.$recursiveRef !== undefined
    )
      unsupported = true;
    if (
      v.type !== undefined &&
      !(
        typeof v.type === 'string' &&
        [
          'object',
          'array',
          'string',
          'number',
          'integer',
          'boolean',
          'null',
        ].includes(v.type)
      ) &&
      !(
        Array.isArray(v.type) &&
        v.type.every(
          (t) =>
            typeof t === 'string' &&
            [
              'object',
              'array',
              'string',
              'number',
              'integer',
              'boolean',
              'null',
            ].includes(t),
        )
      )
    )
      return 'agent.invalid_parameter_schema';
    if (
      v.required !== undefined &&
      !(
        Array.isArray(v.required) &&
        v.required.every((x) => typeof x === 'string') &&
        new Set(v.required).size === v.required.length
      )
    )
      return 'agent.invalid_parameter_schema';
    for (const key of [
      'properties',
      '$defs',
      'definitions',
      'patternProperties',
      'dependentSchemas',
    ])
      if (v[key] !== undefined) {
        if (!object(v[key])) return 'agent.invalid_parameter_schema';
        pending.push(...Object.values(v[key]));
      }
    // 2020-12 retains dependencies as a compatibility union: only its
    // object/boolean members are schemas; string arrays are property names.
    if (object(v.dependencies))
      pending.push(
        ...Object.values(v.dependencies).filter(
          (value) => !Array.isArray(value),
        ),
      );
    for (const key of [
      'items',
      'additionalProperties',
      'unevaluatedProperties',
      'unevaluatedItems',
      'propertyNames',
      'contentSchema',
      'not',
      'if',
      'then',
      'else',
      'contains',
    ])
      if (v[key] !== undefined) pending.push(v[key]);
    for (const key of ['allOf', 'anyOf', 'oneOf', 'prefixItems'])
      if (v[key] !== undefined) {
        if (!Array.isArray(v[key])) return 'agent.invalid_parameter_schema';
        pending.push(...(v[key] as unknown[]));
      }
  }
  return unsupported ? 'agent.unsupported_schema_reference' : null;
}
const mcpValidators = new Map<string, ReturnType<typeof ajv.compile>>();
export function mcpResultValid(
  version: string,
  method: string,
  value: unknown,
): boolean {
  if (
    !['2025-11-25', '2026-07-28'].includes(version) ||
    ![
      'tools/list',
      'resources/list',
      'resources/templates/list',
      'prompts/list',
      version === '2025-11-25' ? 'initialize' : 'server/discover',
    ].includes(method)
  )
    return false;
  const schema = version === '2025-11-25' ? mcp2025 : mcp2026;
  const definition =
    method === 'initialize'
      ? 'InitializeResult'
      : method === 'server/discover'
        ? 'DiscoverResult'
        : method === 'tools/list'
          ? 'ListToolsResult'
          : method === 'resources/list'
            ? 'ListResourcesResult'
            : method === 'resources/templates/list'
              ? 'ListResourceTemplatesResult'
              : 'ListPromptsResult';
  const key = version + definition;
  let validator = mcpValidators.get(key);
  if (!validator) {
    validator = ajv.compile({ ...schema, $ref: '#/$defs/' + definition });
    mcpValidators.set(key, validator);
  }
  return !!validator(value);
}

export function mcpCardValid(value: unknown): boolean {
  return (
    object(value) &&
    value.$schema ===
      'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json' &&
    !!cardValidator(value)
  );
}

// The vendored schemas describe an extensible string discriminator. The closed
// metadata profile only accepts completed modern results; legacy has no tag.
export function mcpResultReason(
  version: string,
  value: unknown,
): string | null {
  if (
    version !== '2026-07-28' ||
    !object(value) ||
    value.resultType === 'complete'
  )
    return null;
  return value.resultType === 'input_required'
    ? 'mcp.unsupported_input_required'
    : 'mcp.unsupported_result_type';
}

/**
 * Whether a captured schema is a valid JSON Schema by the 2020-12
 * meta-schema, read as data (never compiled). Its own `$schema` is set aside:
 * tool schemas often name draft-07, whose keywords 2020-12 still reads.
 */
export function metaSchemaValid(value: unknown): boolean {
  if (!object(value) || !boundedTree(value)) return false;
  const rest = { ...value };
  delete rest.$schema;
  return !!ajv.validateSchema(rest);
}
