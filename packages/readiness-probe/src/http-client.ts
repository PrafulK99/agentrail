import { decodeMcpResponse } from './protocols/mcp-wire.js';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import {
  COLLECTION_REASON,
  canonicalResourceIdentity,
  classifyResponseHeaders,
  graphqlIntrospectionBody,
  metadataOperations,
  wellKnown,
  type UnreadBodyReason,
} from '@agentrail/agent-readiness';
import {
  type AgentReadinessSkillArtifactType,
  type Observation,
} from '@agentrail/readiness-contracts';
import { registrableDomain } from '@agentrail/readiness-contracts/registrable-domain';
import {
  RESOURCE_HEADER_BYTES,
  opensAsBinaryResource,
} from './binary-sniff.js';
import { MetadataOperationError, SiteFailureError } from './errors.js';
import { canonicalUrl } from './url-policy.js';
import { retainHeaders, safeEvidenceUrl } from './redaction.js';
import {
  DNS_TIMEOUT_MS,
  HTTP_TIMEOUT_MS,
  captureId,
  errorReason,
  failureState,
  operation,
  type CollectionContext,
  type MetadataInput,
} from './types.js';

/**
 * What a page request asks for: what a browser, and a ChatGPT-User fetch,
 * sends. Sites that answer markdown preferences with 404 (react.dev does)
 * still serve the page; markdown alternatives are found through links,
 * llms.txt and `.md` URLs.
 */
export const PAGE_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
/** A GET that loses its connection is tried again, at most this many times. */
const HTTP_RETRIES = 2;
const REDIRECTS = [301, 302, 303, 307, 308];

/**
 * What the caller reads a URL for, which decides, once the final answer's
 * headers have arrived, how much of its body is read:
 * - `text` (the default): the whole body, as text. A file the scan asks for
 *   by name (robots.txt, llms.txt, a sitemap, a metadata document, a probe's
 *   or an MCP server's answer, the sampled skill-md), and a hosted
 *   capture's document.
 * - `page`: a page read (a link the crawl follows, the entry address as each
 *   agent). A successful answer that is a download (`downloadAnswer`) is
 *   recorded without its body, which is never read (`collection.not_a_page`):
 *   no installer or video is fetched to learn it is no page.
 * - `archive`: the skill archive an Agent Skills index's check samples.
 *   Every byte is read and hashed, since the check compares the digest of
 *   the file, and none is kept, whatever its type (`collection.digest_only`).
 */
export type BodyRead = 'text' | 'page' | 'archive';

interface HttpInput {
  url: string;
  method: 'GET';
  accept: string;
  surfaceIds: readonly string[];
  /**
   * An agent's, for the checks that ask as each agent; a page is read as a
   * normal browser.
   */
  userAgent?: string;
  read?: BodyRead;
  /**
   * Set when this read fetches the sampled Agent Skills artifact, so the
   * observation carries explicit structured `payload.skillArtifact` metadata
   * instead of relying on request-header conventions.
   */
  skillArtifact?: AgentReadinessSkillArtifactType;
}
interface TransportInput extends Omit<HttpInput, 'method' | 'userAgent'> {
  method: 'GET' | 'POST' | 'OPTIONS';
  userAgent: string;
  body?: string;
  mcpHeaders?: { version: string; method: string; session?: string };
}

/**
 * A hostname that resolves to any address the URL policy refuses is not
 * fetched, and the evidence says so. The hosted collector's firewall drops
 * such traffic too, and a local scan's network checks it again at connect
 * time (`guardedNetwork`, which `collectSite` requires of a local scan); this
 * check is what lets the finding name the reason.
 */
async function assertAdmittedHost(
  url: URL,
  context: CollectionContext,
): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) return;
  const signal = operation(context, DNS_TIMEOUT_MS);
  // A signal that has already fired never fires its listener again.
  signal.throwIfAborted();
  const addresses = await Promise.race([
    context.network.lookup(hostname),
    new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () =>
        reject(
          new SiteFailureError(
            'dns.timeout',
            'Resolving a hostname failed: the resolver did not answer in time',
          ),
        ),
      );
    }),
  ]);
  if (addresses.some((address) => !context.urlPolicy.admitsAddress(address)))
    throw new SiteFailureError(
      'destination.blocked',
      'Resolving a hostname failed: it resolves to a private or internal address',
    );
}

