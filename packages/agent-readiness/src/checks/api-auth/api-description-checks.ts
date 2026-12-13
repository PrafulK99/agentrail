import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import { catalogById, type CatalogId } from '../../catalog.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import {
  body,
  readJson,
  successful,
  unavailable,
} from '../foundations/http.js';
import { landedOrigin } from '../foundations/site-file-checks.js';
import { parseDocument } from '../foundations/document-structure.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  judged,
  unanswered,
  wellKnownFile,
  warning,
} from '../outcomes.js';
import { graphqlIdempotency } from './graphql-checks.js';
import { document, metadata, object, strings } from './metadata.js';

type Json = Record<string, unknown>;
const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'patch',
  'options',
  'head',
  'trace',
];

/** The API description the scan read whole: the first OpenAPI or Swagger root. */
export function apiDescription(bundle: Pick<CaptureBundle, 'observations'>) {
  const reads = bundle.observations.filter(
    (o) => metadata(o)?.operation === 'api.description',
  );
  for (const o of reads) {
    if (!successful(o)) continue;
    const d = document(o, true);
    if (
      !d.reason &&
      object(d.value) &&
      ('openapi' in d.value || 'swagger' in d.value)
    )
      return { kind: 'found' as const, file: o, doc: d.value };
  }
  const unread = reads.find(
    (o) => o.state !== 'missing' && unavailable(o) !== null,
  );
  return unread
    ? {
        kind: 'unread' as const,
        file: unread,
        cause: unavailable(unread) ?? '',
      }
    : { kind: 'none' as const, reads };
}

/** A local reference resolved within the description; others stay as they are. */
export function resolve(
  doc: Json,
  node: unknown,
  seen = new Set<string>(),
): unknown {
  if (!object(node) || typeof node.$ref !== 'string') return node;
  const ref = node.$ref;
  if (!ref.startsWith('#/') || seen.has(ref)) return node;
  seen.add(ref);
  let target: unknown = doc;
  for (const part of ref.slice(2).split('/'))
    target = object(target)
      ? target[part.replaceAll('~1', '/').replaceAll('~0', '~')]
      : undefined;
  return target === undefined ? node : resolve(doc, target, seen);
}

export interface Operation {
  readonly path: string;
  readonly method: string;
  readonly op: Json;
}

export function operations(doc: Json): Operation[] {
  const paths = object(doc.paths) ? doc.paths : {};
  return Object.entries(paths).flatMap(([path, item]) => {
    const resolved = resolve(doc, item);
    return object(resolved)
      ? METHODS.flatMap((method) => {
          const op = resolved[method];
          return object(op) ? [{ path, method, op }] : [];
        })
      : [];
  });
}

/** Each response of an operation, by status, resolved. */
function responses(doc: Json, op: Json): [string, Json][] {
  const all = object(op.responses) ? op.responses : {};
  return Object.entries(all).flatMap(([status, r]) => {
    const resolved = resolve(doc, r);
    return object(resolved) ? [[status, resolved] as [string, Json]] : [];
  });
}

/** The media types and schemas a response (OpenAPI 3) or Swagger 2 response carries. */
function contents(response: Json): [string, unknown][] {
  if (object(response.content))
    return Object.entries(response.content).map(([type, media]) => [
      type,
      object(media) ? media.schema : undefined,
    ]);
  return response.schema !== undefined
    ? [['application/json', response.schema]]
    : [];
}

/** The description, or the outcome when the scan found none to read. */
function described(bundle: CaptureBundle, id: CatalogId) {
  const found = apiDescription(bundle);
  if (found.kind === 'found') return found;
  if (found.kind === 'unread')
    return {
      done: judged(id, COULDNT_CHECK, 'collection.unreadable', [found.file], {
        details: { cause: found.cause },
      }),
    } as const;
  if (!found.reads.length)
    return {
      done: judged(
        id,
        COULDNT_CHECK,
        'collection.not_observed',
        [],
        unanswered(bundle, '/openapi.json'),
      ),
    } as const;
  return { done: judged(id, FAILED, 'openapi.none', found.reads) } as const;
}

/**
 * An API description the scan read whole but could not parse: an answered
 * read whose body names itself OpenAPI or Swagger at its top level (a JSON
 * `"openapi":` key, a YAML `openapi:` line) yet does not parse. A site's
 * fallback web page answering the address is not one. The method warns on
 * such a spec ("found but failed to parse") rather than failing it.
 */
