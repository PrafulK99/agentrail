import {
  buildClientSchema,
  validateSchema,
  getIntrospectionQuery,
  type IntrospectionQuery,
} from 'graphql';
import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import { document, object, result } from './metadata.js';
export const graphqlIntrospectionBody = JSON.stringify({
  operationName: 'IntrospectionQuery',
  query: getIntrospectionQuery({
    descriptions: true,
    specifiedByUrl: true,
    directiveIsRepeatable: true,
    schemaDescription: true,
    inputValueDeprecation: true,
    oneOf: true,
  }),
});
/**
 * How many errors the schema an introspection result describes has, or null
 * when no schema can be built from it.
 */
function schemaErrors(data: IntrospectionQuery): number | null {
  try {
    return validateSchema(buildClientSchema(data)).length;
  } catch (error) {
    // buildClientSchema checks only the top of an introspection result and
    // throws whatever a malformed one breaks deeper in (a TypeError included):
    // every Error from this one call on the site's document is the document's.
    if (error instanceof Error) return null;
    throw error;
  }
}
export function inspectGraphql(o: Observation): Assertion[] {
  const parsed = document(o);
  if ([400, 405].includes(o.response.status ?? 0) && o.state === 'complete')
    return [
      result('document-schema', 'graphql.introspection_unavailable', o),
      result('required-references', 'graphql.introspection_unavailable', o),
    ];
  let reason = parsed.reason;
  if (!reason) {
    const d = parsed.value;
    if (
      object(d) &&
      Array.isArray(d.errors) &&
      d.errors.length &&
      (!object(d.data) || !d.data.__schema)
    )
      reason = 'graphql.introspection_unavailable';
    else if (!object(d) || !object(d.data) || !object(d.data.__schema))
      reason = 'graphql.invalid_schema';
    else if (schemaErrors(d.data as unknown as IntrospectionQuery) !== 0)
      reason = 'graphql.invalid_schema';
  }
  return [
    result('document-schema', reason, o),
    result('required-references', reason, o),
  ];
}