function rawHeaders(headers: Headers): string[] {
  return [...headers].flatMap(([name, value]) => [name, value]);
}

function retriable(error: unknown, context: CollectionContext): boolean {
  return [
    'http.connection_reset',
    'http.connection_refused',
    'http.timeout',
  ].includes(errorReason(error, context));
}

/**
 * What one request got back: a redirect to follow, or a final answer with
 * as much of its body as the caller reads (`BodyRead`). A redirect status
 * without a Location is a final answer like any other.
 */
type TextAnswer =
  | { response: Response; location: string; text: null }
  | {
      response: Response;
      location: null;
      text: string;
      /** The body's bytes, hashed: an archive's digest is of these. */
      bodySha256: string;
      unreadReason: null;
    };
type Answer =
  | TextAnswer
  | {
      response: Response;
      location: null;
      text: null;
      bodySha256: string;
      /** The skill artifact is no text: only its digest is kept. */
      unreadReason: typeof COLLECTION_REASON.DIGEST_ONLY;
    }
  | {
      response: Response;
      location: null;
      text: null;
      bodySha256: null;
      /** A page read answered with a download, whose body was not read. */
      unreadReason: typeof COLLECTION_REASON.NOT_A_PAGE;
    };

/**
 * How a body is read a chunk at a time, every byte of it hashed:
 * - `text`: every byte kept;
 * - `page`: kept, but the first bytes decide whether it is read at all: a
 *   body that opens as a file is cancelled there, so the rest never arrives;
 * - `hash`: none kept.
 */
type ChunkRead = 'text' | 'page' | 'hash';

async function readChunks(
  body: ReadableStream<Uint8Array> | null,
  how: ChunkRead,
): Promise<{ bytes: Uint8Array | null; bodySha256: string } | 'file'> {
  const hash = createHash('sha256');
  const keep = how !== 'hash';
  const reader = body?.getReader();
  // An answer with no body (a 204) is an empty one.
  if (!reader)
    return {
      bytes: keep ? new Uint8Array(0) : null,
      bodySha256: hash.digest('hex'),
    };
  const kept: Uint8Array[] = [];
  let length = 0;
  let undecided = how === 'page';
  for (;;) {
    // Sequential: each read continues the one before.
    const next = await reader.read();
    if (next.done) break;
    hash.update(next.value);
    length += next.value.length;
    if (keep) kept.push(next.value);
    if (undecided && length >= RESOURCE_HEADER_BYTES) {
      undecided = false;
      if (opensAsBinaryResource(kept)) {
        await reader.cancel();
        return 'file';
      }
    }
  }
  if (undecided && opensAsBinaryResource(kept)) return 'file';
  const [only] = kept;
  return {
    bytes: !keep
      ? null
      : kept.length === 1 && only !== undefined
        ? only
        : Buffer.concat(kept, length),
    bodySha256: hash.digest('hex'),
  };
}

/** A page read answered with a download: its body is not read. */
function notRead(
  response: Response,
): Extract<Answer, { unreadReason: typeof COLLECTION_REASON.NOT_A_PAGE }> {
  return {
    response,
    location: null,
    text: null,
    bodySha256: null,
    unreadReason: COLLECTION_REASON.NOT_A_PAGE,
  };
}

/**
 * How a successful answer's body is read (`ChunkRead`), from its headers: a
 * page that is a download is not read; one whose type names none is read
 * until its first bytes tell; the skill archive is hashed whatever its type.
 */