function unparsedDescription(bundle: CaptureBundle): Observation | null {
  const found = apiDescription(bundle);
  if (found.kind !== 'none') return null;
  return (
    found.reads.find((o) => {
      if (!successful(o) || !document(o, true).reason) return false;
      const text = body(o);
      return (
        /(?:^|[{,]\s*)["']?(?:openapi|swagger)["']?\s*:/mu.test(text) &&
        !parseDocument(text, o.finalUrl).htmlDocument
      );
    }) ?? null
  );
}

/** The share of `part` in `whole`, 0 for none. */
const share = (part: number, whole: number) => (whole ? part / whole : 0);

/** Methods that only read: a spec with nothing else has nothing to retry or wait on. */
const READ_METHODS = new Set(['get', 'head', 'options', 'trace']);
const readOnly = (doc: Json) =>
  operations(doc).every(({ method }) => READ_METHODS.has(method));

export const openapiSpec: Check = ({ bundle }) => {
  const found = described(bundle, 'openapi-spec');
  if ('done' in found) return found.done;
  const version = String(found.doc.openapi ?? found.doc.swagger);
  return judged('openapi-spec', PASSED, 'openapi.found', [found.file], {
    details: { url: found.file.finalUrl, version },
  });
};

/** The component schemas whose names say they describe an error. */
function errorSchemas(doc: Json): Set<string> {
  const components =
    object(doc.components) && object(doc.components.schemas)
      ? doc.components.schemas
      : object(doc.definitions)
        ? doc.definitions
        : {};
  return new Set(
    Object.keys(components)
      .filter((name) => /error|problem/iu.test(name))
      .flatMap((name) => [
        `#/components/schemas/${name}`,
        `#/definitions/${name}`,
      ]),
  );
}

/** The component references a schema makes, through allOf, oneOf and anyOf. */
function references(schema: unknown): string[] {
  if (!object(schema)) return [];
  if (typeof schema.$ref === 'string') return [schema.$ref];
  return ['allOf', 'oneOf', 'anyOf'].flatMap((k) =>
    Array.isArray(schema[k])
      ? (schema[k] as unknown[]).flatMap(references)
      : [],
  );
}

export const apiErrorModel: Check = ({ bundle }) => {
  const found = described(bundle, 'api-error-model');
  if ('done' in found) return found.done;
  const named = errorSchemas(found.doc);
  const refs = operations(found.doc).flatMap(({ op }) =>
    responses(found.doc, op)
      .filter(([status]) => /^[45]/u.test(status))
      .flatMap(([, r]) =>
        contents(r).flatMap(([type, schema]) =>
          type === 'application/problem+json'
            ? ['application/problem+json']
            : references(schema),
        ),
      ),
  );
  const typed = refs.some(
    (ref) => ref === 'application/problem+json' || named.has(ref),
  );
  // An error schema that no error response uses, or error responses typed
  // with schemas that are not errors: half a model.
  const partial = !typed && (named.size > 0 || refs.length > 0);
  return judged(
    'api-error-model',
    typed ? PASSED : partial ? warning(1) : FAILED,
    typed
      ? 'error_model.typed'
      : partial
        ? 'error_model.partial'
        : 'error_model.none',
    [found.file],
  );
};

export const apiSchemaAnalysis: Check = ({ bundle }) => {
  const id = 'api-schema-analysis';
  const unparsed = unparsedDescription(bundle);
  if (unparsed)
    return judged(id, warning(1), 'schema.unparsed', [unparsed], {
      details: { url: unparsed.finalUrl },
    });
  const found = described(bundle, id);
  if ('done' in found) return found.done;
  const ops = operations(found.doc);
  const named = ops.filter(({ op }) => typeof op.operationId === 'string');
  const documented = ops.filter(
    ({ op }) =>
      typeof op.description === 'string' || typeof op.summary === 'string',
  );
  // Scored on the two shares across the whole spec, as the method has it:
  // the check's points times their mean, to the nearest point. The
  // operation count is not scored.
  const points = catalogById.get(id)?.points ?? 0;
  const earned = Math.round(
    (points *
      (share(named.length, ops.length) +
        share(documented.length, ops.length))) /
      2,
  );
  return judged(
    id,
    earned >= points ? PASSED : earned > 0 ? warning(earned) : FAILED,
    earned >= points ? 'schema.self_describing' : 'schema.gaps',
    [found.file],
    {
      details: {
        operations: ops.length,
        named: named.length,
        documented: documented.length,
      },
    },
  );
};

/**
 * The typed share the method needs for full function-calling compatibility,
 * read from its published verdicts (no threshold is published): a site with
 * 71% of operations typed passed, one with 54% got a warning.
 */
export const FUNCTION_CALLING_TYPED_SHARE = 0.7;

/** Every parameter and the request body of an operation declare a schema. */
function typedInputs(doc: Json, path: Json, op: Json): boolean {
  const listed = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const parameters = [...listed(path.parameters), ...listed(op.parameters)].map(
    (p) => resolve(doc, p),
  );
  if (
    parameters.some(
      (p) =>
        !object(p) ||
        (p.schema === undefined &&
          p.content === undefined &&
          p.type === undefined),
    )
  )
    return false;
  const requestBody = resolve(doc, op.requestBody);
  if (requestBody === undefined) return true;
  return (
    object(requestBody) &&
    object(requestBody.content) &&
    Object.values(requestBody.content).some(
      (media) => object(media) && media.schema !== undefined,
    )
  );
}

export const functionCallingCompat: Check = ({ bundle }) => {
  const id = 'function-calling-compat';
  const unparsed = unparsedDescription(bundle);
  if (unparsed)
    return judged(id, warning(1), 'function_calling.unparsed', [unparsed], {
      details: { url: unparsed.finalUrl },
    });
  const found = described(bundle, id);
  if ('done' in found) return found.done;
  const paths = object(found.doc.paths) ? found.doc.paths : {};
  const ops = operations(found.doc);
  const named = ops.filter(({ op }) => typeof op.operationId === 'string');
  const typed = ops.filter(({ path, op }) => {
    const item = resolve(found.doc, paths[path]);
    return typedInputs(found.doc, object(item) ? item : {}, op);
  });
  const details = {
    operations: ops.length,
    named: named.length,
    typed: typed.length,
  };
  // Full: every operation has an operationId and most declare typed inputs;
  // none of either fails (cloudflare.com's 0 of 4 and no parameter schemas).
  if (
    ops.length > 0 &&
    named.length === ops.length &&
    share(typed.length, ops.length) >= FUNCTION_CALLING_TYPED_SHARE
  )
    return judged(id, PASSED, 'function_calling.compatible', [found.file], {
      details,
    });
  if (!named.length && !typed.length)
    return judged(id, FAILED, 'function_calling.none', [found.file], {
      details,
    });
  return judged(id, warning(1), 'function_calling.partial', [found.file], {
    details,
  });
};

/**
 * A write the method looks for an Idempotency-Key on: POST, PUT or PATCH, or
 * a paid operation (marked by x-payment-info or a 402 response).
 */
function writeOperation(method: string, op: Json): boolean {
  return (
    ['post', 'put', 'patch'].includes(method) ||
    'x-payment-info' in op ||
    (object(op.responses) && '402' in op.responses)
  );
}

export const idempotencyKeySupport: Check = ({ bundle }) => {
  const id = 'idempotency-key-support';
  // A GraphQL mutation with an idempotencyKey or requestId counts too
  // (an `idempotencyKey` field on a mutation's input type).
  const graphql = graphqlIdempotency(bundle);
  const graphqlPass = () =>
    graphql
      ? judged(id, PASSED, 'idempotency.graphql', [graphql.file], {
          details: { path: graphql.field },
        })
      : null;
  const found = described(bundle, id);
  if ('done' in found) return graphqlPass() ?? found.done;
  const paths = object(found.doc.paths) ? found.doc.paths : {};
  const listed = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const write = operations(found.doc).find(({ path, method, op }) => {
    if (!writeOperation(method, op)) return false;
    const item = resolve(found.doc, paths[path]);
    return [
      ...listed(object(item) ? item.parameters : []),
      ...listed(op.parameters),
    ]
      .map((p) => resolve(found.doc, p))
      .some(
        (p) =>
          object(p) &&
          p.in === 'header' &&
          typeof p.name === 'string' &&
          p.name.toLowerCase() === 'idempotency-key',
      );
  });
  if (write)
    return judged(id, PASSED, 'idempotency.header', [found.file], {
      details: { path: `${write.method.toUpperCase()} ${write.path}` },
    });
  const viaGraphql = graphqlPass();
  if (viaGraphql) return viaGraphql;
  // A spec that only reads has nothing to retry safely: not applicable.
  if (readOnly(found.doc))
    return judged(id, NOT_APPLICABLE, 'idempotency.read_only', [found.file]);
  return judged(id, FAILED, 'idempotency.none', [found.file], {
    details: { path: '' },
  });
};

/**
 * Fields on a 202 body that name the job to follow: the method's job_id, and
 * a plain id (the method passes that pattern with no Location header on any
 * 202).
 */
const JOB_FIELDS = new Set(['id', 'job_id', 'jobid']);

/**
 * Property names of a resolved schema: its own, those its allOf, oneOf and
 * anyOf parts add, and those inside a `data` envelope, as the method reads
 * through both.
 */
function propertyNames(
  doc: Json,
  schema: unknown,
  seen = new Set<unknown>(),
): string[] {
  const resolved = resolve(doc, schema);
  if (!object(resolved) || seen.has(resolved)) return [];
  seen.add(resolved);
  const own = object(resolved.properties) ? resolved.properties : {};
  const parts = ['allOf', 'oneOf', 'anyOf'].flatMap((k) =>
    Array.isArray(resolved[k]) ? (resolved[k] as unknown[]) : [],
  );
  return [
    ...Object.keys(own).map((k) => k.toLowerCase()),
    ...parts.flatMap((part) => propertyNames(doc, part, seen)),
    ...('data' in own ? propertyNames(doc, own.data, seen) : []),
  ];
}

export const asyncJobPattern: Check = ({ bundle }) => {
  const id = 'async-job-pattern';
  const found = described(bundle, id);
  if ('done' in found) return found.done;
  const accepted = operations(found.doc).flatMap(({ path, op }) =>
    responses(found.doc, op)
      .filter(([status]) => status === '202')
      .map(([, r]) => ({ path, r })),
  );
  // Followable: the 202 says where to poll (Location) or names the job.
  const followable = accepted.find(
    ({ r }) =>
      (object(r.headers) &&
        Object.keys(r.headers).some((h) => h.toLowerCase() === 'location')) ||
      contents(r).some(([, schema]) =>
        propertyNames(found.doc, schema).some((n) => JOB_FIELDS.has(n)),
      ),
  );
  if (followable)
    return judged(id, PASSED, 'async.followable', [found.file], {
      details: { path: followable.path },
    });
  // A 202 with no polling signal, or beside a job collection, is partial.
  if (accepted.length)
    return judged(id, warning(1), 'async.untracked', [found.file], {
      details: { path: accepted[0]?.path ?? '' },
    });
  // A spec that only reads runs nothing long enough to need a 202.
  if (readOnly(found.doc))
    return judged(id, NOT_APPLICABLE, 'async.read_only', [found.file]);
  return judged(id, FAILED, 'async.none', [found.file], {
    details: { path: '' },
  });
};

/**
 * Typed response schemas, as a share of operations, at which "most"
 * operations declare them, read from the method's verdicts (no threshold is
 * published): a description at 70% passed, one at 0% failed.
 */
export const RESPONSE_SCHEMA_SHARE = 0.7;

/** An operation with a response that declares a schema, of any media type. */
function typedResponse(doc: Json, op: Json): boolean {
  return responses(doc, op).some(([, r]) =>
    contents(r).some(([, schema]) => schema !== undefined),
  );
}

/** The description, or not applicable when the scan read none (the method's "no OpenAPI spec"). */
function describedOrNotApplicable(bundle: CaptureBundle, id: CatalogId) {
  const found = apiDescription(bundle);
  if (found.kind === 'none' && found.reads.length)
    return {
      done: judged(id, NOT_APPLICABLE, 'openapi.none', found.reads),
    } as const;
  return described(bundle, id);
}

export const responseSchemaCoverage: Check = ({ bundle }) => {
  const id = 'response-schema-coverage';
  const found = describedOrNotApplicable(bundle, id);
  if ('done' in found) return found.done;
  const ops = operations(found.doc);
  const typed = ops.filter(({ op }) => typedResponse(found.doc, op)).length;
  const percent = Math.round(share(typed, ops.length) * 100);
  const details = { typed, operations: ops.length, percent };
  if (share(typed, ops.length) >= RESPONSE_SCHEMA_SHARE)
    return judged(id, PASSED, 'response_schema.most', [found.file], {
      details,
    });
  if (!typed)
    return judged(id, FAILED, 'response_schema.none', [found.file], {
      details,
    });
  return judged(id, warning(1), 'response_schema.some', [found.file], {
    details,
  });
};

/**
 * Pagination names, written without case, `_` or `-`: a cursor (`cursor`,
 * `next_cursor`, Stripe-style `starting_after` / `ending_before`, plain
 * `after` / `before`), or an offset or page (`offset`, `page`, `per_page`,
 * `page_size`, `page_token`: readiness.example.com's pageToken and pageSize were judged
 * page-based).
 */
const normalized = (name: string) => name.toLowerCase().replace(/[-_]/gu, '');
const cursorName = (name: string) =>
  normalized(name).includes('cursor') ||
  ['after', 'before', 'startingafter', 'endingbefore'].includes(
    normalized(name),
  );
const OFFSET_NAMES = new Set([
  'offset',
  'page',
  'perpage',
  'pagesize',
  'pagenumber',
  'pagetoken',
  'skip',
]);
const offsetName = (name: string) => OFFSET_NAMES.has(normalized(name));

export const paginationShape: Check = ({ bundle }) => {
  const id = 'pagination-shape';
  const found = describedOrNotApplicable(bundle, id);
  if ('done' in found) return found.done;
  const paths = object(found.doc.paths) ? found.doc.paths : {};
  const listed = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  // Query parameters, and the properties of every response schema.
  const names = operations(found.doc).flatMap(({ path, op }) => {
    const item = resolve(found.doc, paths[path]);
    const query = [
      ...listed(object(item) ? item.parameters : []),
      ...listed(op.parameters),
    ]
      .map((p) => resolve(found.doc, p))
      .flatMap((p) =>
        object(p) && p.in === 'query' && typeof p.name === 'string'
          ? [p.name]
          : [],
      );
    const fields = responses(found.doc, op).flatMap(([status, r]) =>
      /^2/u.test(status)
        ? contents(r).flatMap(([, schema]) => propertyNames(found.doc, schema))
        : [],
    );
    return [...query, ...fields];
  });
  const cursor = names.find(cursorName);
  if (cursor)
    return judged(id, PASSED, 'pagination.cursor', [found.file], {
      details: { field: cursor },
    });
  const offset = names.find(offsetName);
  if (offset)
    return judged(id, warning(1), 'pagination.offset', [found.file], {
      details: { field: offset },
    });
  return judged(id, FAILED, 'pagination.none', [found.file]);
};

/** A path or server versioned in its URL (/v1/), or a version header. */
function versioned(doc: Json): boolean {
  const servers = (Array.isArray(doc.servers) ? doc.servers : [])
    .filter(object)
    .flatMap((server) => (typeof server.url === 'string' ? [server.url] : []));
  const urls = [
    ...servers,
    ...(typeof doc.basePath === 'string' ? [doc.basePath] : []),
    ...Object.keys(object(doc.paths) ? doc.paths : {}),
  ];
  if (urls.some((u) => /\/v\d+(?:\.\d+)?(?:\/|$)/iu.test(u))) return true;
  return operations(doc).some(({ op }) =>
    (Array.isArray(op.parameters) ? op.parameters : [])
      .map((p) => resolve(doc, p))
      .some(
        (p) =>
          object(p) &&
          p.in === 'header' &&
          typeof p.name === 'string' &&
          /version/iu.test(p.name),
      ),
  );
}

/** Deprecation markers: deprecated: true anywhere, or a Sunset or Deprecation header. */
function deprecationMarked(doc: Json): boolean {
  const pending: unknown[] = [doc];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) pending.push(...(node as unknown[]));
    else if (object(node)) {
      if (node.deprecated === true) return true;
      for (const [key, value] of Object.entries(node)) {
        if (/^(?:sunset|deprecation)$/iu.test(key) && object(value))
          return true;
        pending.push(value);
      }
    }
  }
  return false;
}

