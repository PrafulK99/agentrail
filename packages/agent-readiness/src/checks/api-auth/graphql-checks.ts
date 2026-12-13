import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { body, mediaType, readJson, successful } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  judged,
} from '../outcomes.js';
import { metadata, object } from './metadata.js';

type Json = Record<string, unknown>;
interface TypeRef {
  readonly kind?: string;
  readonly name?: string | null;
  readonly ofType?: TypeRef | null;
}

/**
 * The scan's GraphQL introspection queries that reached a GraphQL endpoint,
 * or got no answer. Every scan asks /graphql on the site and on the
 * company's api. host whether or not one is there; an answer that is not
 * JSON (a page, a plain 404) is not GraphQL's, which answers JSON, its
 * errors included, and says nothing about GraphQL.
 */
export function graphqlReads(bundle: CaptureBundle): Observation[] {
  return bundle.observations.filter((o) => {
    if (metadata(o)?.operation !== 'graphql.introspection') return false;
    if (o.response.status === null) return true;
    const type = mediaType(o);
    return type === 'application/json' || type.endsWith('+json');
  });
}

/** The schema a GraphQL endpoint described of itself, when it did. */
export function introspection(bundle: CaptureBundle) {
  const reads = graphqlReads(bundle);
  for (const o of reads) {
    if (!successful(o)) continue;
    const json = readJson(body(o));
    const schema =
      json && object(json.value) && object(json.value.data)
        ? json.value.data.__schema
        : null;
    if (object(schema) && Array.isArray(schema.types))
      return {
        kind: 'schema' as const,
        file: o,
        schema,
        types: schema.types.filter(object),
      };
  }
  return { kind: 'refused' as const, reads };
}

/**
 * What an introspection refused for sign-in earns, as the method's results
 * show: the checks a schema must prove fail, the bonus one is not
 * applicable.
 */
const REFUSED_FAILS = new Set<CatalogId>([
  'graphql-error-type-definition',
  'graphql-versioning-policy',
  'graphql-pagination-pattern',
  'graphql-async-job-pattern',
]);

/** A GraphQL answer's errors array: how GraphQL says it refused. */
function graphqlErrors(o: Observation): boolean {
  if (o.response.status === null) return false;
  const json = readJson(body(o));
  return !!json && object(json.value) && Array.isArray(json.value.errors);
}

/** The schema, or the outcome when the endpoint would not describe itself. */
function described(bundle: CaptureBundle, id: CatalogId) {
  const found = introspection(bundle);
  if (found.kind === 'schema') return found;
  const answered = found.reads.filter((o) => o.response.status !== null);
  // GraphQL refusing for sign-in (401 or 403 with its errors array): the
  // scan never signs in, and agents cannot read the schema either.
  const gated = answered.filter(
    (o) => [401, 403].includes(o.response.status ?? 0) && graphqlErrors(o),
  );
  if (gated.length)
    return {
      done: judged(
        id,
        REFUSED_FAILS.has(id) ? FAILED : NOT_APPLICABLE,
        'graphql.introspection_auth_gated',
        gated,
      ),
    } as const;
  // An errors array otherwise: introspection is turned off
  // ("errors_array"). JSON without one (a REST-shaped 403) is
  // not GraphQL's answer. Neither shows a schema: not applicable, as the
  // method has both.
  if (answered.length)
    return {
      done: judged(
        id,
        NOT_APPLICABLE,
        answered.some(graphqlErrors)
          ? 'graphql.introspection_disabled'
          : 'graphql.no_endpoint',
        answered,
      ),
    } as const;
  return {
    done: judged(id, COULDNT_CHECK, 'collection.not_observed', found.reads),
  } as const;
}

function named(type: TypeRef | null | undefined): string | null {
  let t = type;
  while (t && !t.name) t = t.ofType;
  return t?.name ?? null;
}

function fieldsOf(type: Json): Json[] {
  const fields: unknown[] = Array.isArray(type.fields) ? type.fields : [];
  const inputs: unknown[] = Array.isArray(type.inputFields)
    ? type.inputFields
    : [];
  return [...fields, ...inputs].filter(object);
}