function chunkRead(
  response: Response,
  read: 'page' | 'archive',
): ChunkRead | 'download' {
  if (read === 'archive') return 'hash';
  const classification = classifyResponseHeaders({
    contentType: response.headers.get('content-type'),
    contentDisposition: response.headers.get('content-disposition'),
  });
  return classification === 'download'
    ? 'download'
    : classification === 'unknown'
      ? 'page'
      : 'text';
}

/**
 * A successful answer's body, as far as the caller reads it (`BodyRead`). A
 * download is cancelled as soon as it is known, from its headers or from its
 * first bytes, so its bytes stop arriving and none is held.
 */
async function readAnswer(
  response: Response,
  read: 'page' | 'archive',
): Promise<Extract<Answer, { location: null }>> {
  const how = chunkRead(response, read);
  if (how === 'download') {
    await response.body?.cancel();
    return notRead(response);
  }
  const body = await readChunks(response.body, how);
  if (body === 'file') return notRead(response);
  return body.bytes
    ? {
        response,
        location: null,
        text: new TextDecoder().decode(body.bytes),
        bodySha256: body.bodySha256,
        unreadReason: null,
      }
    : {
        response,
        location: null,
        text: null,
        bodySha256: body.bodySha256,
        unreadReason: COLLECTION_REASON.DIGEST_ONLY,
      };
}

/** A final answer's whole body, as text. */
async function readText(
  response: Response,
): Promise<Extract<TextAnswer, { location: null }>> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    response,
    location: null,
    text: new TextDecoder().decode(bytes),
    bodySha256: createHash('sha256').update(bytes).digest('hex'),
    unreadReason: null,
  };
}

/**
 * Whether a request that failed is sent again. A POST never is: it may not be
 * safe to repeat. A lost connection (a reset, a refusal) is asked again, as
 * every read always was, even after the answer began: the next answer may
 * come whole. A timeout is too, except for the skill archive once it has
 * answered: it is read to its end, so its answer was slow, not lost, and
 * asking again would read the whole file again, as slowly.
 */
function askAgain(
  input: TransportInput,
  answered: boolean,
  retry: number,
  error: unknown,
  context: CollectionContext,
): boolean {
  const reason = errorReason(error, context);
  return (
    input.method !== 'POST' &&
    !(input.read === 'archive' && answered && reason === 'http.timeout') &&
    retry < HTTP_RETRIES &&
    retriable(error, context)
  );
}

/** One request to one URL, without following a redirect. */
async function send(
  url: URL,
  input: TransportInput & { read?: 'text' },
  context: CollectionContext,
): Promise<TextAnswer>;
async function send(
  url: URL,
  input: TransportInput,
  context: CollectionContext,
): Promise<Answer>;
async function send(
  url: URL,
  input: TransportInput,
  context: CollectionContext,
): Promise<Answer> {
  const read = input.read ?? 'text';
  for (let retry = 0; ; retry++) {
    let answered = false;
    try {
      await assertAdmittedHost(url, context);
      const signal = operation(context, HTTP_TIMEOUT_MS);
      const response = await context.network.fetch(url, {
        method: input.method,
        redirect: 'manual',
        signal,
        headers: {
          accept: input.accept,
          'user-agent': input.userAgent,
          ...(input.body ? { 'content-type': 'application/json' } : {}),
          ...(input.mcpHeaders
            ? {
                'mcp-protocol-version': input.mcpHeaders.version,
                ...(input.mcpHeaders.version === '2026-07-28'
                  ? { 'mcp-method': input.mcpHeaders.method }
                  : {}),
                ...(input.mcpHeaders.session
                  ? { 'mcp-session-id': input.mcpHeaders.session }
                  : {}),
              }
            : {}),
        },
        ...(input.body ? { body: input.body } : {}),
      });
      answered = true;
      const location = REDIRECTS.includes(response.status)
        ? response.headers.get('location')
        : null;
      if (location !== null) return { response, location, text: null };
      // An error answer's body is the site's error page, read as text by
      // every caller.
      return read !== 'text' && response.ok
        ? await readAnswer(response, read)
        : await readText(response);
    } catch (error) {
      if (!askAgain(input, answered, retry, error, context)) throw error;
    }
  }
}