export const apiVersioningPolicy: Check = ({ bundle }) => {
  const found = apiDescription(bundle);
  // A description the scan could not read is a read that failed.
  if (found.kind === 'unread')
    return judged(
      'api-versioning-policy',
      COULDNT_CHECK,
      'versioning.no_description',
      [found.file],
    );
  // Without an API description the method reads the docs for a policy in
  // prose; the words it looks for are not published, so it is not judged.
  if (found.kind !== 'found')
    return judged(
      'api-versioning-policy',
      COULDNT_CHECK,
      'method.unpublished',
      found.reads,
    );
  const version = versioned(found.doc);
  const marked = deprecationMarked(found.doc);
  return judged(
    'api-versioning-policy',
    version && marked
      ? PASSED
      : version
        ? warning(2)
        : marked
          ? warning(1)
          : FAILED,
    version && marked
      ? 'versioning.policy'
      : version
        ? 'versioning.no_deprecation'
        : marked
          ? 'versioning.no_versioning'
          : 'versioning.none',
    [found.file],
  );
};

/** A metadata document the scan read for an operation, answered and parsed. */
export function metadataDoc(bundle: CaptureBundle, operation: string) {
  return bundle.observations.flatMap((o) => {
    if (metadata(o)?.operation !== operation || !successful(o)) return [];
    // Read as JSON whatever type it was served as (readiness.example.com serves its OpenID
    // configuration as application/octet-stream; agents read it all the same).
    const json = readJson(body(o));
    return json && object(json.value) ? [{ file: o, doc: json.value }] : [];
  });
}

