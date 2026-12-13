import {
  hostPathKey,
  type EntityRef,
  type Finding,
  type ReadDocument,
} from '../candidate.js';
import type { ExactReader } from './index.js';
import {
  companyOwner,
  EMPTY_OUTPUT,
  isRecord,
  parseJsonDocument,
  parseYamlDocument,
  stringField,
  urlPath,
} from './parse.js';

const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

/** A description whose URL ends in `.yaml` or `.yml` is YAML, any other JSON. */
function parseDescription(document: ReadDocument): unknown {
  return /\.ya?ml$/i.test(urlPath(document.url) ?? '')
    ? parseYamlDocument('openapi', document.url, document.text)
    : parseJsonDocument('openapi', document.url, document.text);
}

const COMPONENT_PREFIX = '#/components/schemas/';
const RESPONSE_PREFIX = '#/components/responses/';
const DEFS_PREFIX = '#/$defs/';

type Json = unknown;

/**
 * An OpenAPI description. Each operation is read with its server and each success
 * response's JSON Schema, every component it references copied in as `$defs`. An operation with no server is not read: its API is unknown.
 * A description whose URL ends in `.yaml` or `.yml` is read as YAML, any
 * other as JSON. A description that is the company's own file makes each
 * API it describes the company's.
 */
export const openapiReader: ExactReader = {
  name: 'openapi',
  origin: 'file',
  accepts(document) {
    if (document.kind === 'openapi') return true;
    const head = document.text.trimStart().slice(0, 4096);
    // A change run asks for a saved description as a change file, so it is
    // known by its content: JSON or YAML that names its OpenAPI version.
    // That only picks the reader; `read` reads only a description.
    return (
      (/\.ya?ml$/i.test(urlPath(document.url) ?? '') &&
        /^(openapi|swagger)\s*:/m.test(head)) ||
      (head.startsWith('{') && /"(openapi|swagger)"\s*:/.test(head))
    );
  },
  read(document, context) {
    const spec = parseDescription(document);
    if (!isDescription(spec)) return EMPTY_OUTPUT;
    const schemas = componentSchemas(spec);
    const findings: Finding[] = [];
    const apis = new Map<string, EntityRef>();

    const apiFor = (
      servers: unknown,
    ): { api: EntityRef; url: string } | null => {
      const server = firstServer(servers, document.finalUrl);
      if (server === null) return null;
      const key = hostPathKey(server.url);
      if (key === null) return null;
      let api = apis.get(key);
      if (api === undefined) {
        api = { kind: 'api', key };
        apis.set(key, api);
        findings.push(
          {
            entity: api,
            attribute: 'base_url',
            value: { url: server.url, environment: server.environment },
            link: null,
          },
          {
            entity: api,
            attribute: 'api_protocol',
            value: { protocol: 'rest' },
            link: null,
          },
          {
            entity: api,
            attribute: 'description_file',
            value: { url: document.url, format: 'openapi' },
            link: null,
          },
          ...companyOwner(api, document, context),
        );
      }
      return { api, url: server.url };
    };

    for (const [path, item] of Object.entries(spec.paths)) {
      if (!isRecord(item)) continue;
      for (const method of METHODS) {
        const operation = item[method];
        if (!isRecord(operation)) continue;
        const located = apiFor(
          operation.servers ?? item.servers ?? spec.servers,
        );
        if (located === null) continue;
        findings.push({
          entity: located.api,
          attribute: 'api_operation',
          value: {
            method: method.toUpperCase(),
            path,
            responses: successResponses(operation.responses, schemas, spec),
          },
          link: null,
        });
      }
    }

    // The description's own API: the document-level server.
    const documentApi = apiFor(spec.servers);
    if (documentApi !== null) {
      for (const scheme of securitySchemes(spec)) {
        findings.push({
          entity: documentApi.api,
          attribute: 'auth_scheme',
          value: { scheme },
          link: null,
        });
      }
      const webhooks = isRecord(spec.webhooks)
        ? Object.keys(spec.webhooks)
        : [];
      for (const event of webhooks) {
        findings.push({
          entity: documentApi.api,
          attribute: 'webhook_event',
          value: { event },
          link: null,
        });
      }
    }
    return { findings, urls: [], packages: [] };
  },
};

/**
 * An OpenAPI (or Swagger) description: its top level names its version and
 * has `paths`. A file that merely holds an `"openapi"` key elsewhere is not
 * one: agentrail.co's `/.well-known/mcp.json` names its newsletter server's
 * `"openapi": "https://www.agentrail.co/openapi.json"` inside a server
 * object, and until 2026-11-09 was read as a description of an API at
 * mcp.agentrail.co/mcp.
 */