interface RedirectEvidence {
  fromUrl: string;
  toUrl: string | null;
  status: number | null;
}
/**
 * The caller's scope and robots check for one hop: why it is refused, or null.
 * It may wait, to read the robots.txt of a host the chain has just reached.
 */
export type Admission = (
  url: URL,
  previousUrl: URL | null,
) => string | null | Promise<string | null>;
/** What a chain got before it ended, kept as evidence even when it failed. */
interface CaptureResult {
  redirects: RedirectEvidence[];
  finalUrl: string;
  headers: Observation['response']['headers'];
  text: string | null;
  bodySha256: string | null;
  /** Why the body was not kept as text, when it was not. */
  unreadReason: UnreadBodyReason | null;
}

/**
 * Follows redirects by hand, so every hop passes the URL guard, the caller's
 * scope and robots admission, and the public-address check. A loop is caught
 * by remembering the URLs already visited.
 */
async function collectChain(
  input: TransportInput,
  context: CollectionContext,
  result: CaptureResult,
  admission?: Admission,
): Promise<number> {
  let url = canonicalUrl(input.url, context.urlPolicy);
  const seen = new Set<string>();
  let previousUrl: URL | null = null;
  for (;;) {
    if (seen.has(url.href))
      throw new SiteFailureError(
        'http.redirect_loop',
        'Following redirects failed: a redirect leads back to an address already visited',
      );
    seen.add(url.href);
    const scopeReason = await admission?.(url, previousUrl);
    if (scopeReason)
      throw new SiteFailureError(
        scopeReason,
        "Admitting an address failed: the scan's scope or the site's robots.txt does not admit it",
      );
    result.finalUrl = url.href;
    const answer = await send(url, input, context);
    result.headers = retainHeaders(
      rawHeaders(answer.response.headers),
      url.href,
    );
    if (answer.location === null) {
      result.text = answer.text;
      result.bodySha256 = answer.bodySha256;
      result.unreadReason = answer.unreadReason;
      return answer.response.status;
    }
    if (!URL.canParse(answer.location, url.href))
      throw new SiteFailureError(
        'http.invalid_redirect',
        'Following redirects failed: the Location header is not an address',
      );
    const target = new URL(answer.location, url);
    result.redirects.push({
      fromUrl: url.href,
      toUrl: target.href.length <= 2048 ? safeEvidenceUrl(target.href) : null,
      status: answer.response.status,
    });
    if (input.method === 'POST')
      throw new SiteFailureError(
        'http.metadata_post_redirect',
        'Following redirects failed: a POST was answered with a redirect',
      );
    previousUrl = url;
    url = canonicalUrl(target.href, context.urlPolicy);
  }
}

async function collectTransport(
  input: TransportInput,
  context: CollectionContext,
  admission?: Admission,
): Promise<Observation> {
  const requested = safeEvidenceUrl(input.url);
  const identity = canonicalResourceIdentity({
    url: requested,
    method: input.method,
    representation: input.accept,
    ...(input.body
      ? {
          protocol:
            'graphql.introspection:' +
            createHash('sha256').update(input.body).digest('hex'),
        }
      : input.skillArtifact
        ? { protocol: `agent-skills:${input.skillArtifact}` }
        : {}),
  });
  const result: CaptureResult = {
    finalUrl: requested,
    redirects: [],
    headers: [],
    text: null,
    bodySha256: null,
    unreadReason: null,
  };
  const ordinal = context.nextOrdinal();
  let outcome: { status: number } | { reason: string };
  try {
    outcome = {
      status: await collectChain(input, context, result, admission),
    };
  } catch (error) {
    outcome = { reason: errorReason(error, context) };
  }
  // A page read answered with a download (its body never read), or a skill
  // artifact that is no text (only its digest kept): its answer is recorded,
  // and the checks count it neither way (`notReached`).
  const reason = 'reason' in outcome ? outcome.reason : result.unreadReason;
  return {
    id: captureId(context, identity, ordinal),
    attemptId: context.scanId,
    resourceId: identity,
    surfaceIds: [...new Set(input.surfaceIds)].sort(),
    requestedUrl: requested,
    finalUrl: safeEvidenceUrl(result.finalUrl),
    capturedAt: new Date().toISOString(),
    kind: 'http',
    request: {
      method: input.method,
      headers: [
        { name: 'accept', value: input.accept },
        { name: 'user-agent', value: input.userAgent },
      ],
      bodySha256: input.body
        ? createHash('sha256').update(input.body).digest('hex')
        : null,
    },
    response: {
      status: 'status' in outcome ? outcome.status : null,
      headers: result.headers,
      text: result.text,
    },
    state:
      'reason' in outcome
        ? failureState(outcome.reason)
        : result.unreadReason
          ? 'unsupported'
          : [404, 410].includes(outcome.status)
            ? 'missing'
            : 'complete',
    reasonCode: reason,
    payload: {
      schemaVersion: 1,
      redirects: result.redirects,
      bodySha256: result.bodySha256,
      ...(input.skillArtifact
        ? { skillArtifact: { type: input.skillArtifact } }
        : {}),
    },
  };
}

