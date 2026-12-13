import { object } from './metadata.js';

export type OpenapiVersion = '2.0' | '3.0' | '3.1' | '3.2';
type Node =
  | 'document'
  | 'components'
  | 'paths'
  | 'responses'
  | 'path-item'
  | 'operation'
  | 'parameter'
  | 'header'
  | 'response'
  | 'request-body'
  | 'media-type'
  | 'encoding'
  | 'callback'
  | 'example'
  | 'link'
  | 'security-scheme'
  | 'items'
  | 'schema'
  | 'literal';
export type OpenapiContext = Node | `map:${Node}` | `array:${Node}`;
export function openapiVersion(value: unknown): OpenapiVersion | null {
  if (!object(value)) return null;
  if (value.swagger === '2.0') return '2.0';
  const version = value.openapi;
  return typeof version === 'string' && /^3\.[012]\.\d+$/.test(version)
    ? (version.slice(0, 3) as OpenapiVersion)
    : null;
}
export function modernSchema(version: OpenapiVersion): boolean {
  return version === '3.1' || version === '3.2';
}

// JSON Schema 2020-12 core/applicator/unevaluated/content plus the explicitly
// retained definitions/dependencies locations in its pinned root meta-schema.
// Only these values contain schemas. Unknown keywords and annotation data do not.
const modernSchemaChildren: Readonly<Record<string, OpenapiContext>> = {
  properties: 'map:schema',
  patternProperties: 'map:schema',
  $defs: 'map:schema',
  dependentSchemas: 'map:schema',
  definitions: 'map:schema',
  dependencies: 'map:schema',
  additionalProperties: 'schema',
  unevaluatedProperties: 'schema',
  unevaluatedItems: 'schema',
  propertyNames: 'schema',
  contains: 'schema',
  if: 'schema',
  then: 'schema',
  else: 'schema',
  not: 'schema',
  items: 'schema',
  contentSchema: 'schema',
  allOf: 'array:schema',
  anyOf: 'array:schema',
  oneOf: 'array:schema',
  prefixItems: 'array:schema',
};
export function schemaChildContext(
  key: string,
  version: OpenapiVersion,
): OpenapiContext {
  if (modernSchema(version)) return modernSchemaChildren[key] ?? 'literal';
  if (key === 'properties') return 'map:schema';
  if (['additionalProperties', 'items'].includes(key)) return 'schema';
  if (key === 'allOf') return 'array:schema';
  if (version === '3.0' && key === 'not') return 'schema';
  return version === '3.0' && ['oneOf', 'anyOf'].includes(key)
    ? 'array:schema'
    : 'literal';
}
const componentContexts: Readonly<Record<string, OpenapiContext>> = {
  schemas: 'map:schema',
  responses: 'map:response',
  parameters: 'map:parameter',
  examples: 'map:example',
  requestBodies: 'map:request-body',
  headers: 'map:header',
  securitySchemes: 'map:security-scheme',
  links: 'map:link',
  callbacks: 'map:callback',
  pathItems: 'map:path-item',
  mediaTypes: 'map:media-type',
};
const objectContexts: Partial<
  Record<Node, Readonly<Record<string, OpenapiContext>>>
> = {
  document: {
    paths: 'paths',
    webhooks: 'map:path-item',
    components: 'components',
    definitions: 'map:schema',
    parameters: 'map:parameter',
    responses: 'map:response',
  },
  'path-item': {
    parameters: 'array:parameter',
    get: 'operation',
    put: 'operation',
    post: 'operation',
    delete: 'operation',
    options: 'operation',
    head: 'operation',
    patch: 'operation',
    trace: 'operation',
    query: 'operation',
    additionalOperations: 'map:operation',
  },
  operation: {
    parameters: 'array:parameter',
    requestBody: 'request-body',
    responses: 'responses',
    callbacks: 'map:callback',
  },
  parameter: {
    schema: 'schema',
    content: 'map:media-type',
    examples: 'map:example',
    items: 'items',
  },
  header: {
    schema: 'schema',
    content: 'map:media-type',
    examples: 'map:example',
    items: 'items',
  },
  response: {
    schema: 'schema',
    headers: 'map:header',
    content: 'map:media-type',
    links: 'map:link',
  },
  'request-body': { content: 'map:media-type' },
  'media-type': {
    schema: 'schema',
    itemSchema: 'schema',
    examples: 'map:example',
    encoding: 'map:encoding',
    prefixEncoding: 'array:encoding',
    itemEncoding: 'encoding',
  },
  encoding: {
    headers: 'map:header',
    encoding: 'map:encoding',
    prefixEncoding: 'array:encoding',
    itemEncoding: 'encoding',
  },
  items: { items: 'items' },
};
export function childContext(
  context: OpenapiContext,
  key: string,
  version: OpenapiVersion,
): OpenapiContext {
  if (context.startsWith('map:') || context.startsWith('array:'))
    return context.slice(context.indexOf(':') + 1) as Node;
  if (context === 'schema') return schemaChildContext(key, version);
  if (context === 'components') {
    if (
      version === '2.0' ||
      (key === 'pathItems' && version === '3.0') ||
      (key === 'mediaTypes' && version !== '3.2')
    )
      return 'literal';
    return componentContexts[key] ?? 'literal';
  }
  if (context === 'document') {
    if (version === '2.0' && ['components', 'webhooks'].includes(key))
      return 'literal';
    if (
      version !== '2.0' &&
      ['definitions', 'parameters', 'responses'].includes(key)
    )
      return 'literal';
    if (version === '3.0' && key === 'webhooks') return 'literal';
  }
  if (
    version === '2.0' &&
    [
      'content',
      'examples',
      'links',
      'requestBody',
      'callbacks',
      'trace',
    ].includes(key)
  )
    return 'literal';
  if (
    version !== '2.0' &&
    ((context === 'response' && key === 'schema') ||
      (['parameter', 'header'].includes(context) && key === 'items'))
  )
    return 'literal';
  if (key.startsWith('x-')) return 'literal';
  if (context === 'paths') return key.startsWith('/') ? 'path-item' : 'literal';
  if (context === 'responses')
    return key === 'default' || /^[1-5][0-9X]{2}$/.test(key)
      ? 'response'
      : 'literal';
  if (context === 'callback') return 'path-item';
  if (
    version !== '3.2' &&
    [
      'itemSchema',
      'itemEncoding',
      'prefixEncoding',
      'additionalOperations',
      'query',
      'mediaTypes',
    ].includes(key)
  )
    return 'literal';
  return objectContexts[context as Node]?.[key] ?? 'literal';
}
export function referenceContext(
  context: OpenapiContext,
  version: OpenapiVersion,
): boolean {
  if (['schema', 'path-item', 'parameter', 'response'].includes(context))
    return true;
  if (version === '2.0') return false;
  return (
    [
      'header',
      'request-body',
      'example',
      'link',
      'security-scheme',
      'callback',
    ].includes(context) ||
    (version === '3.2' && context === 'media-type')
  );
}
export function schemaDialect(value: unknown, dialect: string): boolean {
  function visit(v: unknown, context: OpenapiContext): boolean {
    if (context === 'literal') return true;
    if (context.startsWith('array:'))
      return !Array.isArray(v) || v.every((x) => visit(x, 'schema'));
    if (!object(v)) return true;
    if (
      context === 'schema' &&
      v.$schema !== undefined &&
      v.$schema !== dialect
    )
      return false;
    return Object.entries(v).every(([key, child]) =>
      visit(child, childContext(context, key, '3.1')),
    );
  }
  return visit(value, 'schema');
}
