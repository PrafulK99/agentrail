import type { SdkSetupServiceKind } from '@agentrail/contracts';

import { JAVASCRIPT_SDK_VERSION } from '../sdk-packages.js';

/**
 * JavaScript and TypeScript, on agentrail-edge, agentrail-browser,
 * agentrail-node and agentrail-cli-sdk, ported from #514's
 * `playbooks/javascript.ts` (`d67be476d`) and brought to the SDK this pack
 * pins and the variables the public journeys guides name: #514
 * pinned 0.2.0 and named `AGENTRAIL_SOURCE_SECRET` and `AGENTRAIL_EDGE_TOKEN`,
 * which the guides no longer use. What the instructions insist on is what
 * setting up Agentrail's own website taught (agentrail-website #26). Each
 * section is given only when a service of its kind is being set up. Pure.
 */

/** npm's and Yarn's registries, and where Yarn itself comes from. */
export const JAVASCRIPT_REGISTRIES = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'repo.yarnpkg.com',
] as const;

const INSTALL = `# JavaScript and TypeScript

Every Agentrail package goes in at exactly ${JAVASCRIPT_SDK_VERSION}, pinned, with the package manager the repository already uses, so its lockfile stays correct. A service that already declares the package is moved to exactly ${JAVASCRIPT_SDK_VERSION}.

Read the repository first. Work out what serves its traffic: which framework, where it deploys, what already sits in front of it, how its pages and its servers reach each other. The goal is not to use every package; it is to capture what happens in this product.`;

function edge(collector: string): string {
  return `## Edge: agentrail-edge

In front of a site, every request becomes a step, including those from agents that never run JavaScript. Add it only on Cloudflare Workers or Vercel. On anything else, leave it out and say so in followUps.

Cloudflare, in the existing Worker, created once on the first request:

\`\`\`js
import { cloudflare, createEdge } from 'agentrail-edge';

let edge;

export default {
  fetch(request, env, ctx) {
    if (!env.AGENTRAIL_SECRET || !env.AGENTRAIL_HASH_KEY) return fetch(request);
    edge ??= createEdge({
      collector: { endpoint: '${collector}/ingest/events', secret: env.AGENTRAIL_SECRET },
      hashKey: env.AGENTRAIL_HASH_KEY,
      hosts: { 'docs.example.com': 'query' },
      service: 'docs',
    });
    return edge.handle(request, cloudflare(ctx));
  },
};
\`\`\`

If the Worker already has logic, keep it: the edge wraps what it does, and it does not replace it.

Vercel, in Routing Middleware. Add \`agentrail-edge\` and \`@vercel/functions\`. The file is \`middleware.ts\` at the project root, or \`proxy.ts\` exporting \`proxy\` in Next.js 16; follow the Next.js version the repository uses. Middleware cannot change an answer it passes on, so \`vercel({ waitUntil, origin })\` fetches the site itself, and \`origin\` must point at an address of the site this middleware does not run on: a fetch to the same address comes back through the middleware. If the repository shows no such address, leave the edge out and say why in followUps. With either variable unset, the middleware passes every request on untouched. If the repository already has middleware, compose with it: what it does must still happen, in the same order, for every request it handled before. If that file holds authentication, authorization or session logic, leave it alone, omit the edge, and say so in followUps.

Confirm the edge will really run. A root \`middleware.ts\` is Next.js's, and other frameworks can build straight past it: on Vercel, after building, check that \`.vercel/output\` holds it. If it does not, use what the framework offers instead, such as its adapter's edge middleware. If you cannot confirm it, take the edge out and say why in followUps. An edge that never runs is worse than none, because the person who merges it believes they have one.

Set in \`createEdge\`, from the service's plan above:
- \`hosts\`: each of the service's hosts, \`'query'\`, or \`'path'\` for a host whose calls an extra parameter would break.
- \`service\`: the service name.
- \`sessionCookieDomain\`: the session cookie domain, when the plan gives one. Give the browser script the same value.
- \`ignoreRequest\`: see Your own servers.

If an edge rewrites a request's path or query before it reaches the site, do it in the adapter's \`prepareOriginRequest(request)\`, which runs before the request is signed for the servers behind it. Do not record static files, images, fonts, or the platform's own paths, using the platform's matcher.`;
}

function browser(collector: string): string {
  return `## Browser: agentrail-browser

One tag in the \`<head>\` of the layout every page uses:

\`\`\`html
<script async src="${collector}/agentrail.js" data-key="..."></script>
\`\`\`

The key is the source's public key, \`ajp_…\`. When the service's plan above gives it, write it in as it is: it is public by design. When the plan names a variable instead, read that variable, which the framework exposes to pages, and render the tag only when it is set. A site that bundles its own scripts may use the package instead: \`start({ key, collector: '${collector}/ingest/browser', firstParty, service })\` from \`agentrail-browser\`, once a page, as early as it can run, with \`service\` the service name. The tag takes no name: a site set up with it is named by its host.

- \`data-first-party\`: each first-party host in the plan, as \`https://<host>\`, comma-separated. Each call a page makes to one carries the page's trace, which is how a page view joins the API call it made.
- An API listed there must allow \`traceparent\` in its CORS request headers, or browsers block the page's calls to it. The plan's contracts say which repository's pull request does that and must merge first. If the API is in this repository, allow it here too.
- \`data-session-domain\`: the session cookie domain, when the plan gives one.
- Leave \`data-behaviour\` and \`data-fingerprint\` off.`;
}