export function collectHttp(
  input: HttpInput,
  context: CollectionContext,
): Promise<Observation> {
  return collectScopedHttp(input, context);
}

export async function collectScopedHttp(
  input: HttpInput,
  context: CollectionContext,
  admission?: Admission,
): Promise<Observation> {
  return collectTransport(
    {
      url: input.url,
      method: input.method,
      accept: input.accept,
      surfaceIds: input.surfaceIds,
      userAgent: input.userAgent ?? context.userAgents.page,
      ...(input.read ? { read: input.read } : {}),
      ...(input.skillArtifact ? { skillArtifact: input.skillArtifact } : {}),
    },
    context,
    admission,
  );
}

/**
 * One read-only probe (the readiness engine's probes): a GET or an OPTIONS
 * with no credentials and no body. Like the metadata files agents read, it is
 * sent without consulting robots.txt: it is a call agent software makes, not
 * a page it reads.
 */
export function collectProbe(
  input: {
    url: string;
    method: 'GET' | 'OPTIONS';
    accept: string;
    surfaceIds: readonly string[];
  },
  context: CollectionContext,
): Promise<Observation> {
  return collectTransport(
    { ...input, userAgent: context.userAgents.scan },
    context,
  );
}

const metadataInputSchema = z
  .object({
    operation: z.enum(metadataOperations),
    url: z.url({ protocol: /^https?$/ }).max(2048),
    surfaceIds: z.array(z.string().min(1)),
    sourceObservationId: z.string().min(1),
    contextUrl: z.url({ protocol: /^https?$/ }).max(2048),
    expectedIdentifier: z.string().nullable(),
    advertised: z.boolean(),
    discoveryHint: z
      .enum(['legacy-ai-catalog', 'legacy-server-card'])
      .optional(),
    declaredType: z.string().min(1).optional(),
  })
  .strict();

/** The conventional URLs an unadvertised operation may probe, and no other. */
const conventional: Partial<
  Record<
    MetadataInput['operation'],
    (input: z.infer<typeof metadataInputSchema>) => readonly string[]
  >
