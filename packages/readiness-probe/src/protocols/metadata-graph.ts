import type { Observation } from '@agentrail/readiness-contracts';
import {
  BODY_FROM,
  canonicalHttpUrl,
  parseLinkFields,
  ucpReferences,
  parseDocument,
  parseMarkdown,
  parseMetadataChallenges,
  parseApiCatalog,
  parseAuthMd,
  metadata,
  document,
  object,
  strings,
  inspectReferences,
  wellKnown,
  ardDiscoveryEntries,
  llmsMcpAddresses,
  mcpAddress,
  mcpCardValid,
  publicLinkUrl,
  body,
  notReached,
  successful,
  type MetadataOperation,
} from '@agentrail/agent-readiness';
import { takeBest } from '../crawl.js';
import { graphqlEndpoints } from '../http-client.js';
import { CaptureNotRecordedError } from '../errors.js';
import { collectMetadata } from './graphql.js';
import {
  stopReason,
  captureId,
  captured,
  type CollectionContext,
  type MetadataInput,
} from '../types.js';
interface Pending {
  input: MetadataInput;
  depth: number;
  core?: boolean;
}
/**
 * A page or link the scan never read (out of scope, refused by robots.txt, or
 * cut off by the budget): it counts neither way. A metadata request is never
 * one of these: if the budget cut it off, discovery is incomplete.
 */
const unreadPage = (o: Observation) => notReached(o) && metadata(o) === null;
/** An address that is an https origin and nothing more (`https://a.example`). */
function httpsOrigin(value: string): URL | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' &&
    value.replace(/\/$/, '').toLowerCase() === url.origin
    ? url
    : null;
}
interface Follow {
  operation: MetadataOperation;
  url: string;
  expected: string | null;
  advertised: boolean;
}
/**
 * What a site's own poppy.json leads to. Its domain's protected resource
 * metadata names its issuer (PAP 1.0, 3.2), asked for as the root probe
 * asks, so a 404 there (no issuer) is no broken link. Each API it lists is
 * read as an agent choosing one would: an OpenAPI description, or an MCP
 * server and that server's own protected resource metadata (RFC 9728),
 * also asked for as a probe, since a server without sign-in has none.
 */
function papReferences(doc: Record<string, unknown>): Follow[] {
  const follows: Follow[] = [];
  const organization = doc.organization;
  const domain =
    object(organization) && typeof organization.domain === 'string'
      ? organization.domain.toLowerCase()
      : null;
  if (
    domain &&
    URL.canParse(`https://${domain}/`) &&
    new URL(`https://${domain}/`).host === domain
  )
    follows.push({
      operation: 'oauth.protected-resource',
      url: wellKnown(`https://${domain}/`, 'oauth.protected-resource'),
      expected: `https://${domain}/`,
      advertised: false,
    });
  for (const api of Array.isArray(doc.apis) ? doc.apis : []) {
    if (!object(api) || typeof api.url !== 'string' || !URL.canParse(api.url))
      continue;
    if (api.type === 'openapi')
      follows.push({
        operation: 'api.description',
        url: api.url,
        expected: null,
        advertised: true,
      });
    if (api.type === 'mcp')
      follows.push(
        {
          operation: 'mcp.runtime',
          url: api.url,
          expected: null,
          advertised: true,
        },
        {
          operation: 'oauth.protected-resource',
          url: wellKnown(api.url, 'oauth.protected-resource'),
          expected: api.url,
          advertised: false,
        },
      );
  }
  return follows;
}
/**
 * An issuer that lists a host whose poppy.json the scan read is that site's
 * PAP issuer (PAP 1.0, 3.2): each other domain it lists is one Company with
 * it, so that domain's poppy.json and protected resource metadata are read,
 * as the pap-cross-protocol and pap-issuer-binding checks need. The site's
 * own poppy.json is a root probe, so it is read before any issuer metadata
 * a protected resource metadata file leads to.
 */