export const scopedPermissions: Check = ({ bundle }) => {
  const found = apiDescription(bundle);
  const schemes =
    found.kind === 'found'
      ? Object.values(
          object(found.doc.components) &&
            object(found.doc.components.securitySchemes)
            ? found.doc.components.securitySchemes
            : object(found.doc.securityDefinitions)
              ? found.doc.securityDefinitions
              : {},
        ).map((s) => resolve(found.doc, s))
      : [];
  const scoped = schemes.some(
    (s) =>
      object(s) &&
      ((object(s.flows) &&
        Object.values(s.flows).some(
          (f) =>
            object(f) && object(f.scopes) && Object.keys(f.scopes).length > 0,
        )) ||
        (object(s.scopes) && Object.keys(s.scopes).length > 0)),
  );
  const resource = metadataDoc(bundle, 'oauth.protected-resource').find(
    ({ doc }) =>
      strings(doc.scopes_supported) && doc.scopes_supported.length > 0,
  );
  if ((scoped && found.kind === 'found') || resource)
    return judged(
      'scoped-permissions',
      PASSED,
      'scopes.declared',
      [
        resource?.file ?? (found.kind === 'found' ? found.file : undefined),
      ].filter((o): o is Observation => o !== undefined),
    );
  if (found.kind === 'found' && schemes.length)
    return judged('scoped-permissions', warning(2), 'scopes.unnamed', [
      found.file,
    ]);
  const read = [
    ...(found.kind === 'found' || found.kind === 'unread'
      ? [found.file]
      : found.reads),
    ...bundle.observations.filter(
      (o) => metadata(o)?.operation === 'oauth.protected-resource',
    ),
  ];
  if (!read.length)
    return judged(
      'scoped-permissions',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/openapi.json'),
    );
  return judged('scoped-permissions', FAILED, 'scopes.none', read);
};

