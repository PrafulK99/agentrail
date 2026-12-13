import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import {
  body,
  mediaType,
  readJson,
  successful,
  unavailable,
} from '../foundations/http.js';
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
import { mcpAnswered } from '../../domain/site-evidence.js';
import {
  NLWEB_STREAM_ACCEPT,
  OAUTH_AUTHORIZE_PATHS,
  PROBE_ACCEPT,
  agentAuthEndpoints,
  apiTargets,
  nlwebAskUrl,
  probe,
  probeAt,
  siteApiProbeUrl,
} from '../probes.js';
import { madeUpSegment, requestHeader } from '../site-reads.js';
import {
  landedOrigin,
  sandboxEnvironment,
} from '../foundations/site-file-checks.js';
import {
  apiDescription,
  metadataDoc,
  oauthProtectedResource,
  oauthSupport,
  operations,
  scopedPermissions,
  unreadMetadata,
} from './api-description-checks.js';
import { parseMetadataChallenges } from './challenges.js';
import { graphqlReads } from './graphql-checks.js';
import { metadata, object } from './metadata.js';

/** A probe that got an HTTP answer, whatever its status. */
const answered = (o: Observation) => o.response.status !== null;

/** JSON, or a JSON-based type (`application/problem+json`). */
const json = (o: Observation) => {
  const type = mediaType(o);
  return type === 'application/json' || type.endsWith('+json');
};

/** A probe the budget or a timeout cut off: it says nothing either way. */
const cutOff = (o: Observation) =>
  o.state === 'truncated' || /timeout|deadline/.test(o.reasonCode ?? '');

/**
 * The API probes: what the API description gives an agent to call (its base,
 * a made-up path under it, every GET that needs no parameter) and the root
 * and made-up path of the company's `api.` host.
 */
function apiProbes(bundle: CaptureBundle) {
  const { bases, calls } = apiTargets(bundle.observations);
  const get = (url: string) => probeAt(bundle.observations, url, 'GET');
  const madeUp = (base: string, o: Observation) =>
    base.replace(/\/$/, '') + '/' + madeUpSegment(o.attemptId);
  const callReads = calls.flatMap((u) => get(u) ?? []);
  const baseReads = bases.flatMap((b) => get(b) ?? []);
  const others = bundle.observations.filter((o) => {
    if (!probe(o) || o.request.method !== 'GET') return false;
    if (requestHeader(o, 'accept') !== PROBE_ACCEPT) return false;
    const url = new URL(o.requestedUrl);
    const apiHost =
      url.hostname.startsWith('api.') &&
      (url.pathname === '/' ||
        url.pathname === '/' + madeUpSegment(o.attemptId));
    return (
      apiHost || bases.some((b) => new URL(madeUp(b, o)).href === url.href)
    );
  });
  const all = [...new Set([...callReads, ...baseReads, ...others])];
  return { calls, callReads, baseReads, all, described: bases.length > 0 };
}

