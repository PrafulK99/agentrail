import {
  type SimulationProductRequest,
  type SnapshotSurface,
  type WorkflowContent,
  type WorkflowSignal,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

/**
 * The requests a run's proxy container sends to the product before and after
 * the agent: seeds rendered from the workflow
 * version's content, and state reads from its `state_read` signals. Each
 * carries the placeholder, never the key: the proxy swaps it on the product's
 * hosts. Pure: the snapshot and the placeholder are handed in.
 */

/**
 * A product whose auth scheme names no rule here. Its run is left out of the
 * claim, reported by name, and the sweep requeues it.
 */
export class UnsupportedAuthSchemeError extends Error {
  override readonly name = 'UnsupportedAuthSchemeError';

  constructor(readonly scheme: string) {
    super(
      `Rendering a product request failed: no rule renders the auth scheme "${scheme}"`,
    );
  }
}

/** A seed, state read or MCP server that the snapshot cannot place. */
export class ProductRequestError extends Error {
  override readonly name = 'ProductRequestError';
}

/**
 * The auth header for a key (the user, 2026-11-04): `bearer` sends
 * `Authorization: Bearer <key>`, `basic` sends the key as the user name with
 * an empty password. The scheme is the snapshot's free text, read whole.
 */
export function authHeader(
  scheme: string,
  key: string,
): readonly [name: string, value: string] {
  switch (scheme.trim().toLowerCase()) {
    case 'bearer':
      return ['authorization', `Bearer ${key}`];
    case 'basic':
      return [
        'authorization',
        `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
      ];
    default:
      throw new UnsupportedAuthSchemeError(scheme);
  }
}

/**
 * Every exact form a test key travels in on a surface with this scheme, for
 * the record's secret marker: the key itself, and for `basic` the base64
 * credential `authHeader` builds, which a product echoing its request stores
 * whole and which holds no plain copy of the key.
 */
export function keySecretForms(
  scheme: string | undefined,
  key: string,
): readonly string[] {
  if (scheme?.trim().toLowerCase() !== 'basic') return [key];
  return [key, authHeader('basic', key)[1].slice('Basic '.length)];
}

/**
 * Where a seed is sent (the user, 2026-11-04): the surface's sandbox base
 * URL when it has one, because a test key usually works only there, and its
 * live one otherwise.
 */
export function baseUrlOf(surface: SnapshotSurface): string {
  const urls = surface.facts.base_url ?? [];
  const chosen =
    urls.find(({ value }) => value.environment === 'sandbox') ??
    urls.find(({ value }) => value.environment === 'live');
  if (!chosen) {
    throw new ProductRequestError(
      `the surface ${surface.key} has no base URL to send a seed to`,
    );
  }
  return chosen.value.url;
}

function schemeOf(surface: SnapshotSurface): string {
  const [scheme] = surface.facts.auth_scheme ?? [];
  if (!scheme) {
    throw new ProductRequestError(
      `the surface ${surface.key} has no auth scheme to send the key with`,
    );
  }
  return scheme.value.scheme;
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/**
 * Each seed in order: method and path from the operation fact it names, the
 * host from that surface's base URL, the auth header from its scheme with the
 * placeholder, and the body as JSON.
 */
export function seedRequests(input: {
  readonly seed: WorkflowContent['seed'];
  readonly surfaces: readonly SnapshotSurface[];
  readonly placeholder: string;
}): SimulationProductRequest[] {
  return input.seed.map((seed) => {
    const found = input.surfaces.flatMap((surface) =>
      (surface.facts.api_operation ?? [])
        .filter((fact) => fact.id === seed.operation)
        .map((fact) => ({ surface, operation: fact.value })),
    );
    const [match] = found;
    if (!match) {
      throw new ProductRequestError(
        `the seed ${seed.key} names operation ${seed.operation}, which the snapshot does not hold`,
      );
    }
    const [name, value] = authHeader(
      schemeOf(match.surface),
      input.placeholder,
    );
    return {
      method: match.operation.method.toUpperCase(),
      url: joinUrl(baseUrlOf(match.surface), match.operation.path),
      headers: {
        [name]: value,
        ...(seed.body === undefined
          ? {}
          : { 'content-type': 'application/json' }),
      },
      ...(seed.body === undefined ? {} : { body: JSON.stringify(seed.body) }),
    };
  });
}

type StateReadSignal = Extract<WorkflowSignal, { kind: 'state_read' }>;

/**
 * Each `state_read` signal of the content, keyed by the signal: its own
 * method, path and query, sent to the base URL a seed of the surface that
 * serves its host would go to (sandbox first), with that surface's auth
 * header.
 */
export function stateReadRequests(input: {
  readonly content: Pick<WorkflowContent, 'results'>;
  readonly surfaces: readonly SnapshotSurface[];
  readonly placeholder: string;
}): (SimulationProductRequest & { key: string })[] {
  const signals = input.content.results.flatMap((result) =>
    result.signals.filter(
      (signal): signal is StateReadSignal => signal.kind === 'state_read',
    ),
  );
  return signals.map((signal) => {
    // Found as generation found the host: a `host` fact, or the host of a
    // base URL for an API that names none. An address with no host matches
    // nothing here rather than failing the run.
    const surface = input.surfaces.find(
      (candidate) =>
        (candidate.facts.host ?? []).some(
          ({ value }) => value.host === signal.request.host,
        ) ||
        (candidate.facts.base_url ?? []).some(
          ({ value }) =>
            URL.canParse(value.url) &&
            new URL(value.url).host === signal.request.host,
        ),
    );
    if (!surface) {
      throw new ProductRequestError(
        `the state read ${signal.key} names host ${signal.request.host}, which no surface of the product serves`,
      );
    }
    const [name, value] = authHeader(schemeOf(surface), input.placeholder);
    // Sent where a seed would go: the run's test key and what the run
    // created live there, not on the host the signal was captured on. A
    // surface with no base URL has only that host.
    const url = parsedUrl(
      surface.facts.base_url?.length
        ? baseUrlOf(surface)
        : `https://${signal.request.host}`,
      surface,
    );
    url.pathname = signal.request.path;
    url.search = '';
    url.hash = '';
    for (const [field, fieldValue] of Object.entries(
      signal.request.query ?? {},
    )) {
      url.searchParams.set(field, fieldValue);
    }
    return {
      key: signal.key,
      method: signal.request.method.toUpperCase(),
      url: url.toString(),
      headers: { [name]: value },
    };
  });
}