/**
 * Why the scan cannot say a metadata document is absent: it never read one
 * for this operation, or every read failed in a way `unavailable` names. Null
 * when it read an answer (a 404 among them) and the check can judge it.
 */
export function unreadMetadata(
  bundle: CaptureBundle,
  id: CatalogId,
  operation: string,
  path: string,
): CheckOutcome | null {
  const reads = bundle.observations.filter(
    (o) => metadata(o)?.operation === operation,
  );
  if (!reads.length)
    return judged(
      id,
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, path),
    );
  const answered = reads.filter(
    (o) => o.state === 'missing' || unavailable(o) === null,
  );
  const cause = unavailable(reads[0]);
  if (!answered.length && cause)
    return judged(id, COULDNT_CHECK, 'collection.unreadable', reads, {
      details: { cause },
    });
  return null;
}

export const oauthSupport: Check = ({ bundle }) => {
  const server = metadataDoc(bundle, 'oauth.authorization-server').find(
    ({ doc }) =>
      typeof doc.issuer === 'string' &&
      typeof doc.authorization_endpoint === 'string' &&
      typeof doc.token_endpoint === 'string',
  );
  if (server)
    return judged('oauth-support', PASSED, 'oauth.metadata', [server.file], {
      details: { url: server.file.requestedUrl },
    });
  // Only a metadata file that answered without a server says there is none.
  const unread = unreadMetadata(
    bundle,
    'oauth-support',
    'oauth.authorization-server',
    '/.well-known/openid-configuration',
  );
  if (unread) return unread;
  const reads = bundle.observations.filter(
    (o) => metadata(o)?.operation === 'oauth.authorization-server',
  );
  return judged('oauth-support', FAILED, 'oauth.none', reads);
};