export const publicApi: Check = ({ bundle, checkAnswers }) => {
  // A GraphQL endpoint answers: with its schema, or by asking for sign-in,
  // which the method calls expected for agent access.
  const graphql = graphqlReads(bundle).find(
    (o) => successful(o) || [401, 403].includes(o.response.status ?? 0),
  );
  if (graphql)
    return judged('public-api', PASSED, 'public_api.graphql', [graphql], {
      details: { url: graphql.finalUrl },
    });
  // An NLWeb /ask that answers counts as an API that responds; one that asks
  // for a key counts only when the API description lists /ask.
  const ask = nlwebAnswer(bundle) ?? nlwebSignIn(bundle);
  if (ask)
    return judged('public-api', PASSED, 'public_api.nlweb', [ask], {
      details: { url: ask.requestedUrl, status: ask.response.status ?? 0 },
    });
  const api = apiProbes(bundle);
  if (!api.described) {
    // With no API description, the method passes an API it finds documented
    // in prose ("REST API documentation found at …get-started.md", or at
    // "…/docs/api/") and fails a site with no API surface: judged by the homepage question that asks
    // whether the company links its own API or developer documentation.
    // A description the scan could not finish reading may still be there.
    const description = apiDescription(bundle);
    if (description.kind === 'unread')
      return judged(
        'public-api',
        COULDNT_CHECK,
        'collection.unreadable',
        [description.file],
        { details: { cause: description.cause } },
      );
    const answer = checkAnswers?.answers['public-api-docs'];
    if (!answer)
      return judged('public-api', COULDNT_CHECK, 'check_answer.not_asked', []);
    if (answer.status === 'unanswered')
      return judged(
        'public-api',
        COULDNT_CHECK,
        'check_answer.unanswered',
        [],
        {
          details: { cause: answer.cause },
        },
      );
    return answer.answer === 'yes'
      ? judged('public-api', PASSED, 'public_api.documented', [])
      : judged('public-api', FAILED, 'public_api.none', []);
  }
  const endpoint = [...api.callReads, ...api.baseReads].find(
    (o) => answered(o) && o.state === 'complete',
  );
  if (endpoint)
    return judged('public-api', PASSED, 'public_api.reachable', [endpoint], {
      details: {
        url: endpoint.requestedUrl,
        status: endpoint.response.status ?? 0,
      },
    });
  // A description that marks every operation as needing a key earns the full
  // points too: the method's "endpoints require authentication".
  const keyed = everyOperationKeyed(bundle);
  if (keyed)
    return judged('public-api', PASSED, 'public_api.key_required', [keyed], {
      details: { url: keyed.finalUrl },
    });
  const sent = [...api.callReads, ...api.baseReads];
  if (!sent.length || sent.some(cutOff))
    return judged(
      'public-api',
      COULDNT_CHECK,
      'collection.not_observed',
      sent,
      sent.length ? {} : unanswered(bundle, '/openapi.json'),
    );
  return judged('public-api', warning(3), 'public_api.unconfirmed', sent);
};

/**
 * The API description, when every operation in it needs a key: its own
 * `security`, or the document's when it sets none, names at least one
 * requirement and none of them is the empty one (`{}`, sign-in optional).
 */
function everyOperationKeyed(bundle: CaptureBundle): Observation | null {
  const found = apiDescription(bundle);
  if (found.kind !== 'found') return null;
  const ops = operations(found.doc);
  const required = (security: unknown) =>
    Array.isArray(security) &&
    security.length > 0 &&
    security.every((r) => object(r) && Object.keys(r).length > 0);
  return ops.length > 0 &&
    ops.every(({ op }) =>
      required(op.security === undefined ? found.doc.security : op.security),
    )
    ? found.file
    : null;
}

/** The plain NLWeb ask, when it answered with NLWeb's JSON. */
function nlwebAnswer(bundle: CaptureBundle): Observation | null {
  const plain = probeAt(
    bundle.observations,
    nlwebAskUrl(landedOrigin(bundle), false),
    'GET',
  );
  if (!plain || !successful(plain) || !json(plain)) return null;
  const value = readJson(body(plain))?.value;
  // NLWeb answers with a results array, or the v0.55 `_meta` envelope naming
  // its response_type and version.
  return object(value) &&
    (Array.isArray(value.results) ||
      (object(value._meta) &&
        typeof value._meta.response_type === 'string' &&
        typeof value._meta.version === 'string'))
    ? plain
    : null;
}

/** Whether the API description lists an /ask operation. */
function describesAsk(bundle: CaptureBundle): boolean {
  const found = apiDescription(bundle);
  return (
    found.kind === 'found' &&
    operations(found.doc).some(({ path }) => /(?:^|\/)ask\/?$/u.test(path))
  );
}

/**
 * An /ask that refused with 401 or 403, when the API description lists
 * /ask: the method counts a key prompt there only then.
 */
function nlwebSignIn(bundle: CaptureBundle): Observation | null {
  if (!describesAsk(bundle)) return null;
  const origin = landedOrigin(bundle);
  return (
    [
      probeAt(bundle.observations, nlwebAskUrl(origin, false), 'GET'),
      probeAt(
        bundle.observations,
        nlwebAskUrl(origin, true),
        'GET',
        NLWEB_STREAM_ACCEPT,
      ),
    ].find((o) => o && [401, 403].includes(o.response.status ?? 0)) ?? null
  );
}

/**
 * What shows the scan reached a live API or MCP server, as the method's
 * "N/A unless" clause has it: an endpoint that answered (the API
 * description's calls and base, a GraphQL endpoint, an NLWeb /ask), a probe
 * answered with a sign-in challenge, or an MCP server that connected or
 * asked for sign-in. A mention in the docs does not count.
 */