export const graphqlErrorTypeDefinition: Check = ({ bundle }) => {
  const found = described(bundle, 'graphql-error-type-definition');
  if ('done' in found) return found.done;
  const errorTypes = new Set(
    found.types
      .filter(
        (t) =>
          typeof t.name === 'string' &&
          !t.name.startsWith('__') &&
          t.name.includes('Error'),
      )
      .map((t) => String(t.name)),
  );
  // Wired into a payload: some other type has a field of an error type, or
  // a Relay-style userErrors field.
  const wired = [
    ...new Set(
      found.types.flatMap((t) =>
        fieldsOf(t)
          .filter(
            (f) =>
              f.name === 'userErrors' ||
              errorTypes.has(named(f.type as TypeRef) ?? ''),
          )
          .map((f) =>
            f.name === 'userErrors'
              ? `${String(t.name)}.userErrors`
              : (named(f.type as TypeRef) ?? ''),
          ),
      ),
    ),
  ].sort();
  // Apollo's extensions.code lives in an answer's errors, not the schema:
  // the introspection answer itself is the one the scan has.
  const json = readJson(body(found.file));
  const coded =
    !!json &&
    object(json.value) &&
    Array.isArray(json.value.errors) &&
    json.value.errors.some(
      (e) =>
        object(e) &&
        object(e.extensions) &&
        typeof e.extensions.code === 'string',
    );
  const typed = wired.length > 0 || coded;
  return judged(
    'graphql-error-type-definition',
    typed ? PASSED : FAILED,
    typed ? 'graphql.typed_errors' : 'graphql.no_typed_errors',
    [found.file],
    {
      details: {
        types: wired.length ? wired.slice(0, 3).join(', ') : 'extensions.code',
      },
    },
  );
};

export const graphqlVersioningPolicy: Check = ({ bundle }) => {
  const found = described(bundle, 'graphql-versioning-policy');
  if ('done' in found) return found.done;
  const deprecated = found.types.some(
    (t) =>
      fieldsOf(t).some((f) => f.isDeprecated === true) ||
      (Array.isArray(t.enumValues) &&
        t.enumValues.some((v) => object(v) && v.isDeprecated === true)),
  );
  return judged(
    'graphql-versioning-policy',
    deprecated ? PASSED : FAILED,
    deprecated ? 'graphql.deprecations' : 'graphql.no_deprecations',
    [found.file],
  );
};

/** Arguments of every field: what a query can be called with. */
function argumentNames(type: Json): Set<string>[] {
  return (Array.isArray(type.fields) ? (type.fields as unknown[]) : [])
    .filter(object)
    .map(
      (f) =>
        new Set(
          (Array.isArray(f.args) ? (f.args as unknown[]) : [])
            .filter(object)
            .map((a) => String(a.name)),
        ),
    );
}

export const graphqlPaginationPattern: Check = ({ bundle }) => {
  const found = described(bundle, 'graphql-pagination-pattern');
  if ('done' in found) return found.done;
  const pageInfo = found.types.some((t) => t.name === 'PageInfo');
  const connections = found.types.filter(
    (t) => typeof t.name === 'string' && t.name.endsWith('Connection'),
  ).length;
  // Relay's Connection and PageInfo, or a field paged with its arguments:
  // first and after, or last and before.
  const paged = found.types.some((t) =>
    argumentNames(t).some(
      (args) =>
        (args.has('first') && args.has('after')) ||
        (args.has('last') && args.has('before')),
    ),
  );
  const relay = pageInfo && connections > 0;
  return judged(
    'graphql-pagination-pattern',
    relay || paged ? PASSED : FAILED,
    relay
      ? 'graphql.relay'
      : paged
        ? 'graphql.paged_arguments'
        : 'graphql.no_relay',
    [found.file],
    { details: { connections } },
  );
};

/**
 * The names a GraphQL mutation carries an idempotency key under, as the
 * method names them; Relay's clientMutationId does not count.
 */
const IDEMPOTENCY_NAMES = new Set(['idempotencykey', 'requestid']);
const idempotencyName = (name: unknown) =>
  typeof name === 'string' &&
  IDEMPOTENCY_NAMES.has(name.toLowerCase().replace(/[-_]/gu, ''));

/**
 * A mutation with an idempotency key: an argument of a mutation field, or a
 * field of an input object (mutations take their input that way).
 */