export const oauthProtectedResource: Check = ({ bundle }) => {
  const found = metadataDoc(bundle, 'oauth.protected-resource');
  const complete = found.find(
    ({ doc }) =>
      typeof doc.resource === 'string' &&
      [
        'authorization_servers',
        'scopes_supported',
        'bearer_methods_supported',
      ].some((k) => strings(doc[k]) && doc[k].length > 0),
  );
  if (complete)
    return judged(
      'oauth-protected-resource',
      PASSED,
      'prm.found',
      [complete.file],
      {
        details: { url: complete.file.requestedUrl },
      },
    );
  const unread = unreadMetadata(
    bundle,
    'oauth-protected-resource',
    'oauth.protected-resource',
    '/.well-known/oauth-protected-resource',
  );
  if (unread) return unread;
  const read =
    found[0]?.file ??
    wellKnownFile(
      bundle,
      'oauth.protected-resource',
      '/.well-known/oauth-protected-resource',
    );
  return judged(
    'oauth-protected-resource',
    FAILED,
    found.length ? 'prm.incomplete' : 'prm.none',
    read ? [read] : [],
    read ? {} : unanswered(bundle, '/.well-known/oauth-protected-resource'),
  );
};

/** identity_types_supported values the auth.md specification defines (v0.6.0). */
const SPEC_IDENTITY_TYPES = new Set([
  'anonymous',
  'identity_assertion',
  'service_auth',
]);