> = {
  'commerce.ucp': (i) => [new URL('/.well-known/ucp', i.contextUrl).href],
  'commerce.acp-discovery': (i) => [
    new URL('/.well-known/acp.json', i.contextUrl).href,
  ],
  'a2a.card': (i) => [
    new URL('/.well-known/agent-card.json', i.contextUrl).href,
  ],
  'ard.manifest': (i) =>
    ['/.well-known/ard.json', '/.well-known/ai-catalog.json'].map(
      (path) => new URL(path, i.contextUrl).href,
    ),
  'mcp.card': (i) => {
    const url = new URL(i.contextUrl);
    url.pathname = url.pathname.replace(/\/$/, '') + '/server-card';
    return [
      url.href,
      ...[
        '/.well-known/mcp/server-card',
        '/.well-known/mcp/server-card.json',
      ].map((path) => new URL(path, i.contextUrl).href),
    ];
  },
  'api.catalog': (i) => [
    new URL('/.well-known/api-catalog', i.contextUrl).href,
  ],
  'api.description': (i) =>
    ['/openapi.json', '/openapi.yaml', '/swagger.json'].map(
      (path) => new URL(path, i.contextUrl).href,
    ),
  'auth.instructions': (i) => [new URL('/auth.md', i.contextUrl).href],
  'pap.discovery': (i) => [
    new URL('/.well-known/poppy.json', i.contextUrl).href,
  ],
  // A GraphQL endpoint is asked to describe itself, as a GraphQL client
  // does: an entry address that is one (…/graphql), and /graphql on the
  // entry's host and on its company's api. host.
  'graphql.introspection': (i) => graphqlEndpoints(i.contextUrl),
  'bot.directory': (i) => [
    new URL('/.well-known/http-message-signatures-directory', i.contextUrl)
      .href,
  ],
  'oauth.authorization-server': (i) =>
    i.expectedIdentifier
      ? [
          wellKnown(i.expectedIdentifier, 'oauth.authorization-server'),
          // OpenID Connect Discovery 1.0, section 4.
          i.expectedIdentifier.replace(/\/$/, '') +
            '/.well-known/openid-configuration',
        ]
      : [],
  'oauth.protected-resource': (i) =>
    i.expectedIdentifier
      ? [wellKnown(i.expectedIdentifier, 'oauth.protected-resource')]
      : [],
};

/**
 * Where a scan looks for a GraphQL endpoint from an entry address, as the
 * method does: /graphql on the entry's own origin (example.com/graphql) and
 * on the company's api. host (api.example.com/graphql from example.com).
 */
export function graphqlEndpoints(entry: string): string[] {
  const url = new URL(entry);
  const company = registrableDomain(entry, { privateSuffixes: true });
  return [
    ...new Set([
      ...(url.pathname.endsWith('/graphql') ? [entry] : []),
      `${url.origin}/graphql`,
      ...(company ? [`https://api.${company}/graphql`] : []),
    ]),
  ];
}

/**
 * The company's own MCP addresses beside an entry address, which the scan
 * connects to as an MCP client: `mcp.<company>/` and `mcp.<company>/mcp`
 * (a company's server that asks for sign-in is often there).
 */
export function companyMcpAddresses(entry: string): string[] {
  const company = registrableDomain(entry, { privateSuffixes: true });
  return company
    ? [`https://mcp.${company}/`, `https://mcp.${company}/mcp`]
    : [];
}

/** The Accept header each operation sends; JSON unless listed. */
const accepts: Partial<Record<MetadataInput['operation'], string>> = {
  'bot.directory': 'application/http-message-signatures-directory+json',
  'api.catalog': 'application/linkset+json',
  'auth.instructions': 'text/markdown, text/plain',
  'agent.skill': 'text/markdown, text/plain',
  'api.description': 'application/json, application/yaml, text/yaml',
  'commerce.acp': 'application/json, application/yaml, text/yaml',
  'commerce.reference': 'application/json, application/yaml, text/yaml',
  'api.schema-reference': 'application/json, application/yaml, text/yaml',
};

