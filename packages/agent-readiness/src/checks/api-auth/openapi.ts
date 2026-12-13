import { Ajv2020 } from 'ajv/dist/2020.js';
import AjvDraft4 from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import type { ValidateFunction } from 'ajv';
import type {
  Observation,
  CaptureBundle,
  Assertion,
} from '@agentrail/readiness-contracts';
import swagger from '../../specifications/api-auth/swagger-2.json' with { type: 'json' };
import v30 from '../../specifications/api-auth/openapi-3.0.json' with { type: 'json' };
import v31 from '../../specifications/api-auth/openapi-3.1-schema.json' with { type: 'json' };
import d31 from '../../specifications/api-auth/openapi-3.1-dialect.json' with { type: 'json' };
import m31 from '../../specifications/api-auth/openapi-3.1-meta.json' with { type: 'json' };
import v32 from '../../specifications/api-auth/openapi-3.2-schema.json' with { type: 'json' };
import d32 from '../../specifications/api-auth/openapi-3.2-dialect.json' with { type: 'json' };
import m32 from '../../specifications/api-auth/openapi-3.2-meta.json' with { type: 'json' };
import { decodeComponent } from '../foundations/http.js';
import { declaredOpenApi, document, object, result } from './metadata.js';

import {
  childContext,
  referenceContext,
  modernSchema,
  openapiVersion,
  schemaDialect,
  type OpenapiContext,
} from './openapi-context.js';