export function liveSurface(bundle: CaptureBundle): Observation[] {
  const api = apiProbes(bundle);
  return [
    ...[...api.callReads, ...api.baseReads].filter(
      (o) => answered(o) && o.state === 'complete',
    ),
    ...graphqlReads(bundle).filter(
      (o) => successful(o) || [401, 403].includes(o.response.status ?? 0),
    ),
    ...[nlwebAnswer(bundle)].filter((o): o is Observation => o !== null),
    ...bundle.observations.filter(
      (o) =>
        probe(o) &&
        o.response.status === 401 &&
        o.response.headers.some((h) => h.name === 'www-authenticate'),
    ),
    ...bundle.observations.filter(mcpAnswered),
  ];
}

/** Whether the scan sent its probes or reached for an MCP server at all. */
const lookedForLiveSurface = (bundle: CaptureBundle) =>
  bundle.observations.some(
    (o) => probe(o) || metadata(o)?.operation === 'mcp.runtime',
  );

/**
 * Protected resource metadata, with the method's applicability: a pass
 * always counts; otherwise it is not applicable unless the scan reached a
 * live API or MCP server.
 */
export const oauthProtectedResourceWithProbes: Check = (input) => {
  const outcome = oauthProtectedResource(input);
  if (outcome.status === 'passed' || liveSurface(input.bundle).length)
    return outcome;
  if (!lookedForLiveSurface(input.bundle))
    return judged(
      'oauth-protected-resource',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(input.bundle, '/api'),
    );
  return judged(
    'oauth-protected-resource',
    NOT_APPLICABLE,
    'prm.no_live_surface',
    [],
  );
};

/**
 * A sandbox, judged only where something live answered, as the method gates
 * it: a sandbox found always counts; without a live API or MCP server the
 * check does not apply.
 */
export const sandboxEnvironmentWithProbes: Check = (input) => {
  const outcome = sandboxEnvironment(input);
  if (outcome.status === 'passed' || liveSurface(input.bundle).length)
    return outcome;
  if (!lookedForLiveSurface(input.bundle))
    return judged(
      'sandbox-environment',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(input.bundle, '/api'),
    );
  return judged(
    'sandbox-environment',
    NOT_APPLICABLE,
    'sandbox.no_live_surface',
    [],
  );
};

/**
 * OAuth support, with the method's third endpoint: an OAuth authorization
 * path that answers. A 404 or 410 means there is none; a refusal (403, 429,
 * a bot shield), a server error or no answer cannot say (square.com's bot
 * shield was "not counted against the site"); any other answer is an
 * endpoint there.
 */
export const oauthSupportWithProbes: Check = (input) => {
  const outcome = oauthSupport(input);
  if (outcome.status === 'passed') return outcome;
  const origin = landedOrigin(input.bundle);
  const reads = OAUTH_AUTHORIZE_PATHS.map((path) =>
    probeAt(input.bundle.observations, origin + path, 'GET'),
  );
  const sent = reads.filter((o): o is Observation => o !== undefined);
  const endpoint = sent.find(
    (o) =>
      o.state === 'complete' &&
      o.response.status !== null &&
      ![404, 410, 403, 429].includes(o.response.status) &&
      o.response.status < 500,
  );
  if (endpoint)
    return judged(
      'oauth-support',
      PASSED,
      'oauth.authorize_endpoint',
      [endpoint],
      {
        details: { url: endpoint.requestedUrl },
      },
    );
  if (outcome.status === 'couldnt_check') return outcome;
  const unclear = sent.find(
    (o) => ![404, 410].includes(o.response.status ?? 0),
  );
  if (sent.length < reads.length)
    return judged(
      'oauth-support',
      COULDNT_CHECK,
      'collection.not_observed',
      sent,
      unanswered(input.bundle, OAUTH_AUTHORIZE_PATHS[0]),
    );
  if (unclear)
    return judged(
      'oauth-support',
      COULDNT_CHECK,
      'collection.unreadable',
      [unclear],
      {
        details: {
          cause:
            unavailable(unclear) ??
            unclear.reasonCode ??
            'collection.not_observed',
        },
      },
    );
  return outcome;
};