export async function collectMetadataHttp(
  raw: MetadataInput,
  context: CollectionContext,
): Promise<Observation> {
  // Adapters choose the operation, never the method, body or headers. An
  // input outside that is the collector's own bug; an address the scan
  // refuses is the site's, and the transport records it as refused.
  const parsed = metadataInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new MetadataOperationError(
      'Reading a metadata file failed: the adapter passed an input outside the schema',
      { cause: parsed.error },
    );
  const input = parsed.data;
  if (
    input.operation === 'mcp.runtime' ||
    (!input.advertised &&
      !conventional[input.operation]?.(input).includes(input.url))
  )
    throw new MetadataOperationError(
      'Reading a metadata file failed: the operation is not one the collector reads at this address',
    );
  const introspection = input.operation === 'graphql.introspection';
  const o = await collectTransport(
    {
      url: input.url,
      surfaceIds: input.surfaceIds,
      accept: accepts[input.operation] ?? 'application/json',
      method: introspection ? 'POST' : 'GET',
      userAgent: context.userAgents.scan,
      ...(introspection ? { body: graphqlIntrospectionBody } : {}),
    },
    context,
  );
  return {
    ...o,
    kind: 'protocol',
    // Distinct metadata associations need distinct evidence IDs.
    id: captureId(
      context,
      JSON.stringify([
        o.id,
        input.operation,
        input.sourceObservationId,
        input.contextUrl,
        input.expectedIdentifier,
        input.surfaceIds,
        input.advertised,
        input.discoveryHint,
        input.declaredType,
      ]),
      1,
    ),
    payload: {
      ...(o.payload as object),
      metadata: {
        operation: input.operation,
        sourceObservationId: input.sourceObservationId,
        contextUrl: input.contextUrl,
        expectedIdentifier: input.expectedIdentifier,
        advertised: input.advertised,
        ...(input.discoveryHint ? { discoveryHint: input.discoveryHint } : {}),
        ...(input.declaredType ? { declaredType: input.declaredType } : {}),
      },
    },
  };
}