/**
 * Whether agent_auth.skill points back at the site's /auth.md: same origin
 * and path, the path compared without case and a trailing slash, as the
 * method tolerates.
 */
function skillMatches(skill: unknown, authMd: string): boolean {
  if (typeof skill !== 'string' || !URL.canParse(skill)) return false;
  const a = new URL(skill);
  const b = new URL(authMd);
  const path = (u: URL) => u.pathname.replace(/\/+$/u, '').toLowerCase();
  return a.origin === b.origin && path(a) === path(b);
}

export const agentAuthDiscoveryMetadata: Check = ({ bundle }) => {
  const id = 'agent-auth-discovery-metadata';
  const resources = metadataDoc(bundle, 'oauth.protected-resource').filter(
    ({ doc }) => typeof doc.resource === 'string',
  );
  const servers = metadataDoc(bundle, 'oauth.authorization-server').filter(
    ({ doc }) => typeof doc.issuer === 'string',
  );
  if (!resources.length || !servers.length) {
    // Only the side that is absent may be unread: a missing protected
    // resource file fails whatever the authorization server reads did.
    const unread = !resources.length
      ? unreadMetadata(
          bundle,
          id,
          'oauth.protected-resource',
          '/.well-known/oauth-protected-resource',
        )
      : unreadMetadata(
          bundle,
          id,
          'oauth.authorization-server',
          '/.well-known/oauth-authorization-server',
        );
    if (unread) return unread;
    // Only protected resource metadata: the method's "only PRM present"
    // warning, its lowest tier.
    if (resources.length)
      return judged(
        id,
        warning(1),
        'agent_auth.only_resource',
        resources.map(({ file }) => file),
      );
    return judged(
      id,
      FAILED,
      'agent_auth.missing_metadata',
      servers.map(({ file }) => file),
      servers.length
        ? {}
        : unanswered(bundle, '/.well-known/oauth-protected-resource'),
    );
  }
  const linked = servers.find(({ doc }) =>
    resources.some(
      ({ doc: r }) =>
        strings(r.authorization_servers) &&
        r.authorization_servers.some(
          (issuer) =>
            issuer.replace(/\/$/u, '') ===
            String(doc.issuer).replace(/\/$/u, ''),
        ),
    ),
  );
  const agentAuth =
    linked && object(linked.doc.agent_auth) ? linked.doc.agent_auth : null;
  if (!linked || !agentAuth)
    return judged(
      id,
      warning(1),
      'agent_auth.no_block',
      [...resources, ...servers].map(({ file }) => file),
    );
  const evidence = [linked.file, ...resources.map(({ file }) => file)];
  const skill = typeof agentAuth.skill === 'string' ? agentAuth.skill : 'none';
  // identity_endpoint, or its pre-rename key register_uri (legacy).
  const endpoint =
    typeof agentAuth.identity_endpoint === 'string' ||
    typeof agentAuth.register_uri === 'string';
  const types = strings(agentAuth.identity_types_supported)
    ? agentAuth.identity_types_supported
    : [];
  const specTypes = types.filter((t) => SPEC_IDENTITY_TYPES.has(t));
  // Without an endpoint to register at, or any identity type, the block is
  // partial coverage: a lower tier.
  if (!endpoint || !types.length)
    return judged(id, warning(1), 'agent_auth.incomplete', evidence, {
      details: { skill },
    });
  // The one per-type block the specification requires: agents cross-check
  // identity_assertion.assertion_types_supported before minting an ID-JAG.
  const assertionBlock =
    !specTypes.includes('identity_assertion') ||
    (object(agentAuth.identity_assertion) &&
      strings(agentAuth.identity_assertion.assertion_types_supported) &&
      agentAuth.identity_assertion.assertion_types_supported.length > 0);
  const roundTrip = skillMatches(
    agentAuth.skill,
    landedOrigin(bundle) + '/auth.md',
  );
  if (specTypes.length && assertionBlock && roundTrip)
    return judged(id, PASSED, 'agent_auth.round_trip', evidence, {
      details: { skill },
    });
  return judged(id, warning(2), 'agent_auth.partial', evidence, {
    details: { skill },
  });
};