// Only immutable, vendored meta-schemas are compiled. Captured documents are
// validation DATA, never registered schemas or executable remote loaders.
// agentrail-oas-static-slots-v1: Ajv cannot implement the schema-base's cross-
// resource dynamic scope. Bind ONLY the official document's Schema Object
// slots to its pinned dialect. No captured $dynamicRef is rewritten.
function bindSlots(value: unknown, dialect: string): unknown {
  if (Array.isArray(value)) return value.map((v) => bindSlots(v, dialect));
  if (!object(value)) return value;
  if (Object.keys(value).length === 1 && value.$dynamicRef === '#meta')
    return { $ref: dialect, agentrailSchemaDialect: dialect };
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, bindSlots(v, dialect)]),
  );
}
function validators(): ReadonlyMap<string, ValidateFunction> {
  const old = new AjvDraft4.default({ strict: false, validateFormats: true });
  addFormats.default(old);
  const modern = new Ajv2020({ strict: false, validateFormats: true });
  addFormats.default(modern);
  modern.addFormat('iri', {
    type: 'string',
    validate: (value: string) => URL.canParse(value),
  });
  modern.addFormat('media-range', /^[^\s/]+\/[^\s;]+(?:\s*;.*)?$/);
  modern.addKeyword({
    keyword: 'agentrailSchemaDialect',
    schemaType: 'string',
    validate: (dialect: string, value: unknown) =>
      schemaDialect(value, dialect),
  });
  for (const schema of [m31, d31, m32, d32]) modern.addSchema(schema);
  return new Map([
    ['2.0', old.compile(swagger)],
    ['3.0', old.compile(v30)],
    ['3.1', modern.compile(bindSlots(v31, d31.$id) as object)],
    ['3.2', modern.compile(bindSlots(v32, d32.$id) as object)],
  ]);
}
const pinnedValidators = validators();
export interface ReferenceEdge {
  url: string;
  sourceObservationId: string;
  contextUrl: string;
}
export interface ReferenceInspection {
  value: unknown;
  reason: string | null;
  urls: string[];
  edges: ReferenceEdge[];
  evidence: Observation[];
}
interface ReferenceDocument {
  value: unknown;
  observation: Observation;
}
/** The value a `#/...` fragment points at, or undefined when it points nowhere. */
function pointer(value: unknown, fragment: string): unknown {
  if (!fragment) return value;
  for (const part of fragment.slice(2).split('/')) {
    const key = decodeComponent(part);
    if (key === null || /~(?![01])/u.test(key)) return undefined;
    const decoded = key.replaceAll('~1', '/').replaceAll('~0', '~');
    value =
      (object(value) || Array.isArray(value)) && Object.hasOwn(value, decoded)
        ? (value as Record<string, unknown>)[decoded]
        : undefined;
  }
  return value;
}
export function inspectReferences(
  value: unknown,
  o: Observation,
  bundle?: Pick<CaptureBundle, 'observations'>,
): ReferenceInspection {
  const version = openapiVersion(value);
  if (!version)
    return {
      value,
      reason: 'openapi.reference_context_unsupported',
      urls: [],
      edges: [],
      evidence: [],
    };
  const selectedVersion = version;
  let reason: string | null = null,
    nodes = 0;
  const edges = new Map<string, ReferenceEdge>(),
    urls = new Set<string>(),
    evidence = new Map<string, Observation>();
  const documents = new Map<string, ReferenceDocument>([
    [o.finalUrl, { value, observation: o }],
  ]);
  function issue(next: string) {
    if (!reason || next.includes('invalid')) reason = next;
  }
  function load(url: string): ReferenceDocument | undefined {
    const cached = documents.get(url);
    if (cached) return cached;
    const captured = bundle?.observations.find(
      (x) => x.finalUrl === url || x.requestedUrl === url,
    );
    if (!captured) {
      issue('openapi.reference_unobserved');
      return;
    }
    const parsed = document(captured, true);
    if (parsed.reason) {
      issue(parsed.reason);
      return;
    }
    const doc = { value: parsed.value, observation: captured };
    evidence.set(captured.id, captured);
    documents.set(url, doc);
    documents.set(captured.finalUrl, doc);
    return doc;
  }
  function resolve(
    ref: string,
    source: Observation,
    context: OpenapiContext,
    path: Set<string>,
    depth: number,
  ): unknown {
    if (!URL.canParse(ref, source.finalUrl)) {
      issue('openapi.invalid_reference');
      return undefined;
    }
    const target = new URL(ref, source.finalUrl);
    const fragment = target.hash;
    target.hash = '';
    const url = target.href;
    if (!['http:', 'https:'].includes(target.protocol)) {
      issue('openapi.reference_unsupported');
      return undefined;
    }
    if (url !== source.finalUrl) {
      urls.add(url);
      edges.set(JSON.stringify([source.id, url]), {
        url,
        sourceObservationId: source.id,
        contextUrl: source.finalUrl,
      });
    }
    const key = JSON.stringify([url, fragment, context]);
    if (path.has(key)) return { $ref: ref };
    const doc = load(url);
    if (!doc) return undefined;
    if (fragment && !fragment.startsWith('#/')) {
      issue('openapi.reference_anchor_unsupported');
      return undefined;
    }
    const targetValue = pointer(doc.value, fragment);
    if (targetValue === undefined) {
      issue('openapi.invalid_reference');
      return undefined;
    }
    const next = new Set(path);
    next.add(key);
    return expand(targetValue, context, doc.observation, next, depth + 1);
  }
  function children(
    v: Record<string, unknown>,
    context: OpenapiContext,
    source: Observation,
    path: Set<string>,
    depth: number,
  ): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(v)
        .filter(([key]) => key !== '$ref')
        .map(([key, child]) => [
          key,
          expand(
            child,
            childContext(context, key, selectedVersion),
            source,
            path,
            depth + 1,
          ),
        ]),
    );
  }
  function referenced(
    v: Record<string, unknown>,
    context: OpenapiContext,
    source: Observation,
    path: Set<string>,
    depth: number,
  ): unknown {
    const siblings =
      context === 'path-item' ||
      (context === 'schema' && modernSchema(selectedVersion))
        ? children(v, context, source, path, depth)
        : null;
    const target = resolve(String(v.$ref), source, context, path, depth);
    if (target === undefined)
      return siblings ? { ...siblings, $ref: v.$ref } : v;
    if (context === 'schema' && siblings && Object.keys(siblings).length)
      return { allOf: [target, siblings] };
    if (context === 'path-item' && siblings && object(target)) {
      if (Object.keys(siblings).some((key) => Object.hasOwn(target, key)))
        issue('openapi.path_item_overlap_unsupported');
      return { ...target, ...siblings };
    }
    return target;
  }
  function expand(
    v: unknown,
    context: OpenapiContext,
    source: Observation,
    path: Set<string>,
    depth: number,
  ): unknown {
    if (context === 'literal') return v;
    if (++nodes > 50000 || depth > 64) {
      issue('openapi.reference_limit');
      return v;
    }
    if (context.startsWith('array:'))
      return Array.isArray(v)
        ? v.map((child) =>
            expand(
              child,
              childContext(context, '', selectedVersion),
              source,
              path,
              depth + 1,
            ),
          )
        : v;
    if (!object(v)) return v;
    if (
      context === 'schema' &&
      [
        '$id',
        '$anchor',
        '$dynamicAnchor',
        '$dynamicRef',
        '$recursiveAnchor',
        '$recursiveRef',
      ].some((key) => v[key] !== undefined)
    ) {
      issue('openapi.reference_dialect_unsupported');
      return v;
    }
    if (
      referenceContext(context, selectedVersion) &&
      typeof v.$ref === 'string'
    )
      return referenced(v, context, source, path, depth);
    // In maps every key is a name, including '$ref', 'default', and 'x-*'.
    return Object.fromEntries(
      Object.entries(v).map(([key, child]) => [
        key,
        expand(
          child,
          childContext(context, key, selectedVersion),
          source,
          path,
          depth + 1,
        ),
      ]),
    );
  }
  const expanded = expand(value, 'document', o, new Set(), 0);
  return {
    value: expanded,
    reason,
    urls: [...urls],
    edges: [...edges.values()],
    evidence: [...evidence.values()],
  };
}
export function inspectOpenapi(
  o: Observation,
  bundle: CaptureBundle,
): Assertion[] {
  const parsed = document(o, true);
  let shape = parsed.reason;
  const d = parsed.value;
  const version = object(d) ? (d.swagger ?? d.openapi) : undefined;
  const minor =
    typeof version === 'string' && /^(?:2\.0|3\.[012]\.\d+)$/.test(version)
      ? version === '2.0'
        ? version
        : version.slice(0, 3)
      : '';
  const validator = pinnedValidators.get(minor);
  if (!shape) {
    if (!object(d)) shape = 'openapi.invalid_document';
    // A service-desc link can lead to another kind of description (an
    // agents.json, a webmcp.json): not an OpenAPI document to judge, unless
    // it was said to be one.
    else if (!('swagger' in d) && !('openapi' in d))
      shape = declaredOpenApi(o)
        ? 'openapi.invalid_document'
        : 'metadata.absent';
    else if (!validator) shape = 'openapi.version_unsupported';
    else if (
      d.jsonSchemaDialect !== undefined &&
      d.jsonSchemaDialect !== (minor === '3.1' ? d31.$id : d32.$id)
    )
      shape = 'openapi.dialect_unsupported';
    else if (!validator(d))
      shape = validator.errors?.some(
        (e) => e.keyword === 'agentrailSchemaDialect',
      )
        ? 'openapi.dialect_unsupported'
        : 'openapi.invalid_document';
  }
  const refs = shape
    ? { reason: shape, value: d, evidence: [] }
    : inspectReferences(d, o, bundle);
  if (!shape && !refs.reason && validator && !validator(refs.value))
    shape = validator.errors?.some(
      (e) => e.keyword === 'agentrailSchemaDialect',
    )
      ? 'openapi.dialect_unsupported'
      : 'openapi.invalid_reference_target';
  const a = result('required-references', refs.reason, o);
  return [
    result('document-schema', shape, o),
    { ...a, evidenceIds: [o.id, ...refs.evidence.map((e) => e.id)] },
  ];
}