function papOtherDomains(
  doc: Record<string, unknown>,
  papHosts: ReadonlySet<string>,
): Follow[] {
  if (typeof doc.issuer !== 'string' || !strings(doc.protected_resources))
    return [];
  const issuer = doc.issuer;
  const origins = doc.protected_resources
    .map(httpsOrigin)
    .filter((url): url is URL => url !== null);
  if (!origins.some((url) => papHosts.has(url.host))) return [];
  return origins
    .filter((url) => !papHosts.has(url.host))
    .flatMap((url): Follow[] => [
      {
        operation: 'pap.discovery',
        url: new URL('/.well-known/poppy.json', url).href,
        expected: issuer,
        advertised: true,
      },
      {
        operation: 'oauth.protected-resource',
        url: wellKnown(url.href, 'oauth.protected-resource'),
        expected: url.href,
        advertised: false,
      },
    ]);
}
/**
 * @param papHosts the hosts whose own poppy.json the scan has read; a link
 * from a host's poppy.json adds its host here.
 */
function links(
  o: Observation,
  papHosts: Set<string>,
): { items: MetadataInput[]; complete: boolean } {
  const items: MetadataInput[] = [];
  let complete = !o.response.headers.some(
    (h) =>
      [
        'x-agentrail-link-coverage',
        'x-agentrail-challenge-coverage',
        'x-agentrail-metadata-coverage',
      ].includes(h.name) && h.value === 'incomplete',
  );
  function add(
    operation: MetadataOperation,
    url: string,
    contextUrl = o.finalUrl,
    expectedIdentifier: string | null = null,
    advertised = true,
    discoveryHint?: MetadataInput['discoveryHint'],
    declaredType?: string,
  ) {
    const safe = publicLinkUrl(url),
      context = publicLinkUrl(contextUrl);
    if (!safe || !context) {
      complete = false;
      return;
    }
    items.push({
      operation,
      url: safe,
      contextUrl: context,
      expectedIdentifier,
      sourceObservationId: o.id,
      surfaceIds: o.surfaceIds,
      advertised,
      ...(discoveryHint ? { discoveryHint } : {}),
      ...(declaredType ? { declaredType } : {}),
    });
  }
  function relation(
    url: string,
    rels: readonly string[],
    context: string,
    type = '',
  ) {
    if (rels.includes('ucp')) add('commerce.ucp', url, context);
    if (rels.includes('acp')) add('commerce.acp', url, context);
    if (type === 'application/http-message-signatures-directory+json')
      add('bot.directory', url, context);
    if (rels.includes('ard') || rels.includes('ai-catalog'))
      add(
        'ard.manifest',
        url,
        context,
        null,
        true,
        rels.includes('ai-catalog') ? 'legacy-ai-catalog' : undefined,
      );
    if (
      rels.includes('mcp-server-card') ||
      type === 'application/mcp-server-card+json' ||
      new URL(url).pathname === '/.well-known/mcp/server-card'
    )
      add(
        'mcp.card',
        url,
        context,
        null,
        true,
        new URL(url).pathname === '/.well-known/mcp/server-card'
          ? 'legacy-server-card'
          : undefined,
      );
    if (
      rels.includes('agent-card') ||
      type === 'application/a2a-agent-card+json'
    )
      add('a2a.card', url, context);
    if (rels.includes('mcp')) {
      add('mcp.runtime', url, context);
      const card = new URL(url);
      card.pathname = card.pathname.replace(/\/$/, '') + '/server-card';
      add('mcp.card', card.href, url, null, false);
    }
    if (
      rels.includes('agent-skill') ||
      new URL(url).pathname.endsWith('/SKILL.md')
    )
      add('agent.skill', url, context);
    if (rels.includes('api-catalog')) add('api.catalog', url, context);
    if (rels.includes('service-desc'))
      add(
        type.includes('graphql') ? 'graphql.introspection' : 'api.description',
        url,
        context,
        null,
        true,
        undefined,
        type,
      );
    if (rels.includes('oauth-protected-resource'))
      add('oauth.protected-resource', url, context, context);
    if (rels.includes('auth') || new URL(url).pathname.endsWith('/auth.md'))
      add('auth.instructions', url, context);
  }
  const headerLinks = parseLinkFields(
    o.response.headers.filter((h) => h.name === 'link').map((h) => h.value),
    o.finalUrl,
  );
  complete &&= headerLinks.complete;
  for (const link of headerLinks.links)
    relation(
      link.url,
      link.relations,
      link.context,
      link.parameters.find((p) => p.name === 'type')?.value,
    );
  const challenges = parseMetadataChallenges(
    o.response.headers
      .filter((h) => h.name === 'www-authenticate')
      .map((h) => h.value),
  );
  complete &&= challenges.complete;
  for (const challenge of challenges.challenges)
    if (challenge.resourceMetadata)
      add(
        'oauth.protected-resource',
        challenge.resourceMetadata,
        o.finalUrl,
        o.requestedUrl,
      );
  if (
    o.kind !== 'browser' &&
    new URL(o.finalUrl).pathname === '/robots.txt' &&
    o.state === 'complete'
  ) {
    const text = body(o);
    if (text.length > 5242880) complete = false;
    else
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s*Agentmap\s*:\s*(\S+)/i.exec(line);
        if (match?.[1]) add('ard.manifest', match[1]);
      }
  }
  const type =
    o.response.headers.find((h) => h.name === 'content-type')?.value ?? '';
  const meta = metadata(o);
  const operation = meta?.operation;
  // An answer that is not a success has no body to crawl, so nothing more is
  // to be found there, and a page the scan never read counts neither way. A
  // request that got no answer, a metadata request the budget cut off
  // included, may have hidden something.
  if (!successful(o))
    return {
      items,
      complete: complete && (o.reasonCode === null || unreadPage(o)),
    };
  // An MCP server the origin's llms.txt names is handshaken with, as an agent
  // reading it would connect (example.com names mcp.example.com/mcp).
  if (
    o.kind === 'http' &&
    new URL(o.finalUrl).pathname === '/llms.txt' &&
    !type.includes('text/html')
  )
    for (const url of llmsMcpAddresses(body(o))) add('mcp.runtime', url);
  if (type.includes('text/html')) {
    const parsed = parseDocument(body(o), o.finalUrl);
    complete &&= parsed.complete;
    for (const link of parsed.links)
      relation(link.url, link.relations, o.finalUrl, link.type);
  }
  if (type.includes('markdown')) {
    const parsed = parseMarkdown(body(o));
    complete &&= parsed.complete;
    for (const link of parsed.links)
      if (URL.canParse(link, o.finalUrl))
        relation(new URL(link, o.finalUrl).href, [], o.finalUrl);
  }
  if (operation === 'commerce.ucp') {
    const parsed = document(o);
    if (parsed.reason) complete = false;
    else
      for (const url of ucpReferences(parsed.value))
        add('commerce.reference', url, o.finalUrl);
  }
  if (operation === 'mcp.card' || operation === 'ard.manifest') {
    const parsed = document(o);
    if (parsed.reason || !object(parsed.value)) complete = false;
    else if (operation === 'mcp.card') {
      if (!mcpCardValid(parsed.value)) {
        // An older card names its server in url (or serverUrl) beside its
        // transport, as mailer.example's does; agents connect to it all the same.
        const legacy = [parsed.value.url, parsed.value.serverUrl].find(
          (u): u is string => typeof u === 'string',
        );
        if (
          legacy &&
          (parsed.value.transport === undefined ||
            parsed.value.transport === 'streamable-http')
        )
          add('mcp.runtime', legacy);
        // Its authentication block may name the protected resource metadata.
        const auth = parsed.value.authentication;
        if (
          object(auth) &&
          typeof auth.protected_resource_metadata === 'string'
        )
          add(
            'oauth.protected-resource',
            auth.protected_resource_metadata,
            o.finalUrl,
            typeof auth.resource === 'string' ? auth.resource : null,
          );
        complete = false;
        return { items, complete };
      }
      if (Array.isArray(parsed.value.remotes))
        for (const remote of parsed.value.remotes) {
          if (
            !object(remote) ||
            remote.type !== 'streamable-http' ||
            typeof remote.url !== 'string' ||
            /[{}]/.test(remote.url) ||
            remote.headers !== undefined ||
            remote.variables !== undefined
          ) {
            complete = false;
            continue;
          }
          if (
            Array.isArray(remote.supportedProtocolVersions) &&
            !remote.supportedProtocolVersions.some(
              (v) => v === '2025-11-25' || v === '2026-07-28',
            )
          ) {
            complete = false;
            continue;
          }
          add('mcp.runtime', remote.url);
        }
    } else {
      const entries = ardDiscoveryEntries(parsed.value);
      if (!entries) complete = false;
      for (const entry of entries ?? []) {
        if (typeof entry.url !== 'string') continue;
        const target =
          entry.type === 'application/mcp-server-card+json'
            ? 'mcp.card'
            : entry.type === 'application/a2a-agent-card+json'
              ? 'a2a.card'
              : entry.type === 'text/markdown'
                ? 'agent.skill'
                : null;
        if (target) add(target, entry.url);
        // An entry whose url is an MCP server's address names that server.
        else if (mcpAddress(entry.url)) add('mcp.runtime', entry.url);
        else complete = false;
      }
    }
  }
  if (operation === 'api.catalog') {
    const parsed = parseApiCatalog(o);
    complete &&= !parsed.reason;
    for (const link of parsed.links)
      relation(link.url, [link.relation], link.context, link.type ?? '');
  }
  if (
    operation === 'oauth.protected-resource' ||
    operation === 'oauth.authorization-server'
  ) {
    const parsed = document(o);
    if (parsed.reason || !object(parsed.value)) complete = false;
    else {
      if (
        operation === 'oauth.protected-resource' &&
        strings(parsed.value.authorization_servers)
      )
        for (const issuer of parsed.value.authorization_servers) {
          if (!URL.canParse(issuer)) {
            complete = false;
            continue;
          }
          add(
            'oauth.authorization-server',
            wellKnown(issuer, 'oauth.authorization-server'),
            o.finalUrl,
            issuer,
          );
        }
      // An issuer that lists a host whose poppy.json the scan read is that
      // site's PAP issuer: each other domain it lists is read too.
      if (operation === 'oauth.authorization-server')
        for (const item of papOtherDomains(parsed.value, papHosts))
          add(
            item.operation,
            item.url,
            o.finalUrl,
            item.expected,
            item.advertised,
          );
      if (
        object(parsed.value.agent_auth) &&
        typeof parsed.value.agent_auth.skill === 'string'
      )
        add('auth.instructions', parsed.value.agent_auth.skill);
    }
  }
  // The site's own poppy.json (a Personal Agent Protocol document; one
  // another domain's issuer led to names that issuer, and leads nowhere).
  if (operation === 'pap.discovery' && meta?.expectedIdentifier === null) {
    papHosts.add(new URL(o.finalUrl).host);
    const parsed = document(o);
    if (parsed.reason || !object(parsed.value)) complete = false;
    else
      for (const item of papReferences(parsed.value))
        add(
          item.operation,
          item.url,
          o.finalUrl,
          item.expected,
          item.advertised,
        );
  }
  if (meta?.operation === 'auth.instructions') {
    const parsed = parseAuthMd(body(o));
    complete &&= parsed.complete;
    for (const example of parsed.examples) {
      if (example.field === 'issuer')
        add(
          'oauth.authorization-server',
          wellKnown(example.value, 'oauth.authorization-server'),
          o.finalUrl,
          example.value,
        );
      if (example.field === 'resource')
        add(
          'oauth.protected-resource',
          wellKnown(example.value, 'oauth.protected-resource'),
          o.finalUrl,
          example.value,
        );
      if (example.field === 'resource_metadata')
        add(
          'oauth.protected-resource',
          example.value,
          o.finalUrl,
          meta.expectedIdentifier,
        );
    }
  }
  return { items, complete };
}

