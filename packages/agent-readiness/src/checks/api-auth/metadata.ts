import type {
  Observation,
  CaptureBundle,
  Assertion,
} from '@agentrail/readiness-contracts';
import { parseDocument as parseYaml, isMap, isScalar, visit } from 'yaml';
import {
  assertion,
  body,
  mediaType,
  readJson,
  successful,
  unavailable,
} from '../foundations/http.js';

export const metadataOperations = [
  'graphql.introspection',
  'api.catalog',
  'api.description',
  'api.schema-reference',
  'oauth.authorization-server',
  'oauth.protected-resource',
  'auth.instructions',
  'mcp.card',
  'mcp.runtime',
  'a2a.card',
  'agent.skill',
  'ard.manifest',
  'ard.reference',
  'commerce.ucp',
  'commerce.acp',
  // ACP's discovery file, /.well-known/acp.json.
  'commerce.acp-discovery',
  'commerce.reference',
  'bot.directory',
  'pap.discovery',
] as const;
export type MetadataOperation = (typeof metadataOperations)[number];
export interface MetadataProvenance {
  operation: MetadataOperation;
  sourceObservationId: string;
  contextUrl: string;
  expectedIdentifier: string | null;
  advertised: boolean;
  discoveryHint?: 'legacy-ai-catalog' | 'legacy-server-card';
  /** The media type the advertising link declared, as the site wrote it. */
  declaredType?: string;
}
/**
 * True when a document was said to be an OpenAPI (or Swagger) description:
 * by the media type it was served with, or by the type the link to it
 * declared.
 */
export function declaredOpenApi(o: Observation): boolean {
  return (
    /openapi|swagger/i.test(mediaType(o)) ||
    /openapi|swagger/i.test(metadata(o)?.declaredType ?? '')
  );
}
export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function metadata(o: Observation): MetadataProvenance | null {
  if (!object(o.payload) || !object(o.payload.metadata)) return null;
  const p = o.payload.metadata;
  if (
    !metadataOperations.includes(p.operation as MetadataOperation) ||
    typeof p.sourceObservationId !== 'string' ||
    typeof p.contextUrl !== 'string' ||
    !URL.canParse(p.contextUrl) ||
    (p.expectedIdentifier !== null &&
      typeof p.expectedIdentifier !== 'string') ||
    typeof p.advertised !== 'boolean'
  )
    return null;
  return p as unknown as MetadataProvenance;
}
export function selected(
  b: CaptureBundle,
  operation: MetadataOperation,
): Observation[] {
  return b.observations.filter((o) => metadata(o)?.operation === operation);
}
/**
 * A parsed document of any size, but no deeper than 64 levels (a deeper one
 * would overflow the recursive validators) and with no object reached twice.
 */
export function boundedTree(value: unknown): boolean {
  const queue: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  const seen = new Set<unknown>();
  while (queue.length) {
    const item = queue.pop();
    if (!item) break;
    if (item.depth > 64) return false;
    if (!item.value || typeof item.value !== 'object') continue;
    if (seen.has(item.value)) return false;
    seen.add(item.value);
    for (const child of Object.values(item.value))
      queue.push({ value: child, depth: item.depth + 1 });
  }
  return true;
}
export function document(
  o: Observation,
  yaml = false,
): { value: unknown; reason: string | null } {
  const issue = unavailable(o);
  if (issue) return { value: null, reason: issue };
  if (!successful(o))
    return {
      value: null,
      reason: metadata(o)?.advertised
        ? 'metadata.http_failure'
        : 'metadata.absent',
    };
  const text = body(o);
  // JSON, or any type built on it (RFC 6839's `+json` suffix): a standard
  // names its own (`application/ai-catalog+json` for an ARD catalog), and a
  // fixed list refused every one it had not heard of.
  const type = mediaType(o);
  if (!yaml && type !== 'application/json' && !type.endsWith('+json'))
    return { value: null, reason: 'metadata.invalid_media_type' };
  // JSON is YAML too, and its own parser reads it many times faster (an
  // 11 MB description: 75 ms against 1.9 s), so YAML is parsed as YAML only
  // when it is not JSON.
  const json = readJson(text);
  let value: unknown;
  if (json) value = json.value;
  else if (!yaml) return { value: null, reason: 'metadata.invalid_document' };
  else {
    const parsed = readYaml(text);
    if (!parsed) return { value: null, reason: 'metadata.invalid_document' };
    value = parsed.value;
  }
  return boundedTree(value)
    ? { value, reason: null }
    : { value: null, reason: 'metadata.parser_limit' };
}
/**
 * A YAML document as plain data, or null when it is not one this check reads:
 * a syntax error, a key that is not a string, a value JSON cannot hold, or an
 * alias (refused, so a document cannot multiply itself).
 */
function readYaml(text: string): { value: unknown } | null {
  const parsed = parseYaml(text, { schema: 'core', uniqueKeys: true });
  const invalidKeys: unknown[] = [];
  visit(parsed, {
    Node(_key, node) {
      if (isMap(node))
        for (const pair of node.items)
          if (!isScalar(pair.key) || typeof pair.key.value !== 'string')
            invalidKeys.push(pair.key);
    },
  });
  if (parsed.errors.length || parsed.warnings.length || invalidKeys.length)
    return null;
  let value: unknown;
  try {
    value = parsed.toJS({ maxAliasCount: 0 });
  } catch (error) {
    // The yaml library's words for an alias.
    if (error instanceof ReferenceError) return null;
    throw error;
  }
  const pending: unknown[] = [value];
  while (pending.length) {
    const node = pending.pop();
    if (
      (typeof node === 'number' && !Number.isFinite(node)) ||
      node === undefined ||
      typeof node === 'bigint'
    )
      return null;
    if (Array.isArray(node)) pending.push(...(node as unknown[]));
    else if (object(node)) pending.push(...Object.values(node));
  }
  return { value };
}
export function result(
  id: string,
  reason: string | null,
  o: Observation,
): Assertion {
  return assertion(
    id,
    !reason
      ? 'pass'
      : reason === 'metadata.absent'
        ? 'not_applicable'
        : /invalid|mismatch|conflict|http_failure/.test(reason)
          ? 'fail'
          : 'unverified',
    reason ?? 'metadata.valid',
    [o],
  );
}
export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}
export function httpsUrl(value: unknown, identifier = false): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const u = new URL(value);
  return (
    u.protocol === 'https:' &&
    !u.username &&
    !u.password &&
    !u.hash &&
    (!identifier || !u.search)
  );
}
export function wellKnown(
  identifier: string,
  operation: 'oauth.authorization-server' | 'oauth.protected-resource',
): string {
  const u = new URL(identifier);
  return (
    u.origin +
    '/.well-known/' +
    (operation === 'oauth.authorization-server'
      ? 'oauth-authorization-server'
      : 'oauth-protected-resource') +
    (u.pathname === '/' ? '' : u.pathname) +
    (operation === 'oauth.protected-resource' ? u.search : '')
  );
}
