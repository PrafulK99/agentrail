import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import { mcpAuthRequired } from '../../domain/site-evidence.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import { metadataDoc } from '../api-auth/api-description-checks.js';
import { metadata, strings } from '../api-auth/metadata.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  judged,
  warning,
} from '../outcomes.js';
import { servers } from './mcp-checks.js';

type Json = Record<string, unknown>;

/** RFC 9728 §5.1: the resource metadata a `WWW-Authenticate` value names. */
export function namedResourceMetadata(
  challenge: string | undefined,
): string | null {
  return challenge?.match(/resource_metadata="([^"]+)"/u)?.[1] ?? null;
}

/** RFC 9728 §5.1: a 401's challenge names the resource's metadata. */
function challengedMetadata(server: Observation): string | null {
  return namedResourceMetadata(
    server.response.headers.find((h) => h.name === 'www-authenticate')?.value,
  );
}

/** Whether the scan got an answer to a metadata read. */
function answered(
  bundle: CaptureBundle,
  operation: string,
  match: (o: Observation) => boolean,
): boolean {
  return bundle.observations.some(
    (o) =>
      metadata(o)?.operation === operation &&
      match(o) &&
      o.response.status !== null,
  );
}

/**
 * An address with no path names its root ("https://a.example" is
 * "https://a.example/"), as oauth-resource.ts compares them; nothing else is
 * rewritten, so the match is otherwise exact.
 */