export const webBotAuthDirectory: Check = ({ bundle }) => {
  const file = wellKnownFile(
    bundle,
    'bot.directory',
    '/.well-known/http-message-signatures-directory',
  );
  if (!file)
    return judged(
      'web-bot-auth-directory',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/.well-known/http-message-signatures-directory'),
    );
  // A timeout, refusal or server error says nothing about the directory.
  const cause = unavailable(file);
  if (cause)
    return judged(
      'web-bot-auth-directory',
      COULDNT_CHECK,
      'collection.unreadable',
      [file],
      { details: { cause } },
    );
  if (!successful(file))
    return judged('web-bot-auth-directory', FAILED, 'bot_directory.none', [
      file,
    ]);
  let value: unknown;
  try {
    value = JSON.parse(body(file));
  } catch (error) {
    if (error instanceof SyntaxError)
      return judged('web-bot-auth-directory', FAILED, 'bot_directory.invalid', [
        file,
      ]);
    throw error;
  }
  // A directory with no keys array: the method's warning.
  if (!object(value) || !Array.isArray(value.keys))
    return judged(
      'web-bot-auth-directory',
      warning(1),
      'bot_directory.no_keys',
      [file],
    );
  const keys: unknown[] = value.keys;
  const ed25519 = keys.filter(
    (k) => object(k) && k.kty === 'OKP' && k.crv === 'Ed25519',
  );
  // Full credit needs kid and an nbf/exp lifetime on every key.
  const complete =
    keys.length > 0 &&
    keys.every(
      (k) =>
        object(k) &&
        k.kty === 'OKP' &&
        k.crv === 'Ed25519' &&
        typeof k.kid === 'string' &&
        typeof k.nbf === 'number' &&
        typeof k.exp === 'number',
    );
  if (complete)
    return judged(
      'web-bot-auth-directory',
      PASSED,
      'bot_directory.valid',
      [file],
      {
        details: { keys: keys.length },
      },
    );
  // Ed25519 keys, but not every one carries kid, nbf and exp: partial.
  if (ed25519.length)
    return judged(
      'web-bot-auth-directory',
      warning(1),
      'bot_directory.incomplete_keys',
      [file],
      { details: { keys: keys.length, ed25519: ed25519.length } },
    );
  return judged(
    'web-bot-auth-directory',
    FAILED,
    'bot_directory.invalid',
    [file],
    {
      details: { keys: keys.length },
    },
  );
};

export const apiDescriptionChecks: Partial<Record<CatalogId, Check>> = {
  'openapi-spec': openapiSpec,
  'api-error-model': apiErrorModel,
  'api-schema-analysis': apiSchemaAnalysis,
  'function-calling-compat': functionCallingCompat,
  'idempotency-key-support': idempotencyKeySupport,
  'async-job-pattern': asyncJobPattern,
  'api-versioning-policy': apiVersioningPolicy,
  'scoped-permissions': scopedPermissions,
  'oauth-support': oauthSupport,
  'oauth-protected-resource': oauthProtectedResource,
  'agent-auth-discovery-metadata': agentAuthDiscoveryMetadata,
  'web-bot-auth-directory': webBotAuthDirectory,
};

/**
 * Checks that were couldn't-check in unpublished.ts and now follow the
 * method's rule; for the lead to register (and drop from unpublished.ts).
 */
export const apiDescriptionAddedChecks: Partial<Record<CatalogId, Check>> = {
  'response-schema-coverage': responseSchemaCoverage,
  'pagination-shape': paginationShape,
};