function server(collector: string): string {
  return `## Server: agentrail-node

Only for a Node 22 or later backend the repository owns. Otherwise leave it out and say so in followUps.

Create \`instrumentation.ts\` and load it before the application's HTTP modules, updating the start script with \`node --import\`. With either variable unset it does nothing, so the application starts as it did:

\`\`\`ts
import { init } from 'agentrail-node';

const secret = process.env.AGENTRAIL_SECRET;
const hashKey = process.env.AGENTRAIL_HASH_KEY;

export const agentrail =
  secret && hashKey
    ? await init({
        collector: { endpoint: '${collector}/ingest/otlp', secret },
        hashKey,
        serviceName: 'orders-api',
        outboundOrigins: [],
      })
    : null;
\`\`\`

- \`serviceName\`: the service name.
- \`outboundOrigins\`: only exact origins of this company's own services this one calls. The default is none.
- If the application already runs Sentry, Datadog or OpenTelemetry, keep their setup as it is; \`agentrail-node\` runs beside them.
- Call \`await agentrail?.shutdown()\` where the application already shuts down.

The edge and this package share \`AGENTRAIL_HASH_KEY\`: that is what lets the edge's step and the server's step join, for 60 seconds, so their clocks must be synchronized.

### Logs

If the application logs with Pino, add the hook, which leaves the logger's own output unchanged:

\`\`\`ts
import { pino } from 'agentrail-node/pino';
const logger = pinoLogger({ hooks: agentrail ? pino(agentrail) : undefined });
\`\`\`

Do not set \`logs.includeFields\`. If it logs with anything else, leave logs out and say so in followUps.

### MCP

If the backend serves \`@modelcontextprotocol/server\`, wrap its handler or transport and its callbacks with \`mcp({ client: agentrail })\` from \`agentrail-node/mcp\`: \`capture.handler\`, or \`capture.transport\` for one the application owns, then \`capture.tool('name', handler)\`, \`capture.resource\` and \`capture.prompt\`. Keep the original handler and callbacks when \`agentrail\` is null. Leave payload capture off.`;
}

const CLI = `## Command-line tool: agentrail-cli-sdk

For a Node 22 or later command-line tool that calls this company's own API. Call \`instrumentCli\` first thing, before the tool parses its arguments or makes a request, with \`name\` the service name, \`version\` the tool's own, and \`origins\` each host in the service's plan as \`https://<host>\`; then hand it the tool's framework: \`cli.commander(program)\`, \`.middleware(cli.yargs)\` for yargs, or \`cli.oclif\` as an oclif prerun hook. It needs no variable and makes no network call of its own. Never list an origin the company does not run.

The API it calls must read the mark: \`agentrail-node\` or \`agentrail-edge\` 0.4.0 or later. The plan's contracts say which repository's pull request does that and must merge first.`;

const OWN_SERVERS = `## Your own servers

A page rendered on the server that reads the site through the edge is not a visitor. Left in, these reads crowd out real journeys: on Agentrail's own website they were 85% of all events. If this product has any, have those calls send a header carrying \`AGENTRAIL_INTERNAL_SECRET\`, then leave them out with \`ignoreRequest\` on the edge and \`ignoreIncomingRequest\` in \`agentrail-node\`. Compare in constant time where the platform offers it. Never match on a user agent or an address.

Check that the secret is set before using it: unset, a request with no such header would match, and everything would go unrecorded. Agentrail issues no value for it: say in its \`where\` that the customer generates one.

## Consent

Find out what this site has promised. If it has a consent banner or a consent manager, follow what it says: when it promises analytics stays off until a visitor allows it, load the browser script only after they allow it, and on the edge keep \`agentrail_session\` off the answer for a visitor who has not allowed it, while still recording the request. A consent record that cannot be read counts as no consent.

If it has none, add none. Say in followUps that the site's privacy notice should cover this recording.`;

/** The sections for the kinds being set up, in a fixed order. */
export function javascriptPlaybook(input: {
  readonly kinds: ReadonlySet<SdkSetupServiceKind>;
  readonly collectorOrigin: string;
}): string {
  const { kinds, collectorOrigin } = input;
  return [
    INSTALL,
    ...(kinds.has('edge') ? [edge(collectorOrigin)] : []),
    ...(kinds.has('browser') ? [browser(collectorOrigin)] : []),
    ...(kinds.has('server') ? [server(collectorOrigin)] : []),
    ...(kinds.has('cli') ? [CLI] : []),
    ...(kinds.has('edge') || kinds.has('server') || kinds.has('browser')
      ? [OWN_SERVERS]
      : []),
  ].join('\n\n');
}