export function graphqlIdempotency(
  bundle: CaptureBundle,
): { file: Observation; field: string } | null {
  const found = introspection(bundle);
  if (found.kind !== 'schema') return null;
  const mutationName = object(found.schema.mutationType)
    ? found.schema.mutationType.name
    : null;
  const mutation = found.types.find((t) => t.name === mutationName);
  for (const f of mutation && Array.isArray(mutation.fields)
    ? (mutation.fields as unknown[]).filter(object)
    : [])
    for (const a of Array.isArray(f.args) ? (f.args as unknown[]) : [])
      if (object(a) && idempotencyName(a.name))
        return {
          file: found.file,
          field: `${String(mutationName)}.${String(f.name)}(${String(a.name)})`,
        };
  for (const t of found.types)
    if (t.kind === 'INPUT_OBJECT')
      for (const f of fieldsOf(t))
        if (idempotencyName(f.name))
          return {
            file: found.file,
            field: `${String(t.name)}.${String(f.name)}`,
          };
  return null;
}

/** Described types and fields, as a share, that earn the bonus. */
export const SCHEMA_DESCRIBED_SHARE = 0.8;
const BUILT_IN_SCALARS = new Set(['String', 'Int', 'Float', 'Boolean', 'ID']);

function describedShare(items: readonly Json[]): number {
  const described = items.filter(
    (i) => typeof i.description === 'string' && i.description.trim() !== '',
  ).length;
  return items.length ? described / items.length : 0;
}

export const graphqlSchemaCompleteness: Check = ({ bundle }) => {
  const found = described(bundle, 'graphql-schema-completeness');
  if ('done' in found) return found.done;
  // The schema's own types (not introspection's, not the built-in scalars)
  // and their fields. The method's figure is the mean of the two shares,
  // which matches its published verdicts (types 66% and fields 91% give 79%).
  const types = found.types.filter(
    (t) =>
      typeof t.name === 'string' &&
      !t.name.startsWith('__') &&
      !BUILT_IN_SCALARS.has(t.name),
  );
  const fields = types.flatMap((t) =>
    (Array.isArray(t.fields) ? (t.fields as unknown[]) : []).filter(object),
  );
  const share = (describedShare(types) + describedShare(fields)) / 2;
  const percent = Math.round(share * 100);
  // A bonus: below the share it earns nothing and costs nothing.
  return judged(
    'graphql-schema-completeness',
    share >= SCHEMA_DESCRIBED_SHARE ? PASSED : NOT_APPLICABLE,
    share >= SCHEMA_DESCRIBED_SHARE
      ? 'graphql.described'
      : 'graphql.underdescribed',
    [found.file],
    { details: { percent } },
  );
};

export const graphqlAsyncJobPattern: Check = ({ bundle }) => {
  const found = described(bundle, 'graphql-async-job-pattern');
  if ('done' in found) return found.done;
  // Job or Task types with a status field, as the method names them.
  const job = found.types.find(
    (t) =>
      typeof t.name === 'string' &&
      /(?:Job|Task)$/u.test(t.name) &&
      fieldsOf(t).some((f) => f.name === 'status'),
  );
  // Or progress updates by subscription: a subscription field that names
  // progress, or returns a Job or Task type.
  const subscriptionName = object(found.schema.subscriptionType)
    ? found.schema.subscriptionType.name
    : null;
  const subscription = found.types.find((t) => t.name === subscriptionName);
  const progress = subscription
    ? fieldsOf(subscription).find(
        (f) =>
          (typeof f.name === 'string' && /progress/iu.test(f.name)) ||
          /(?:Job|Task)$/u.test(named(f.type as TypeRef) ?? ''),
      )
    : undefined;
  const signal = job
    ? String(job.name)
    : progress
      ? `${String(subscriptionName)}.${String(progress.name)}`
      : '';
  return judged(
    'graphql-async-job-pattern',
    signal ? PASSED : FAILED,
    signal ? 'graphql.job_pattern' : 'graphql.no_job_pattern',
    [found.file],
    { details: { type: signal } },
  );
};

export const graphqlChecks: Partial<Record<CatalogId, Check>> = {
  'graphql-async-job-pattern': graphqlAsyncJobPattern,
  'graphql-schema-completeness': graphqlSchemaCompleteness,
  'graphql-error-type-definition': graphqlErrorTypeDefinition,
  'graphql-versioning-policy': graphqlVersioningPolicy,
  'graphql-pagination-pattern': graphqlPaginationPattern,
};