// Closed MCP transport. Session state cannot be supplied by the caller,
// returned in a capture, transferred to another endpoint, or reused.
export function createMcpExchange(
  endpoint: string,
  context: CollectionContext,
) {
  let session: string | undefined;
  let sequence = 0;
  let initialized = false;
  return async (raw: {
    version: string;
    method: string;
    cursor?: string;
    uri?: string;
  }) => {
    const input = z
      .object({
        version: z.enum(['2025-11-25', '2026-07-28']),
        method: z.enum([
          'initialize',
          'notifications/initialized',
          'server/discover',
          'tools/list',
          'resources/list',
          // A read method: one listed resource, by its uri. Without one, it
          // is the deliberately bad request that shows how errors come back.
          'resources/read',
          'resources/templates/list',
          'prompts/list',
        ]),
        cursor: z.string().min(1).max(2048).optional(),
        uri: z.string().min(1).optional(),
      })
      .strict()
      .parse(raw);
    if (
      (input.version === '2026-07-28' &&
        ['initialize', 'notifications/initialized'].includes(input.method)) ||
      (input.version === '2025-11-25' && input.method === 'server/discover') ||
      (input.cursor !== undefined && !input.method.endsWith('/list')) ||
      (input.uri !== undefined && input.method !== 'resources/read') ||
      (input.method === 'initialize' && initialized)
    )
      throw new MetadataOperationError(
        'Sending an MCP request failed: the collector asked for a method, cursor or uri this exchange does not allow',
      );
    if (input.method === 'initialize') initialized = true;
    const id = String(++sequence),
      notification = input.method === 'notifications/initialized';
    const clientInfo = {
      name: context.userAgents.agent.name,
      version: context.userAgents.agent.version,
    };
    const params =
      input.method === 'initialize'
        ? { protocolVersion: input.version, capabilities: {}, clientInfo }
        : input.version === '2026-07-28'
          ? {
              _meta: {
                'io.modelcontextprotocol/protocolVersion': input.version,
                'io.modelcontextprotocol/clientInfo': clientInfo,
                'io.modelcontextprotocol/clientCapabilities': {},
              },
              ...(input.cursor ? { cursor: input.cursor } : {}),
              ...(input.uri ? { uri: input.uri } : {}),
            }
          : {
              ...(input.cursor ? { cursor: input.cursor } : {}),
              ...(input.uri ? { uri: input.uri } : {}),
            };
    const body = JSON.stringify({
      jsonrpc: '2.0',
      ...(!notification ? { id } : {}),
      method: input.method,
      params,
    });
    const ordinal = context.nextOrdinal();
    let status: number | null = null,
      reason: string | null = null,
      value: unknown = null;
    let headers: Observation['response']['headers'] = [];
    let answer: TextAnswer | null = null;
    try {
      answer = await send(
        canonicalUrl(endpoint, context.urlPolicy),
        {
          url: endpoint,
          method: 'POST',
          accept: 'application/json, text/event-stream',
          userAgent: context.userAgents.scan,
          body,
          surfaceIds: [],
          mcpHeaders: {
            version: input.version,
            method: input.method,
            ...(input.version === '2025-11-25' && session ? { session } : {}),
          },
        },
        context,
      );
    } catch (error) {
      reason = errorReason(error, context);
    }
    if (answer) {
      const { response } = answer;
      status = response.status;
      headers = retainHeaders(rawHeaders(response.headers), endpoint);
      // Sign-in, as the MCP authorization specification asks for it.
      if (status === 401) {
        reason = 'mcp.public_auth_challenge';
      } else if (answer.location !== null) {
        reason = 'mcp.unsupported_redirect';
      } else {
        const decoded = decodeMcpResponse(
          answer.text,
          // A response without a content type is decoded as neither JSON
          // nor an event stream, and says so.
          response.headers.get('content-type') ?? '',
          status,
          id,
          notification,
        );
        reason = decoded.reason;
        value = decoded.value;
        if (input.method === 'initialize' && !reason) {
          const fresh = response.headers.get('mcp-session-id');
          if (fresh !== null) {
            if (!/^[\x21-\x7e]{1,256}$/.test(fresh))
              reason = 'mcp.unsupported_session';
            else session = fresh;
          }
        }
      }
    }
    // Discard session-bearing metadata entirely; JSON normalization catches
    // escaped keys and nested string echoes without retaining raw protocol text.
    if (
      session &&
      value !== null &&
      JSON.stringify(value).includes(JSON.stringify(session).slice(1, -1))
    ) {
      reason = 'mcp.session_echo_redacted';
      value = null;
    }
    const omittedLinks = headers.some(
      (h) => h.name === 'link' || h.name === 'x-agentrail-link-coverage',
    );
    // A sign-in answer keeps its challenge (scheme and resource_metadata, as
    // retainHeaders reduces it): it says where the server's sign-in metadata is.
    headers = headers.filter(
      (h) =>
        h.name === 'content-type' ||
        (status === 401 && h.name === 'www-authenticate'),
    );
    const retainedSession = session;
    if (
      retainedSession &&
      headers.some((h) => h.value.includes(retainedSession))
    ) {
      headers = [];
      reason ??= 'mcp.session_echo_redacted';
    }
    if (omittedLinks)
      headers = [
        ...headers,
        { name: 'x-agentrail-link-coverage', value: 'incomplete' },
      ];
    const identity = canonicalResourceIdentity({
      url: endpoint,
      method: 'POST',
      representation: 'application/json, text/event-stream',
      protocol: `mcp:${input.version}:${input.method}:${id}${input.uri ? ':' + input.uri : ''}`,
    });
    const observation: Observation = {
      id: captureId(context, identity, ordinal),
      attemptId: context.scanId,
      resourceId: identity,
      surfaceIds: [],
      requestedUrl: endpoint,
      finalUrl: endpoint,
      capturedAt: new Date().toISOString(),
      kind: 'protocol',
      request: {
        method: 'POST',
        headers: [
          { name: 'accept', value: 'application/json, text/event-stream' },
          { name: 'user-agent', value: context.userAgents.scan },
        ],
        bodySha256: createHash('sha256').update(body).digest('hex'),
      },
      response: { status, headers, text: null },
      state: reason ? failureState(reason) : 'complete',
      reasonCode: reason,
      payload: {
        mcpExchange: {
          schemaVersion: 1,
          version: input.version,
          method: input.method,
          requestId: id,
          complete: !reason,
          reasonCode: reason,
        },
      },
    };
    return { observation, status, reason, value };
  };
}
