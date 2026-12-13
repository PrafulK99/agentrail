import { fromMarkdown } from 'mdast-util-from-markdown';
import { parsedOnce } from '../../domain/parse-once.js';
import type {
  Observation,
  CaptureBundle,
  Assertion,
} from '@agentrail/readiness-contracts';
import {
  assertion,
  body,
  decodeComponent,
  readJson,
  unavailable,
  successful,
} from '../foundations/http.js';
import {
  boundedTree,
  document,
  object,
  selected,
  metadata,
  result,
  httpsUrl,
} from './metadata.js';
export interface AuthExample {
  readonly field: string;
  readonly value: string;
}
const fields = [
  'resource',
  'issuer',
  'token_endpoint',
  'authorization_endpoint',
  'registration_endpoint',
  'revocation_endpoint',
  'resource_metadata',
  'grant_type',
];
export interface ParsedAuthMd {
  readonly examples: readonly AuthExample[];
  readonly complete: boolean;
  readonly headings: readonly string[];
}
export const parseAuthMd: (text: string) => ParsedAuthMd =
  parsedOnce(readAuthMd);
function readAuthMd(text: string): {
  examples: AuthExample[];
  complete: boolean;
  headings: string[];
} {
  if (text.length > 5242880)
    return { examples: [], complete: false, headings: [] };
  const tree = fromMarkdown(text);
  if (!boundedTree(tree))
    return { examples: [], complete: false, headings: [] };
  const examples: AuthExample[] = [],
    headings: string[] = [];
  let complete = true;
  function structured(v: unknown) {
    if (Array.isArray(v)) {
      v.forEach(structured);
      return;
    }
    if (!object(v)) return;
    for (const [field, value] of Object.entries(v)) {
      if (fields.includes(field) && typeof value === 'string') {
        if (/[<>${}]/.test(value)) {
          complete = false;
          continue;
        }
        if (field === 'grant_type' || httpsUrl(value))
          examples.push({ field, value });
        else complete = false;
      } else if (typeof value === 'object') structured(value);
    }
  }
  // A JSON example is read when it parses and is shallow enough to walk.
  function example(text: string) {
    const parsed = readJson(text);
    if (parsed && boundedTree(parsed.value)) structured(parsed.value);
    else complete = false;
  }
  function walk(node: unknown) {
    if (!object(node)) return;
    if (node.type === 'heading')
      headings.push(JSON.stringify(node.children).toLowerCase());
    if (node.type === 'html') complete = false;
    if (node.type === 'code' && typeof node.value === 'string') {
      if (node.lang === 'json') example(node.value);
      if (node.lang === 'http') {
        const json = node.value.indexOf('{');
        if (json >= 0) example(node.value.slice(json));
        const grant = /\bgrant_type=([^&\s]+)/.exec(node.value)?.[1];
        if (grant && !/[<>${}]/.test(grant)) {
          const value = decodeComponent(grant);
          if (value === null) complete = false;
          else examples.push({ field: 'grant_type', value });
          const request = /^POST\s+(\S+)\s+HTTP\/1\.[01]/m.exec(node.value);
          const host = /^Host:\s*(\S+)/im.exec(node.value)?.[1];
          const target = request?.[1];
          const url =
            target && URL.canParse(target)
              ? target
              : target?.startsWith('/') && host
                ? 'https://' + host + target
                : null;
          if (url && httpsUrl(url) && !/[<>${}]/.test(url))
            examples.push({ field: 'token_endpoint', value: url });
          else complete = false;
        }
      }
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  }
  walk(tree);
  return { examples, complete, headings };
}
/** An agent_auth endpoint auth.md's prose names, and the field it stands for. */
export interface AuthMdEndpoint {
  readonly field: string;
  readonly url: string;
}
/**
 * The method's prose-sourced revocation value: it may be RFC 7009's
 * revocation_endpoint or agent_auth's events_endpoint, so only an
 * authorization-server metadata read names the field.
 */
export const REVOCATION_SURFACE =
  'revocation surface (revocation_endpoint or events_endpoint)';
/** Inline endpoint literals, in either era's spelling, and what each is. */
const PROSE_FIELDS: Readonly<Record<string, string>> = {
  identity_endpoint: 'identity_endpoint',
  register_uri: 'identity_endpoint',
  claim_endpoint: 'claim_endpoint',
  claim_uri: 'claim_endpoint',
  events_endpoint: REVOCATION_SURFACE,
  revocation_uri: REVOCATION_SURFACE,
};
const INLINE_ENDPOINT =
  /\b(identity_endpoint|register_uri|claim_endpoint|claim_uri|events_endpoint|revocation_uri)\b["'`*]*\s*[:=]?\s*["'`]?(https?:\/\/[^\s"'`<>)\]]+)/gu;
/**
 * The example hosts docs write instead of a real one (api.service.com,
 * api.example.com, …), as the method filters them. RFC 2606's reserved
 * names and the method's own example.
 */
function placeholderHost(host: string): boolean {
  return (
    host === 'localhost' ||
    /(?:^|\.)(?:example\.(?:com|org|net)|service\.com)$/u.test(host) ||
    /\.(?:example|test|invalid|localhost)$/u.test(host)
  );
}
function endpointUrl(value: string): string | null {
  const url = value.replace(/[.,;:]+$/u, '');
  if (/[<>${}]/u.test(url) || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (!['https:', 'http:'].includes(parsed.protocol)) return null;
  return placeholderHost(parsed.hostname) ? null : parsed.href;
}
/**
 * The agent_auth endpoints auth.md's prose names, as the method mines them:
 * inline endpoint literals, and each fenced ```http block's POST, PUT, PATCH
 * or DELETE request classified by the heading it sits under (provision or
 * register: identity_endpoint; claim: claim_endpoint; revoke: the revocation
 * surface). The Markdown is read with mdast, the request line and Host header
 * with the two regular expressions HTTP/1.1's request format needs.
 */
export function authMdEndpoints(text: string): AuthMdEndpoint[] {
  if (text.length > 5242880) return [];
  const found = new Map<string, string>();
  const add = (field: string, value: string) => {
    const url = endpointUrl(value);
    if (url && !found.has(url)) found.set(url, field);
  };
  for (const match of text.matchAll(INLINE_ENDPOINT)) {
    const field = PROSE_FIELDS[match[1] ?? ''];
    if (field && match[2]) add(field, match[2]);
  }
  const tree = fromMarkdown(text);
  if (!boundedTree(tree))
    return [...found].map(([url, field]) => ({ field, url }));
  let heading = '';
  const plain = (node: unknown): string =>
    !object(node)
      ? ''
      : typeof node.value === 'string'
        ? node.value
        : Array.isArray(node.children)
          ? node.children.map(plain).join('')
          : '';
  // Document order: a heading names the section every block after it sits in.
  const walk = (node: unknown) => {
    if (!object(node)) return;
    if (node.type === 'heading') heading = plain(node).toLowerCase();
    if (
      node.type === 'code' &&
      node.lang === 'http' &&
      typeof node.value === 'string'
    )
      httpBlock(node.value);
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  const httpBlock = (value: string) => {
    const field = /provision|regist/u.test(heading)
      ? 'identity_endpoint'
      : /claim/u.test(heading)
        ? 'claim_endpoint'
        : /revo/u.test(heading)
          ? REVOCATION_SURFACE
          : null;
    const target = /^(?:POST|PUT|PATCH|DELETE)\s+(\S+)/mu.exec(value)?.[1];
    const host = /^Host:\s*(\S+)/imu.exec(value)?.[1];
    if (!field || !target) return;
    if (URL.canParse(target)) add(field, target);
    else if (target.startsWith('/') && host)
      add(field, `https://${host}${target}`);
  };
  walk(tree);
  return [...found].map(([url, field]) => ({ field, url }));
}
export function inspectAuthMd(o: Observation, b: CaptureBundle): Assertion[] {
  const reason =
    unavailable(o) ??
    (!successful(o)
      ? metadata(o)?.advertised
        ? 'auth_md.http_failure'
        : 'metadata.absent'
      : null);
  if (reason) return [result('metadata-consistency', reason, o)];
  const parsed = parseAuthMd(body(o));
  const authority = [
    ...selected(b, 'oauth.protected-resource'),
    ...selected(b, 'oauth.authorization-server'),
  ].filter((x) => x.surfaceIds.some((id) => o.surfaceIds.includes(id)));
  const records = authority.map((x) => ({ o: x, p: document(x) }));
  let compared = 0,
    conflict = false,
    ambiguous = false;
  const issuer = parsed.examples.find((e) => e.field === 'issuer')?.value;
  for (const example of parsed.examples) {
    const candidates = records.filter(
      (record) =>
        !record.p.reason &&
        object(record.p.value) &&
        (!issuer ||
          ['issuer', 'resource', 'resource_metadata'].includes(example.field) ||
          record.p.value.issuer === issuer),
    );
    const values = candidates.flatMap((record) => {
      if (!object(record.p.value)) return [];
      const value =
        record.p.value[
          example.field === 'grant_type'
            ? 'grant_types_supported'
            : example.field
        ];
      return value === undefined ? [] : [value];
    });
    if (
      !values.length ||
      new Set(values.map((v) => JSON.stringify(v))).size > 1
    ) {
      ambiguous = true;
      continue;
    }
    compared++;
    const value = values[0];
    if (
      Array.isArray(value)
        ? !value.includes(example.value)
        : value !== example.value
    )
      conflict = true;
  }
  return [
    assertion(
      'metadata-consistency',
      conflict
        ? 'fail'
        : !parsed.complete || ambiguous || !compared
          ? 'unverified'
          : 'pass',
      conflict
        ? 'auth_md.metadata_conflict'
        : !parsed.complete
          ? 'auth_md.examples_incomplete'
          : ambiguous || !compared
            ? 'auth_md.authority_unobserved'
            : 'auth_md.metadata_consistent',
      [o, ...authority],
    ),
  ];
}
export function authMdCoverage(o: Observation): Assertion {
  const issue = unavailable(o);
  if (issue) return result('prose-coverage', issue, o);
  // No auth.md was served, so there is no prose to read; an advertised one
  // that is missing already fails its consistency part.
  if (!successful(o)) return result('prose-coverage', 'metadata.absent', o);
  const p = parseAuthMd(body(o));
  return assertion(
    'prose-coverage',
    p.complete && p.headings.length ? 'pass' : 'unverified',
    'auth_md.heuristic_prose_coverage',
    [o],
  );
}