export const jsonErrorResponses: Check = ({ bundle }) => {
  // The API probes, and the made-up path under the site's own /api/v1/: a
  // JSON 400 there passes.
  const all = [
    ...new Set([
      ...apiProbes(bundle).all,
      ...bundle.observations.filter(
        (o) =>
          probe(o) &&
          o.request.method === 'GET' &&
          requestHeader(o, 'accept') === PROBE_ACCEPT &&
          new URL(o.requestedUrl).href ===
            siteApiProbeUrl(new URL(o.requestedUrl).origin, o.attemptId),
      ),
    ]),
  ];
  const found = all.find((o) => answered(o) && json(o));
  if (found)
    return judged(
      'json-error-responses',
      PASSED,
      'json_errors.found',
      [found],
      {
        details: {
          url: found.requestedUrl,
          status: found.response.status ?? 0,
        },
      },
    );
  if (!all.length || all.some(cutOff))
    return judged(
      'json-error-responses',
      COULDNT_CHECK,
      'collection.not_observed',
      all,
      all.length ? {} : unanswered(bundle, '/'),
    );
  return judged('json-error-responses', FAILED, 'json_errors.none', all);
};

/**
 * The headers that earn the full points on a live answer: the IETF
 * RateLimit fields, and Retry-After, which the method names beside them.
 * The older X-RateLimit-* family is apart: its answers earned a warning.
 */
const IETF_RATE_LIMIT = new Set([
  'ratelimit',
  'ratelimit-policy',
  'ratelimit-limit',
  'ratelimit-remaining',
  'ratelimit-reset',
  'retry-after',
]);
const rateLimited = (o: Observation, test: (name: string) => boolean) =>
  o.response.headers.some((h) => test(h.name.toLowerCase()));
const legacy = (name: string) => name.startsWith('x-ratelimit');