function isDescription(
  spec: unknown,
): spec is Record<string, unknown> & { paths: Record<string, unknown> } {
  return (
    isRecord(spec) &&
    (typeof spec.openapi === 'string' || typeof spec.swagger === 'string') &&
    isRecord(spec.paths)
  );
}

function componentResponses(
  spec: Record<string, unknown>,
): Record<string, unknown> {
  const components = isRecord(spec.components) ? spec.components : {};
  return isRecord(components.responses) ? components.responses : {};
}

function componentSchemas(spec: Record<string, unknown>): Record<string, Json> {
  const components = isRecord(spec.components) ? spec.components : {};
  return isRecord(components.schemas) ? components.schemas : {};
}

/**
 * The first server, absolute: a relative server URL is relative to the
 * description's own location (OpenAPI 3, "Server Object"). Sandbox only when
 * its description says so.
 */
function firstServer(
  servers: unknown,
  documentUrl: string,
): { url: string; environment: 'live' | 'sandbox' } | null {
  if (!Array.isArray(servers)) return null;
  const first: unknown = servers[0];
  if (!isRecord(first)) return null;
  const raw = stringField(first, 'url');
  if (raw === null || !URL.canParse(raw, documentUrl)) return null;
  const url = new URL(raw, documentUrl).toString().replace(/\/$/, '');
  const description = stringField(first, 'description') ?? '';
  return {
    url,
    environment: /sandbox|test/i.test(description) ? 'sandbox' : 'live',
  };
}

function securitySchemes(spec: Record<string, unknown>): string[] {
  const components = isRecord(spec.components) ? spec.components : {};
  const schemes = isRecord(components.securitySchemes)
    ? components.securitySchemes
    : {};
  const out: string[] = [];
  for (const scheme of Object.values(schemes)) {
    if (!isRecord(scheme)) continue;
    const type = stringField(scheme, 'type');
    if (type === null) continue;
    const httpScheme = stringField(scheme, 'scheme');
    out.push(type === 'http' && httpScheme ? httpScheme.toLowerCase() : type);
  }
  return [...new Set(out)];
}

/** Each 2xx response's JSON Schema, from its JSON content (or its only content). */
function successResponses(
  responses: unknown,
  schemas: Record<string, Json>,
  spec: Record<string, unknown>,
): Record<string, Json> {
  const out: Record<string, Json> = {};
  if (!isRecord(responses)) return out;
  const shared = componentResponses(spec);
  for (const [status, written] of Object.entries(responses)) {
    // A shared response (`$ref: '#/components/responses/Email'`) is read
    // where it is defined.
    const response =
      isRecord(written) &&
      typeof written.$ref === 'string' &&
      written.$ref.startsWith(RESPONSE_PREFIX)
        ? shared[written.$ref.slice(RESPONSE_PREFIX.length)]
        : written;
    if (!/^2\d\d$/.test(status) || !isRecord(response)) continue;
    const content = isRecord(response.content) ? response.content : {};
    const media =
      content['application/json'] ??
      (Object.keys(content).length === 1
        ? Object.values(content)[0]
        : undefined);
    if (!isRecord(media) || media.schema === undefined) continue;
    out[status] = wholeSchema(media.schema, schemas);
  }
  return out;
}

/**
 * The schema with every component it references, transitively, copied in as
 * `$defs` and each reference pointed there. A schema that references itself
 * stays a `$ref` into its own `$defs`.
 */
function wholeSchema(schema: Json, schemas: Record<string, Json>): Json {
  const defs: Record<string, Json> = {};
  const visit = (node: Json): Json => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isRecord(node)) return node;
    const out: Record<string, Json> = {};
    for (const [key, value] of Object.entries(node)) {
      if (
        key === '$ref' &&
        typeof value === 'string' &&
        value.startsWith(COMPONENT_PREFIX)
      ) {
        const name = value.slice(COMPONENT_PREFIX.length);
        out.$ref = DEFS_PREFIX + name;
        if (!(name in defs) && name in schemas) {
          defs[name] = true; // placeholder while visiting, so a cycle stops here
          defs[name] = visit(schemas[name]);
        }
        continue;
      }
      out[key] = visit(value);
    }
    return out;
  };
  const root = visit(schema);
  if (Object.keys(defs).length === 0) return root;
  return isRecord(root) ? { ...root, $defs: defs } : root;
}
