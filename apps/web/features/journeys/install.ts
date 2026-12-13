/**
 * What a customer pastes to install a source. The hosted script and the
 * collectors are the API's own (`{API}/agentrail.js`, `{API}/ingest/events`,
 * `{API}/ingest/otlp`), never the web app's, so each is built from the API's
 * origin.
 */

/** The API's origin, whatever path or trailing slash its URL was given with. */
function originOf(apiUrl: string): string {
  if (apiUrl === '/api') return apiUrl;
  const url = new URL(apiUrl);
  return url.pathname === '/api' ? `${url.origin}/api` : url.origin;
}

/**
 * The origins a site names whose calls carry the trace, from what an Admin
 * typed: each must be a full origin, since the script reads it as a URL and
 * one it cannot read would stop it starting.
 */
export function firstPartyOrigins(text: string): {
  readonly origins: readonly string[];
  readonly invalid: readonly string[];
} {
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const entry of text.split(/[\s,]+/u).filter(Boolean)) {
    if (!/^https?:\/\//u.test(entry) || !URL.canParse(entry)) {
      invalid.push(entry);
      continue;
    }
    const { origin } = new URL(entry);
    if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, invalid };
}

const attribute = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

/** The browser script's tag, with its public key and the site's API origins. */
export function browserSnippet(
  apiUrl: string,
  key: string,
  firstParty: readonly string[] = [],
): string {
  const parts = [
    `async src="${attribute(`${originOf(apiUrl)}/agentrail.js`)}"`,
    `data-key="${attribute(key)}"`,
    ...(originOf(apiUrl).endsWith('/api')
      ? [`data-collector="${attribute(`${originOf(apiUrl)}/ingest/browser`)}"`]
      : []),
    ...(firstParty.length > 0
      ? [`data-first-party="${attribute(firstParty.join(','))}"`]
      : []),
  ];
  return `<script ${parts.join(' ')}></script>`;
}

/**
 * The variables an edge or a server reads its secret and hash key from; the
 * edge and the backend SDKs' guides name the same two.
 */
export const SOURCE_VARIABLES = {
  secret: 'AGENTRAIL_SECRET',
  hashKey: 'AGENTRAIL_HASH_KEY',
} as const;

/** An edge or server source's secret and hash key, as environment variables. */
export function sourceEnvironment(secret: string, hashKey: string): string {
  return [
    `${SOURCE_VARIABLES.secret}=${secret}`,
    hashKeyEnvironment(hashKey),
  ].join('\n');
}

/** The workspace's hash key, as the environment variable a component reads. */
export function hashKeyEnvironment(hashKey: string): string {
  return `${SOURCE_VARIABLES.hashKey}=${hashKey}`;
}

/** The npm packages a customer installs, as published by agentrail-js. */
export const SDK_PACKAGES = {
  edge: 'agentrail-edge',
  browser: 'agentrail-browser',
} as const;

/** What a site on Vercel installs beside the edge: its `waitUntil`. */
export const VERCEL_FUNCTIONS_PACKAGE = '@vercel/functions';

export function installCommand(...names: readonly string[]): string {
  return `npm install ${names.join(' ')}`;
}

/**
 * The backend SDKs a server source takes, each with how it is installed and
 * the public guide that sets it up. Every one sends OTLP to the same route.
 */
export const SERVER_SDKS = [
  {
    id: 'node',
    install: 'npm install agentrail-node',
    guide: 'https://www.agentrail.co/docs/guides/journeys-node',
  },
  {
    id: 'go',
    install: 'go get github.com/agentrail-co/agentrail-go@latest',
    guide: 'https://www.agentrail.co/docs/guides/journeys-go',
  },
  {
    id: 'python',
    install: 'pip install agentrail-python',
    guide: 'https://www.agentrail.co/docs/guides/journeys-python',
  },
] as const;
export type ServerSdk = (typeof SERVER_SDKS)[number]['id'];

/**
 * The address a backend SDK is given as its collector endpoint: the SDKs add
 * `/v1/traces` and `/v1/logs` to it themselves.
 */
export function serverEndpoint(apiUrl: string): string {
  return `${originOf(apiUrl)}/ingest/otlp`;
}

/**
 * A Cloudflare Worker in front of the site, sending to the collector, with
 * the site's own host marked: the secret and key come from its environment,
 * never the code. The edge is made once, on the first request, so the
 * requests an isolate answers share calls to the collector.
 */
export function edgeWorker(apiUrl: string, host: string): string {
  return [
    `import { cloudflare, createEdge } from '${SDK_PACKAGES.edge}';`,
    '',
    'let edge;',
    '',
    'export default {',
    '  fetch(request, env, ctx) {',
    '    edge ??= createEdge({',
    '      collector: {',
    `        endpoint: '${originOf(apiUrl)}/ingest/events',`,
    `        secret: env.${SOURCE_VARIABLES.secret},`,
    '      },',
    `      hashKey: env.${SOURCE_VARIABLES.hashKey},`,
    `      hosts: { '${host}': 'query' },`,
    '    });',
    '    return edge.handle(request, cloudflare(ctx));',
    '  },',
    '};',
  ].join('\n');
}

/**
 * The address a Vercel example fetches the site from, written as something
 * nobody can deploy by mistake: only the customer knows an address of their
 * site that the middleware does not run on, and a guess that does not
 * resolve would fail every request.
 */
export const ORIGIN_HOST_PLACEHOLDER = 'YOUR_ORIGIN_HOST';

/**
 * Vercel Routing Middleware in front of the site, as the edge guide writes
 * it, with the same collector, environment and host as the Worker.
 * Middleware cannot change an answer it passes on, so `origin` fetches the
 * site itself, from the address the customer puts in the placeholder's
 * place.
 */
export function edgeMiddleware(apiUrl: string, host: string): string {
  return [
    '// middleware.ts, at the root of the project',
    `import { waitUntil } from '${VERCEL_FUNCTIONS_PACKAGE}';`,
    `import { createEdge, vercel } from '${SDK_PACKAGES.edge}';`,
    '',
    'const edge = createEdge({',
    '  collector: {',
    `    endpoint: '${originOf(apiUrl)}/ingest/events',`,
    `    secret: process.env.${SOURCE_VARIABLES.secret},`,
    '  },',
    `  hashKey: process.env.${SOURCE_VARIABLES.hashKey},`,
    `  hosts: { '${host}': 'query' },`,
    '});',
    '',
    'export default function middleware(request) {',
    '  return edge.handle(',
    '    request,',
    '    vercel({',
    '      waitUntil,',
    '      origin: (forwarded) => {',
    '        const url = new URL(forwarded.url);',
    `        // Replace ${ORIGIN_HOST_PLACEHOLDER} with an address of your site that this`,
    '        // middleware does not run on.',
    `        url.hostname = '${ORIGIN_HOST_PLACEHOLDER}';`,
    '        return fetch(new Request(url, forwarded));',
    '      },',
    '    }),',
    '  );',
    '}',
  ].join('\n');
}

/**
 * The browser script for a site that bundles it: started once a page, with
 * the browser source's public key, sending to the collector's browser route.
 */
export function browserModule(apiUrl: string, key: string): string {
  return [
    `import { start } from '${SDK_PACKAGES.browser}';`,
    '',
    'start({',
    `  key: '${key}',`,
    `  collector: '${originOf(apiUrl)}/ingest/browser',`,
    '});',
  ].join('\n');
}