export async function collectMetadataGraph(
  sources: readonly Observation[],
  context: CollectionContext,
  options: {
    surfaceUrls?: readonly string[];
    /**
     * Later stages, in order: each is handed what the scan has so far, and
     * what it adds is followed like any source before the next one runs.
     * A stage may hand each observation to `seed` as it captures it, so its
     * links are read then, inside the budget; whatever it returns unseeded
     * is read when it ends.
     */
    stages?: readonly ((
      soFar: readonly Observation[],
      seed: (observation: Observation) => void,
    ) => Promise<readonly Observation[]>)[];
  } = {},
): Promise<{ observations: Observation[]; complete: boolean }> {
  const observations: Observation[] = [...sources],
    pending: Pending[] = [],
    associations = new Set<string>(),
    captureAssociations = new Map<string, Observation[]>(),
    callers = new Map(
      sources.map((source) => [
        source.id,
        JSON.stringify([source.id, source.surfaceIds]),
      ]),
    ),
    collected = new Map<
      string,
      { observation: Observation; callers: Set<string> }
    >();
  let complete = true;
  const incomplete = new Set<string>();
  const surfaceCounts = new Map<string, number>();
  const papHosts = new Set<string>();
  function expand(o: Observation, depth: number) {
    const parsed = links(o, papHosts);
    if (!parsed.complete) {
      incomplete.add(o.id);
      complete = false;
    }
    pending.push(...parsed.items.map((input) => ({ input, depth })));
  }
  // Reference meaning belongs to the versioned description root, not to a
  // standalone external document (which may be an Example Object or a map).
  // Reinspect against this capture only as targets arrive, preserving each
  // reference source and its final URL. Missing targets remain pending until
  // the final pass; they must not permanently poison a satisfiable graph.
  //
  // A capture and its aliases (one per page that linked the file) share one
  // body and one set of associations, which every reference is pushed for:
  // so each capture is read once per pass, and parsed once per scan.
  // Reading every alias every pass grew with the square of the aliases:
  // surrealdb.com's 518 KB YAML description, 114 ms a parse, was recorded
  // 111 times, and the scan spent its budget and more parsing it.
  const descriptions = new Map<Observation[], ReturnType<typeof document>>();
  function expandReferences(depth: number, final = false) {
    const read = new Set<Observation[]>();
    for (const root of observations) {
      if (
        !['api.description', 'commerce.acp'].includes(
          metadata(root)?.operation ?? '',
        )
      )
        continue;
      const group = captureAssociations.get(root.id) ?? [root];
      if (read.has(group)) continue;
      read.add(group);
      const parsed = descriptions.get(group) ?? document(root, true);
      descriptions.set(group, parsed);
      // A service-desc link can lead to another kind of description (an
      // agents.json, a webmcp.json): it has no OpenAPI references to follow.
      if (
        !parsed.reason &&
        object(parsed.value) &&
        !('openapi' in parsed.value) &&
        !('swagger' in parsed.value)
      )
        continue;
      const refs = parsed.reason
        ? null
        : inspectReferences(parsed.value, root, { observations });
      if (final && (parsed.reason || refs?.reason)) {
        for (const member of group) incomplete.add(member.id);
        complete = false;
      }
      if (final || !refs) continue;
      for (const edge of refs.edges) {
        const source = observations.find(
          (o) => o.id === edge.sourceObservationId,
        );
        const url = publicLinkUrl(edge.url),
          contextUrl = publicLinkUrl(edge.contextUrl);
        if (!source || !url || !contextUrl) {
          for (const member of group) incomplete.add(member.id);
          complete = false;
          continue;
        }
        for (const associated of captureAssociations.get(source.id) ?? [
          source,
        ]) {
          pending.push({
            depth,
            input: {
              operation: 'api.schema-reference',
              url,
              contextUrl,
              expectedIdentifier: null,
              sourceObservationId: associated.id,
              surfaceIds: associated.surfaceIds,
              advertised: true,
            },
          });
        }
      }
    }
  }
  const probed = new Set<string>();
  function seedSources(added: readonly Observation[]) {
    for (const source of added) {
      if (source.kind === 'dns') {
        if (source.payload.queryName.startsWith('_entries._agents.')) {
          incomplete.add(source.id);
          complete = false;
        }
        continue;
      }
      expand(source, 0);
      if (
        metadata(source) ||
        (options.surfaceUrls &&
          !options.surfaceUrls.some(
            (url) =>
              canonicalHttpUrl(url) === canonicalHttpUrl(source.requestedUrl),
          )) ||
        // The entry address read again (as each agent, as Markdown) asks
        // for nothing new: the root files are probed once per address.
        probed.has(canonicalHttpUrl(source.requestedUrl))
      )
        continue;
      probed.add(canonicalHttpUrl(source.requestedUrl));
      // poppy.json first, on the host the entry page landed on and on the
      // host the scan was asked for when that is another (a www or apex
      // sibling: PAP reads the requested host). Read before every other
      // probe, so the hosts that serve one are known when an issuer's
      // metadata lists them.
      for (const contextUrl of new Set([
        source.finalUrl,
        ...(new URL(source.requestedUrl).origin ===
        new URL(source.finalUrl).origin
          ? []
          : [source.requestedUrl]),
      ]))
        pending.push({
          depth: 0,
          core: true,
          input: {
            operation: 'pap.discovery',
            url: new URL('/.well-known/poppy.json', contextUrl).href,
            expectedIdentifier: null,
            sourceObservationId: source.id,
            contextUrl,
            surfaceIds: source.surfaceIds,
            advertised: false,
          },
        });
      for (const [operation, url, expectedIdentifier, discoveryHint] of [
        [
          'commerce.ucp',
          new URL('/.well-known/ucp', source.finalUrl).href,
          null,
        ],
        // ACP's discovery file: the acp-support check reads its dated
        // protocol version.
        [
          'commerce.acp-discovery',
          new URL('/.well-known/acp.json', source.finalUrl).href,
          null,
        ],
        [
          'api.catalog',
          new URL('/.well-known/api-catalog', source.finalUrl).href,
          null,
        ],
        ['auth.instructions', new URL('/auth.md', source.finalUrl).href, null],
        [
          'a2a.card',
          new URL('/.well-known/agent-card.json', source.finalUrl).href,
          null,
        ],
        [
          'ard.manifest',
          new URL('/.well-known/ard.json', source.finalUrl).href,
          null,
        ],
        [
          'ard.manifest',
          new URL('/.well-known/ai-catalog.json', source.finalUrl).href,
          null,
          'legacy-ai-catalog',
        ],
        ...['/openapi.json', '/openapi.yaml', '/swagger.json'].map((path) => [
          'api.description',
          new URL(path, source.finalUrl).href,
          null,
        ]),
        ...[
          '/.well-known/mcp/server-card',
          '/.well-known/mcp/server-card.json',
        ].map((path) => [
          'mcp.card',
          new URL(path, source.finalUrl).href,
          null,
          'legacy-server-card',
        ]),
        [
          'bot.directory',
          new URL(
            '/.well-known/http-message-signatures-directory',
            source.finalUrl,
          ).href,
          null,
        ],
        [
          'oauth.authorization-server',
          new URL('/.well-known/openid-configuration', source.finalUrl).href,
          new URL(source.finalUrl).origin,
        ],
        ...(new URL(source.finalUrl).protocol === 'https:'
          ? [
              [
                'oauth.protected-resource',
                wellKnown(source.finalUrl, 'oauth.protected-resource'),
                source.finalUrl,
              ],
            ]
          : []),
      ] as [
        MetadataOperation,
        string,
        string | null,
        MetadataInput['discoveryHint']?,
      ][])
        pending.push({
          depth: 0,
          core: true,
          input: {
            operation,
            url,
            expectedIdentifier,
            sourceObservationId: source.id,
            contextUrl: source.finalUrl,
            surfaceIds: source.surfaceIds,
            advertised: false,
            ...(discoveryHint ? { discoveryHint } : {}),
          },
        });
      // The server card beside the entry address, which is asked for an MCP
      // handshake too: where the address is, not where its page landed.
      const card = new URL(source.requestedUrl);
      card.pathname = card.pathname.replace(/\/$/, '') + '/server-card';
      pending.push({
        depth: 0,
        core: true,
        input: {
          operation: 'mcp.card',
          url: card.href,
          expectedIdentifier: null,
          sourceObservationId: source.id,
          contextUrl: source.requestedUrl,
          surfaceIds: source.surfaceIds,
          advertised: false,
        },
      });
      // Each GraphQL endpoint the entry address could have is asked to
      // describe itself.
      for (const url of graphqlEndpoints(source.requestedUrl))
        pending.push({
          depth: 0,
          core: true,
          input: {
            operation: 'graphql.introspection',
            url,
            expectedIdentifier: null,
            sourceObservationId: source.id,
            contextUrl: source.requestedUrl,
            surfaceIds: source.surfaceIds,
            advertised: false,
          },
        });
    }
  }
  seedSources(sources);
  expandReferences(0);
  async function drain(): Promise<void> {
    const sampled = (item: Pending) =>
      item.input.surfaceIds.length
        ? Math.min(
            ...item.input.surfaceIds.map((id) => surfaceCounts.get(id) ?? 0),
          )
        : 0;
    const rank = (a: Pending, b: Pending) =>
      Number(!!b.core) - Number(!!a.core) ||
      sampled(a) - sampled(b) ||
      a.depth - b.depth;
    for (;;) {
      const next = takeBest(pending, rank);
      if (!next) break;
      // One request per file: the page that advertised it does not change
      // what is fetched, only whose record it joins.
      const key = JSON.stringify([
        next.input.operation,
        next.input.url,
        next.input.expectedIdentifier,
      ]);
      const association = JSON.stringify([
        key,
        next.input.contextUrl,
        next.input.sourceObservationId,
        next.input.surfaceIds,
        next.input.advertised,
        next.input.discoveryHint,
        next.input.declaredType,
      ]);
      if (associations.has(association)) continue;
      associations.add(association);
      // Preserve the initial caller through derived observations. A surface is
      // not a caller: repeated captures on one surface have distinct provenance.
      const caller = callers.get(next.input.sourceObservationId);
      if (caller === undefined)
        throw new CaptureNotRecordedError(
          'Following metadata links failed: the capture that found this link has no recorded caller',
        );
      const cached = collected.get(key);
      if (cached) {
        const alias: Observation = {
          ...cached.observation,
          kind: 'protocol',
          id: captureId(context, association, 1),
          surfaceIds: next.input.surfaceIds,
          payload: {
            ...(cached.observation.payload as object),
            // Its body is the capture's: it is stored once, under the
            // capture's id (`evidenceLine`).
            [BODY_FROM]: cached.observation.id,
            metadata: {
              operation: next.input.operation,
              contextUrl: next.input.contextUrl,
              expectedIdentifier: next.input.expectedIdentifier,
              sourceObservationId: next.input.sourceObservationId,
              advertised:
                next.input.advertised ||
                metadata(cached.observation)?.advertised === true,
              ...(next.input.discoveryHint
                ? { discoveryHint: next.input.discoveryHint }
                : {}),
              ...(next.input.declaredType
                ? { declaredType: next.input.declaredType }
                : {}),
            },
          },
        };
        observations.push(captured(context, alias));
        callers.set(alias.id, caller);
        const group = captureAssociations.get(cached.observation.id);
        if (!group)
          throw new CaptureNotRecordedError(
            'Following metadata links failed: a cached capture has no recorded associations',
          );
        group.push(alias);
        captureAssociations.set(alias.id, group);
        if (incomplete.has(cached.observation.id)) incomplete.add(alias.id);
        // Each finite work/caller pair expands once. Cycle aliases retain
        // their parent edge without creating another traversal for that caller.
        if (!cached.callers.has(caller)) {
          cached.callers.add(caller);
          if (!(alias.state === 'missing' && !next.input.advertised)) {
            if (stopReason(context)) {
              incomplete.add(alias.id);
              complete = false;
            } else {
              expand(alias, next.depth + 1);
              expandReferences(next.depth + 1);
            }
          }
        }
        continue;
      }
      if (stopReason(context)) {
        complete = false;
        incomplete.add(next.input.sourceObservationId);
        continue;
      }
      for (const id of next.input.surfaceIds)
        surfaceCounts.set(id, (surfaceCounts.get(id) ?? 0) + 1);
      let o = await collectMetadata(next.input, context);
      // A successful conventional document establishes applicability; a 404
      // conventional probe does not claim an advertised broken implementation.
      if (!next.input.advertised && successful(o))
        o = {
          ...o,
          kind: 'protocol',
          payload: {
            ...(o.payload as object),
            metadata: { ...metadata(o), advertised: true },
          },
        };
      observations.push(captured(context, o));
      callers.set(o.id, caller);
      captureAssociations.set(o.id, [o]);
      collected.set(key, { observation: o, callers: new Set([caller]) });
      if (o.state === 'missing' && !next.input.advertised) continue;
      expand(o, next.depth + 1);
      expandReferences(next.depth + 1);
    }
  }
  // The finite root probes run first across surfaces, then advertised entry
  // metadata, before optional rendering/crawling. Later captures reuse this
  // graph's cache and provenance rather than issuing the root probes again.
  await drain();
  const add = (added: readonly Observation[]) => {
    observations.push(...added);
    for (const source of added)
      callers.set(source.id, JSON.stringify([source.id, source.surfaceIds]));
    seedSources(added);
  };
  for (const stage of options.stages ?? []) {
    // Reading a page's links parses it (~30 ms for a 5 MB page). When links
    // were read only after the crawl ended, roark.ai's 846 pages took 25.5 s
    // past the deadline to parse, and the worker stops a collector 30 s past
    // it. Seeded as captured, the parse is spent inside
    // the budget.
    const seeded = new Set<Observation>();
    const added = await stage(observations, (observation) => {
      seeded.add(observation);
      add([observation]);
    });
    add(added.filter((observation) => !seeded.has(observation)));
    expandReferences(0);
    await drain();
  }
  expandReferences(0, true);
  return {
    complete,
    observations: observations.map((o) => ({
      ...o,
      response: {
        ...o.response,
        headers: [
          ...o.response.headers.filter(
            (h) => h.name !== 'x-agentrail-metadata-coverage',
          ),
          // Nothing was read from a page the scan never reached.
          ...(unreadPage(o)
            ? []
            : [
                {
                  name: 'x-agentrail-metadata-coverage',
                  value: incomplete.has(o.id) ? 'incomplete' : 'complete',
                },
              ]),
        ],
      },
    })),
  };
}