const withRootPath = (value: unknown) =>
  typeof value === 'string'
    ? value.replace(/^(https:\/\/[^/?#]+)(?=[?#]|$)/u, '$1/')
    : value;

interface SignIn {
  readonly server: Observation;
  /**
   * RFC 8414 documents of the authorization servers named by protected
   * resource metadata whose `resource` is this server's exact address.
   */
  readonly authorization: readonly { file: Observation; doc: Json }[];
  /** The same, from every protected resource metadata found for it. */
  readonly anyAuthorization: readonly { file: Observation; doc: Json }[];
  /** A protected resource metadata naming another resource, and that resource. */
  readonly mismatch: { file: Observation; resource: string } | null;
  /** A document it names never answered. */
  readonly unread: boolean;
}

/**
 * How an MCP server that asks for sign-in is signed into, as the scan read
 * it: the protected resource metadata its challenge or its server card
 * names (RFC 9728), and the authorization server metadata whose issuer that
 * names (RFC 8414).
 */
function signIn(bundle: CaptureBundle, server: Observation): SignIn {
  const named = challengedMetadata(server);
  const resources = metadataDoc(bundle, 'oauth.protected-resource').filter(
    ({ file }) =>
      file.requestedUrl === named ||
      metadata(file)?.expectedIdentifier === server.requestedUrl,
  );
  // The method: protected-resource metadata must identify the exact
  // requested endpoint (asana.com's names https://mcp.asana.com/ for
  // https://mcp.asana.com/mcp, 2026-11: fail).
  const matching = resources.filter(
    ({ doc }) =>
      withRootPath(doc.resource) === withRootPath(server.requestedUrl),
  );
  const other = resources.find(
    ({ doc }) => !matching.some((m) => m.doc === doc),
  );
  const issuersOf = (list: typeof resources) =>
    new Set(
      list.flatMap(({ doc }) =>
        strings(doc.authorization_servers) ? doc.authorization_servers : [],
      ),
    );
  const issuers = issuersOf(resources);
  const documents = metadataDoc(bundle, 'oauth.authorization-server');
  const byIssuer = (set: Set<string>) =>
    documents.filter(
      ({ doc }) => typeof doc.issuer === 'string' && set.has(doc.issuer),
    );
  const authorization = byIssuer(issuersOf(matching));
  const anyAuthorization = byIssuer(issuers);
  const unread =
    (named !== null &&
      !answered(
        bundle,
        'oauth.protected-resource',
        (o) => o.requestedUrl === named,
      )) ||
    [...issuers].some(
      (issuer) =>
        !answered(
          bundle,
          'oauth.authorization-server',
          (o) => metadata(o)?.expectedIdentifier === issuer,
        ),
    );
  return {
    server,
    authorization,
    anyAuthorization,
    mismatch:
      !matching.length && other
        ? { file: other.file, resource: String(other.doc.resource) }
        : null,
    unread,
  };
}

/**
 * The servers that ask for sign-in, or the outcome when none does. `open`
 * names the servers that answered without it.
 */
function signInServers(
  bundle: CaptureBundle,
  id: CatalogId,
  open: (connected: readonly Observation[]) => CheckOutcome,
  refuseIsNotApplicable = true,
):
  | { readonly found: readonly [SignIn, ...SignIn[]] }
  | { readonly done: CheckOutcome } {
  const all = servers(bundle);
  const [first, ...rest] = all
    .filter((s) => mcpAuthRequired(s.o))
    .map((s) => signIn(bundle, s.o));
  if (first) return { found: [first, ...rest] };
  const connected = all.filter((s) => s.connected).map((s) => s.o);
  if (connected.length) return { done: open(connected) };
  // A server that refuses without a 401 or a challenge and publishes no
  // OAuth metadata uses another kind of credential: the method calls the
  // OAuth checks not applicable to it.
  const refusing = all.filter(
    (s) =>
      s.o.response.status !== null &&
      [401, 402, 403].includes(s.o.response.status) &&
      !challengedMetadata(s.o) &&
      !metadataDoc(bundle, 'oauth.protected-resource').some(
        ({ file }) => metadata(file)?.expectedIdentifier === s.o.requestedUrl,
      ),
  );
  if (refuseIsNotApplicable && refusing.length)
    return {
      done: judged(
        id,
        NOT_APPLICABLE,
        'mcp_auth.other_credential',
        refusing.map((s) => s.o),
      ),
    };
  return {
    done: judged(
      id,
      COULDNT_CHECK,
      'collection.not_observed',
      all.map((s) => s.o),
    ),
  };
}

export const mcpAuthMechanism: Check = ({ bundle }) => {
  const read = signInServers(
    bundle,
    'mcp-auth-mechanism',
    // A public product server is not applicable; a public docs server
    // passes. The method does not publish how it tells a docs server, so
    // the product bar is applied.
    publicServer('mcp-auth-mechanism'),
    false,
  );
  if ('done' in read) return read.done;
  const { found } = read;
  const discovered = found.find((f) => f.authorization.length > 0);
  if (discovered)
    return judged(
      'mcp-auth-mechanism',
      PASSED,
      'mcp_auth.oauth_discovery',
      [discovered.server, ...discovered.authorization.map((a) => a.file)],
      { details: { url: discovered.server.requestedUrl } },
    );
  return unreadOr(found, 'mcp-auth-mechanism', () =>
    judged(
      'mcp-auth-mechanism',
      warning(1),
      'mcp_auth.no_oauth_discovery',
      [found[0].server],
      { details: { url: found[0].server.requestedUrl } },
    ),
  );
};

/** The method calls sign-in metadata not applicable to a server that asks for none. */
const publicServer = (id: CatalogId) => (connected: readonly Observation[]) =>
  judged(id, NOT_APPLICABLE, 'mcp_auth.public', connected);

export const mcpOauthMetadata: Check = ({ bundle }) => {
  const read = signInServers(
    bundle,
    'mcp-oauth-metadata',
    publicServer('mcp-oauth-metadata'),
  );
  if ('done' in read) return read.done;
  const { found } = read;
  for (const f of found) {
    const full = f.authorization.find((a) => complete(a.doc));
    if (full)
      return judged(
        'mcp-oauth-metadata',
        PASSED,
        'mcp_oauth.metadata',
        [full.file],
        { details: { issuer: String(full.doc.issuer) } },
      );
  }
  return unreadOr(found, 'mcp-oauth-metadata', () => {
    const mismatched = found.find((f) => f.mismatch);
    if (mismatched?.mismatch)
      return judged(
        'mcp-oauth-metadata',
        FAILED,
        'mcp_oauth.resource_mismatch',
        [mismatched.server, mismatched.mismatch.file],
        {
          details: {
            url: mismatched.server.requestedUrl,
            resource: mismatched.mismatch.resource,
          },
        },
      );
    const partial = found.flatMap((f) => f.authorization)[0];
    return partial
      ? judged('mcp-oauth-metadata', FAILED, 'mcp_oauth.incomplete', [
          partial.file,
        ])
      : judged(
          'mcp-oauth-metadata',
          FAILED,
          'mcp_oauth.none',
          found.map((f) => f.server),
        );
  });
};

export const mcpPkceS256: Check = ({ bundle }) => {
  const read = signInServers(
    bundle,
    'mcp-pkce-s256',
    publicServer('mcp-pkce-s256'),
  );
  if ('done' in read) return read.done;
  const { found } = read;
  const documents = found.flatMap((f) => f.anyAuthorization);
  const s256 = documents.find(
    ({ doc }) =>
      strings(doc.code_challenge_methods_supported) &&
      doc.code_challenge_methods_supported.includes('S256'),
  );
  if (s256)
    return judged('mcp-pkce-s256', PASSED, 'mcp_pkce.s256', [s256.file]);
  return unreadOr(found, 'mcp-pkce-s256', () =>
    documents[0]
      ? judged('mcp-pkce-s256', FAILED, 'mcp_pkce.missing', [documents[0].file])
      : judged(
          'mcp-pkce-s256',
          FAILED,
          'mcp_oauth.none',
          found.map((f) => f.server),
        ),
  );
};

/** RFC 8414's fields an agent needs to sign in by itself. */
function complete(doc: Json): boolean {
  return ['issuer', 'authorization_endpoint', 'token_endpoint'].every(
    (k) => typeof doc[k] === 'string',
  );
}

/** A metadata document never answered: nothing is concluded from its absence. */
function unreadOr(
  found: readonly SignIn[],
  id: CatalogId,
  read: () => CheckOutcome,
): CheckOutcome {
  const unread = found.find((f) => f.unread);
  return unread
    ? judged(id, COULDNT_CHECK, 'collection.not_observed', [unread.server])
    : read();
}

export const mcpAuthChecks: Partial<Record<CatalogId, Check>> = {
  'mcp-auth-mechanism': mcpAuthMechanism,
  'mcp-oauth-metadata': mcpOauthMetadata,
  'mcp-pkce-s256': mcpPkceS256,
};