/**
 * Where the proxy swaps the key: the API surface's hosts, the hosts of its
 * base URLs, which seeds go to (a sandbox host is often not a `host` fact),
 * and each remote MCP server that takes the key in a header, whether it is
 * preinstalled or the agent finds it. Each is read once, here, by the shared
 * `hostOf` (lower case, no port, no trailing dot), and one it names no host
 * for is dropped: the proxy compares the TLS server name with these exactly
 * and parses nothing, so no second parser can read a host fact
 * (`api.acme.com\@attacker.com`) as another host the key would go to.
 */
export function keySwapHosts(
  api: SnapshotSurface,
  surfaces: readonly SnapshotSurface[],
): string[] {
  const mcpHosts = surfaces.flatMap((surface) => {
    if (surface.kind !== 'mcp_server') return [];
    const [transport] = surface.facts.transport ?? [];
    const takesKey = (surface.facts.sign_in ?? []).some(
      ({ value }) => value.method === 'header',
    );
    return transport?.value.kind === 'remote' && takesKey
      ? [urlHostname(transport.value.url, surface)]
      : [];
  });
  return [
    ...new Set(
      [
        ...(api.facts.host ?? []).map(({ value }) => value.host),
        ...(api.facts.base_url ?? []).map(({ value }) =>
          urlHostname(value.url, api),
        ),
        ...mcpHosts,
      ].flatMap((host) => hostOf(host) ?? []),
    ),
  ];
}

/**
 * The hosts the network record keeps an exchange's headers and bodies on:
 * each host the workflow's request steps and request and state-read signals
 * name, which are the only requests judging reads a body of, when the run has
 * a workflow; and, with or without one, each host the product's API, web app
 * and MCP servers name, where run truth reads an MCP call's method, tool and
 * id from its body. Without ports and lowercased, as judging reads a
 * request's host. Its docs and website are not among them: the browser's
 * reads of those pages are kept as their status and size.
 */
export function productHosts(
  content: WorkflowContent | undefined,
  surfaces: readonly SnapshotSurface[],
): string[] {
  const named = [
    ...(content?.steps ?? []).flatMap((step) =>
      step.alternatives.flatMap(({ match }) =>
        match.kind === 'request' ? [match.host] : [],
      ),
    ),
    ...(content?.results ?? []).flatMap((result) =>
      result.signals.flatMap((signal) => {
        if (signal.kind === 'request') return [signal.host];
        if (signal.kind === 'state_read') return [signal.request.host];
        return [];
      }),
    ),
  ];
  const served = surfaces.flatMap((surface) => {
    if (!PRODUCT_SURFACES.has(surface.kind)) return [];
    const transports =
      surface.kind === 'mcp_server'
        ? (surface.facts.transport ?? []).flatMap(({ value }) =>
            value.kind === 'remote' ? [value.url] : [],
          )
        : [];
    return [
      ...(surface.facts.host ?? []).map(({ value }) => value.host),
      ...[
        ...(surface.facts.base_url ?? []).map(({ value }) => value.url),
        ...transports,
      ].flatMap((url) => (URL.canParse(url) ? [new URL(url).host] : [])),
    ];
  });
  // A vault host is free text: one that is empty, or only a port, names no
  // host any request has, and the claim's answer refuses an empty one.
  return [
    ...new Set(
      [...named, ...served]
        .map((host) => host.toLowerCase().replace(/:\d+$/, ''))
        .filter((host) => host !== ''),
    ),
  ];
}

/** The surfaces a run's requests reach the product through. */
const PRODUCT_SURFACES = new Set<SnapshotSurface['kind']>([
  'api',
  'web_app',
  'mcp_server',
]);

/**
 * A snapshot's address is free text, so one such as `/mcp` names no host:
 * that run cannot be built, and only that run.
 */
function parsedUrl(url: string, surface: SnapshotSurface): URL {
  try {
    return new URL(url);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new ProductRequestError(
      `the surface ${surface.key} names an address with no host`,
      { cause: error },
    );
  }
}

function urlHostname(url: string, surface: SnapshotSurface): string {
  return parsedUrl(url, surface).hostname;
}