/** Response headers the API description declares, by name. */
function declaredHeaders(bundle: CaptureBundle): string[] {
  const found = apiDescription(bundle);
  if (found.kind !== 'found') return [];
  const names = new Set<string>();
  const walk = (node: unknown, depth: number) => {
    if (depth > 64 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const value = node as Record<string, unknown>;
    if (object(value.headers))
      for (const name of Object.keys(value.headers))
        names.add(name.toLowerCase());
    for (const child of Object.values(value)) walk(child, depth + 1);
  };
  walk(found.doc.paths, 0);
  walk(found.doc.components, 0);
  return [...names];
}

export const rateLimitHeaders: Check = ({ bundle }) => {
  const rest = apiProbes(bundle).all.filter(answered);
  const ietf = rest.find((o) => rateLimited(o, (n) => IETF_RATE_LIMIT.has(n)));
  if (ietf)
    return judged('rate-limit-headers', PASSED, 'rate_limit.ietf', [ietf], {
      details: { url: ietf.requestedUrl },
    });
  // Rate-limit headers on a GraphQL introspection answer earn the full
  // points, X-RateLimit-* included, before older REST headers' partial ones:
  // the method passed a GraphQL endpoint for its x-ratelimit-complexity-*
  // headers.
  const graphql = graphqlReads(bundle).find((o) =>
    rateLimited(o, (n) => IETF_RATE_LIMIT.has(n) || legacy(n)),
  );
  if (graphql)
    return judged(
      'rate-limit-headers',
      PASSED,
      'rate_limit.graphql',
      [graphql],
      {
        details: { url: graphql.requestedUrl },
      },
    );
  const old = rest.find((o) => rateLimited(o, legacy));
  if (old)
    return judged(
      'rate-limit-headers',
      warning(1),
      'rate_limit.legacy',
      [old],
      {
        details: { url: old.requestedUrl },
      },
    );
  const probed = [...apiProbes(bundle).all, ...graphqlReads(bundle)];
  if (!probed.length || probed.some(cutOff))
    return judged(
      'rate-limit-headers',
      COULDNT_CHECK,
      'collection.not_observed',
      probed,
      probed.length ? {} : unanswered(bundle, '/'),
    );
  // Not seen on a live answer, but declared in the description: the method
  // gives part of the points.
  if (
    declaredHeaders(bundle).some((n) => IETF_RATE_LIMIT.has(n) || legacy(n))
  ) {
    const found = apiDescription(bundle);
    return judged(
      'rate-limit-headers',
      warning(1),
      'rate_limit.documented',
      found.kind === 'found' ? [found.file] : [],
    );
  }
  return judged('rate-limit-headers', FAILED, 'rate_limit.none', probed);
};

export const agentAuthWwwAuthenticate: Check = ({ bundle }) => {
  // Every API probe and the API description's own answer: the method lists
  // its probed addresses, the description among them.
  const candidates = bundle.observations.filter(
    (o) =>
      (probe(o) && o.request.method === 'GET') ||
      metadata(o)?.operation === 'api.description',
  );
  const hint = candidates.find(
    (o) =>
      o.response.status === 401 &&
      parseMetadataChallenges(
        o.response.headers
          .filter((h) => h.name === 'www-authenticate')
          .map((h) => h.value),
      ).challenges.some(
        (c) => c.scheme.toLowerCase() === 'bearer' && c.resourceMetadata,
      ),
  );
  if (hint)
    return judged(
      'agent-auth-www-authenticate',
      PASSED,
      'auth_hint.found',
      [hint],
      {
        details: { url: hint.requestedUrl },
      },
    );
  // A probe the budget cut off might have been the one with the hint.
  if (!candidates.some(probe) || candidates.some(cutOff))
    return judged(
      'agent-auth-www-authenticate',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/api'),
    );
  return judged(
    'agent-auth-www-authenticate',
    FAILED,
    'auth_hint.none',
    candidates,
    {
      details: { probed: candidates.length },
    },
  );
};

export const agentAuthEndpointsReachable: Check = ({ bundle }) => {
  const id = 'agent-auth-endpoints-reachable';
  const endpoints = agentAuthEndpoints(bundle.observations);
  if (!endpoints.length) {
    const servers = bundle.observations.filter(
      (o) => metadata(o)?.operation === 'oauth.authorization-server',
    );
    // Every scan asks the landed origin for its OpenID configuration: a
    // capture without that read never looked.
    if (!servers.length)
      return judged(
        id,
        COULDNT_CHECK,
        'collection.not_observed',
        [],
        unanswered(bundle, '/.well-known/openid-configuration'),
      );
    // Metadata that timed out or was cut off advertises nothing either way.
    const unread = unreadMetadata(
      bundle,
      id,
      'oauth.authorization-server',
      '/.well-known/openid-configuration',
    );
    if (unread) return unread;
    return judged(id, FAILED, 'agent_auth_endpoints.none', servers, {
      ...(servers.length
        ? {}
        : unanswered(bundle, '/.well-known/oauth-authorization-server')),
    });
  }
  const answers = endpoints.map((e) => ({
    ...e,
    o: probeAt(bundle.observations, e.url, 'OPTIONS'),
  }));
  const seen = answers.flatMap(({ o }) => (o ? [o] : []));
  // Any status but 404 means the advertised door is there, a server error
  // included; a 404, a name DNS does not know, a refused connection or no
  // answer means it does not respond.
  const reachable = ({ o }: (typeof answers)[number]) =>
    o !== undefined && o.response.status !== null && o.response.status !== 404;
  const responding = answers.filter(reachable);
  // A probe the scan did not send, or the budget cut off, might have
  // answered.
  const open = answers.filter(({ o }) => !o || cutOff(o));
  if (responding.length === answers.length)
    return judged(id, PASSED, 'agent_auth_endpoints.reachable', seen, {
      details: { count: answers.length },
    });
  if (open.length)
    return judged(
      id,
      COULDNT_CHECK,
      'collection.not_observed',
      seen,
      seen.length
        ? {}
        : unanswered(bundle, '/.well-known/oauth-authorization-server'),
    );
  const silent = answers.find((a) => !reachable(a));
  const details = { field: silent?.field ?? '', url: silent?.url ?? '' };
  if (responding.length)
    return judged(id, warning(1), 'agent_auth_endpoints.some', seen, {
      details: {
        ...details,
        count: responding.length,
        advertised: answers.length,
      },
    });
  return judged(id, FAILED, 'agent_auth_endpoints.stale', seen, { details });
};

export const authMdWalkthroughSimulation: Check = ({ bundle }) => {
  const id = 'auth-md-walkthrough-simulation';
  const authMd = wellKnownFile(bundle, 'auth.instructions', '/auth.md');
  if (!authMd)
    return judged(
      id,
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/auth.md'),
    );
  const cause = unavailable(authMd);
  if (cause && authMd.state !== 'missing')
    return judged(id, COULDNT_CHECK, 'collection.unreadable', [authMd], {
      details: { cause },
    });
  if (!successful(authMd))
    return judged(id, NOT_APPLICABLE, 'walkthrough.no_auth_md', [authMd]);
  // An HTML page answering /auth.md (an app shell): how the method reads it
  // is not settled by this PR's captures.
  if (mediaType(authMd) === 'text/html')
    return judged(id, COULDNT_CHECK, 'method.unpublished', [authMd]);
  // The scoring model's walkthrough (its "static" one): from auth.md,
  // through protected-resource metadata to authorization-server metadata, to
  // the agent_auth block that names where to register.
  const resources = metadataDoc(bundle, 'oauth.protected-resource');
  // Only an authorization server a protected resource names is on the
  // walkthrough's path (RFC 9728 authorization_servers); any other the scan
  // read belongs to some other chain.
  const named = new Set(
    resources.flatMap(({ doc }) =>
      Array.isArray(doc.authorization_servers)
        ? doc.authorization_servers.filter(
            (a): a is string => typeof a === 'string',
          )
        : [],
    ),
  );
  const servers = metadataDoc(bundle, 'oauth.authorization-server').filter(
    ({ doc }) => typeof doc.issuer === 'string' && named.has(doc.issuer),
  );
  // A metadata file the scan could not finish reading leaves the walk open.
  const unread =
    (!resources.length &&
      unreadMetadata(
        bundle,
        id,
        'oauth.protected-resource',
        '/.well-known/oauth-protected-resource',
      )) ||
    (resources.length > 0 &&
      !servers.length &&
      unreadMetadata(
        bundle,
        id,
        'oauth.authorization-server',
        '/.well-known/oauth-authorization-server',
      ));
  if (unread) return unread;
  if (!resources.length || !servers.length)
    return judged(id, FAILED, 'walkthrough.breaks', [
      authMd,
      ...[...resources, ...servers].map(({ file }) => file),
    ]);
  const files = [authMd, ...[...resources, ...servers].map(({ file }) => file)];
  const withBlock = servers.filter(({ doc }) => object(doc.agent_auth));
  const complete = withBlock.find(
    ({ doc }) =>
      object(doc.agent_auth) &&
      typeof doc.agent_auth.identity_endpoint === 'string',
  );
  if (complete)
    return judged(id, PASSED, 'walkthrough.complete', files, {
      details: { url: complete.file.finalUrl },
    });
  if (!withBlock.length)
    return judged(id, warning(1), 'walkthrough.no_agent_auth', files);
  // An agent_auth block without identity_endpoint: the published results
  // show neither case, so how it is scored is not known.
  return judged(id, COULDNT_CHECK, 'method.unpublished', files);
};

export const nlwebAsk: Check = ({ bundle }) => {
  const origin = landedOrigin(bundle);
  const plain = probeAt(bundle.observations, nlwebAskUrl(origin, false), 'GET');
  const stream = probeAt(
    bundle.observations,
    nlwebAskUrl(origin, true),
    'GET',
    NLWEB_STREAM_ACCEPT,
  );
  const sent = [plain, stream].filter((o): o is Observation => !!o);
  const answer = nlwebAnswer(bundle);
  if (answer) return judged('nlweb-ask', PASSED, 'nlweb.answers', [answer]);
  // A 401 or 403 at /ask passes only when the API description lists /ask
  // (a site whose description listed it passed; a refusal from a site whose
  // description did not failed).
  const signIn = nlwebSignIn(bundle);
  if (signIn) return judged('nlweb-ask', PASSED, 'nlweb.sign_in', [signIn]);
  if (!plain || cutOff(plain))
    return judged(
      'nlweb-ask',
      COULDNT_CHECK,
      'collection.not_observed',
      sent,
      sent.length ? {} : unanswered(bundle, '/ask'),
    );
  const refused = sent.find((o) => [401, 403].includes(o.response.status ?? 0));
  return judged(
    'nlweb-ask',
    FAILED,
    refused ? 'nlweb.refused_undescribed' : 'nlweb.none',
    sent,
    refused ? { details: { status: refused.response.status ?? 0 } } : {},
  );
};

export const nlwebStreaming: Check = ({ bundle }) => {
  const stream = probeAt(
    bundle.observations,
    nlwebAskUrl(landedOrigin(bundle), true),
    'GET',
    NLWEB_STREAM_ACCEPT,
  );
  if (!stream || cutOff(stream))
    return judged(
      'nlweb-streaming',
      COULDNT_CHECK,
      'collection.not_observed',
      stream ? [stream] : [],
      stream ? {} : unanswered(bundle, '/ask'),
    );
  if (successful(stream) && mediaType(stream) === 'text/event-stream')
    return judged('nlweb-streaming', PASSED, 'nlweb.streams', [stream]);
  // An /ask that asks for sign-in cannot show it streams: the method fails it.
  return judged(
    'nlweb-streaming',
    FAILED,
    stream.response.status === 401 ? 'nlweb.stream_sign_in' : 'nlweb.no_stream',
    [stream],
  );
};

/**
 * The API is open: every GET its description gives without a parameter
 * answered 2xx with no credentials, as the method's "zero-auth" verdicts
 * have it. Null when it is not, or nothing was called.
 */
export function keylessApi(bundle: CaptureBundle): Observation[] | null {
  const { calls, callReads } = apiProbes(bundle);
  if (!calls.length || callReads.length !== calls.length) return null;
  return callReads.every(successful) ? callReads : null;
}

/**
 * The sign-up paths whose plain GET answering 2xx the method counts as a
 * self-serve sign-up "verified live", as its results name them: /register,
 * /signup, /api/v1/agents/register and /api/agents/register.
 */
const LIVE_SIGN_UP_PATHS = [
  '/register',
  '/signup',
  '/api/v1/agents/register',
  '/api/agents/register',
] as const;

export const onboardingFriction: Check = ({ bundle, checkAnswers }) => {
  const id = 'onboarding-friction';
  const keyless = keylessApi(bundle);
  if (keyless)
    return judged(
      'onboarding-friction',
      PASSED,
      'onboarding.keyless',
      keyless,
      {
        details: { calls: keyless.length },
      },
    );
  // The method's verdicts: no free tier, self-serve keys or sandbox
  // described fails; described and a sign-up live passes; described, none
  // live, a warning.
  const answer = checkAnswers?.answers['onboarding-signals'];
  if (!answer) return judged(id, COULDNT_CHECK, 'check_answer.not_asked', []);
  if (answer.status === 'unanswered')
    return judged(id, COULDNT_CHECK, 'check_answer.unanswered', [], {
      details: { cause: answer.cause },
    });
  if (answer.answer === 'no') return judged(id, FAILED, 'onboarding.none', []);
  const origin = landedOrigin(bundle);
  const signUps = LIVE_SIGN_UP_PATHS.map((path) =>
    probeAt(bundle.observations, origin + path, 'GET'),
  );
  const live = signUps.find((o) => o && successful(o));
  if (live)
    return judged(id, PASSED, 'onboarding.live', [live], {
      details: { url: live.requestedUrl },
    });
  const read = signUps.filter((o): o is Observation => o !== undefined);
  if (read.length < signUps.length || read.some(cutOff))
    return judged(
      id,
      COULDNT_CHECK,
      'collection.not_observed',
      read,
      read.length ? {} : unanswered(bundle, LIVE_SIGN_UP_PATHS[0]),
    );
  return judged(id, warning(1), 'onboarding.not_live', read);
};

/**
 * Scoped permissions, with the method's "zero-auth service" pass: an API
 * every no-parameter GET of which answers without credentials needs no
 * scopes. Declared scopes still come first.
 */
export const scopedPermissionsWithProbes: Check = (input) => {
  const declared = scopedPermissions(input);
  if (declared.status === 'passed') return declared;
  const keyless = keylessApi(input.bundle);
  if (keyless)
    return judged('scoped-permissions', PASSED, 'scopes.zero_auth', keyless, {
      details: { calls: keyless.length },
    });
  return declared;
};

export const apiProbeChecks: Partial<Record<CatalogId, Check>> = {
  'public-api': publicApi,
  'json-error-responses': jsonErrorResponses,
  'rate-limit-headers': rateLimitHeaders,
  'agent-auth-www-authenticate': agentAuthWwwAuthenticate,
  'agent-auth-endpoints-reachable': agentAuthEndpointsReachable,
  'auth-md-walkthrough-simulation': authMdWalkthroughSimulation,
  'nlweb-ask': nlwebAsk,
  'nlweb-streaming': nlwebStreaming,
  'onboarding-friction': onboardingFriction,
  'scoped-permissions': scopedPermissionsWithProbes,
  'oauth-support': oauthSupportWithProbes,
  'oauth-protected-resource': oauthProtectedResourceWithProbes,
  'sandbox-environment': sandboxEnvironmentWithProbes,
};
