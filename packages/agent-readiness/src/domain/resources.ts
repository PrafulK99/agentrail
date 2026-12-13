import { extname } from 'node:path';
import { inspectReferences } from '../checks/api-auth/openapi.js';
import { metadata, document, object } from '../checks/api-auth/metadata.js';
import { parseApiCatalog } from '../checks/api-auth/api-catalog.js';
import { ucpReferences } from '../checks/discovery-commerce/ucp.js';
import { ardDiscoveryEntries } from '../checks/agent-interfaces/ard.js';
import { mcpCardValid } from '../checks/agent-interfaces/schema.js';
import {
  readinessResourcesSchema,
  type CaptureBundle,
  type Finding,
  type ReadinessResource,
  type ReadinessResources,
  type ReadinessRelationship,
} from '@agentrail/readiness-contracts';
import { parseDocument } from '../checks/foundations/document-structure.js';
import { parseMarkdown } from '../checks/foundations/markdown.js';
import { parseSitemap } from '../checks/foundations/sitemap.js';
import { parseLinkFields, publicLinkUrl } from '../checks/foundations/links.js';
import {
  answeredDownload,
  body,
  mediaType,
} from '../checks/foundations/http.js';

const sorted = (values: readonly string[]) => [...new Set(values)].sort();
/**
 * The scan's pages and what links them: every resource observed or named by
 * a finding, and every link, sitemap entry and metadata reference between
 * them.
 */
export function buildResources(
  bundle: CaptureBundle,
  findings: readonly Finding[],
): ReadinessResources {
  const resources = new Map<string, ReadinessResource>();
  const byUrl = new Map<string, string[]>();
  for (const o of bundle.observations) {
    const url = publicLinkUrl(o.finalUrl);
    const previous = resources.get(o.resourceId);
    resources.set(o.resourceId, {
      id: o.resourceId,
      url: previous && previous.url !== url ? null : url,
      surfaceIds: sorted([...(previous?.surfaceIds ?? []), ...o.surfaceIds]),
      capture: 'observed',
    });
    for (const address of [url, publicLinkUrl(o.requestedUrl)])
      if (address)
        byUrl.set(
          address,
          sorted([...(byUrl.get(address) ?? []), o.resourceId]),
        );
  }
  for (const f of findings)
    if (!resources.has(f.resourceId))
      resources.set(f.resourceId, {
        id: f.resourceId,
        url: null,
        surfaceIds: sorted(f.surfaceIds),
        capture: 'unobserved',
      });
  const edges = new Map<string, ReadinessRelationship>();
  let graphComplete = true;
  function edge(
    sourceId: string,
    target: string,
    relation: ReadinessRelationship['relation'],
    evidenceId: string,
  ) {
    const url = publicLinkUrl(target);
    if (!url) {
      graphComplete = false;
      return;
    }
    const targets = byUrl.get(url) ?? ['reference:' + url];
    for (const targetId of targets) {
      if (!resources.has(targetId))
        resources.set(targetId, {
          id: targetId,
          url,
          surfaceIds: [],
          capture: 'unobserved',
        });
      const key = JSON.stringify([sourceId, targetId, relation]);
      const previous = edges.get(key);
      edges.set(key, {
        id: key,
        sourceResourceId: sourceId,
        targetResourceId: targetId,
        relation,
        evidenceIds: sorted([...(previous?.evidenceIds ?? []), evidenceId]),
      });
    }
  }
  const pages = new Map<string, boolean>();
  const rendered = new Set<string>();
  for (const o of [...bundle.observations].sort((a, b) =>
    a.id < b.id ? -1 : 1,
  )) {
    const url = publicLinkUrl(o.requestedUrl);
    const type = mediaType(o);
    const page =
      o.kind === 'browser' ||
      (o.kind === 'http' &&
        ['text/html', 'text/plain', 'text/markdown'].includes(type) &&
        !['/robots.txt', '/llms.txt'].includes(
          url ? new URL(url).pathname : '',
        ));
    if (page && url) {
      pages.set(
        url,
        (pages.get(url) ?? false) ||
          (o.state === 'complete' &&
            (o.response.status ?? 0) >= 200 &&
            (o.response.status ?? 0) < 300),
      );
      if (o.kind === 'browser') rendered.add(url);
    }
    // A read made for its answer only (a download, the skill archive's
    // digest) hides nothing from the map: there is no body to follow.
    if (answeredDownload(o)) continue;
    if (o.state !== 'complete') {
      graphComplete = false;
      continue;
    }
    const headers = parseLinkFields(
      o.response.headers
        .filter((h) => h.name.toLowerCase() === 'link')
        .map((h) => h.value),
      o.finalUrl,
    );
    graphComplete &&= headers.complete;
    for (const link of headers.links)
      if (publicLinkUrl(link.context) === publicLinkUrl(o.finalUrl))
        edge(o.resourceId, link.url, 'link', o.id);
    const operation = metadata(o)?.operation;
    if (operation === 'auth.instructions') {
      graphComplete = false;
      continue;
    }
    if (operation === 'api.description') {
      const root = document(o, true);
      const parsed = inspectReferences(root.value, o, bundle);
      graphComplete &&= !parsed.reason;
      for (const ref of parsed.edges) {
        const source = bundle.observations.find(
          (item) => item.id === ref.sourceObservationId,
        );
        if (
          source &&
          publicLinkUrl(ref.contextUrl) === publicLinkUrl(source.finalUrl)
        )
          edge(source.resourceId, ref.url, 'reference', source.id);
        else graphComplete = false;
      }
    }
    if (operation === 'api.catalog') {
      const parsed = parseApiCatalog(o);
      graphComplete &&= !parsed.reason;
      for (const link of parsed.links)
        if (publicLinkUrl(link.context) === publicLinkUrl(o.finalUrl))
          edge(o.resourceId, link.url, 'reference', o.id);
    }
    if (
      operation === 'commerce.ucp' ||
      operation === 'ard.manifest' ||
      operation === 'mcp.card'
    ) {
      const parsed = document(o);
      if (parsed.reason || !object(parsed.value)) graphComplete = false;
      else if (operation === 'commerce.ucp')
        for (const url of ucpReferences(parsed.value))
          edge(o.resourceId, url, 'reference', o.id);
      else if (operation === 'ard.manifest') {
        const entries = ardDiscoveryEntries(parsed.value);
        if (!entries) graphComplete = false;
        for (const entry of entries ?? [])
          if (typeof entry.url === 'string')
            edge(o.resourceId, entry.url, 'reference', o.id);
      } else if (
        mcpCardValid(parsed.value) &&
        Array.isArray(parsed.value.remotes)
      ) {
        for (const remote of parsed.value.remotes)
          if (
            object(remote) &&
            remote.type === 'streamable-http' &&
            typeof remote.url === 'string' &&
            !/[{}]/.test(remote.url)
          )
            edge(o.resourceId, remote.url, 'reference', o.id);
      } else graphComplete = false;
    }
    // An MCP exchange keeps no body (the collector discards protocol text),
    // whatever content type the server named: a site that answers the
    // handshake with an HTML 400 page links to nothing here.
    if (o.kind === 'protocol' && o.response.text === null) continue;
    if (type === 'text/html') {
      const doc = parseDocument(body(o), o.finalUrl);
      graphComplete &&= doc.complete;
      for (const link of doc.links) edge(o.resourceId, link.url, 'link', o.id);
    } else if (type === 'text/markdown') {
      const parsed = parseMarkdown(body(o));
      graphComplete &&= parsed.complete;
      for (const link of parsed.links)
        if (URL.canParse(link, o.finalUrl))
          edge(o.resourceId, new URL(link, o.finalUrl).href, 'link', o.id);
    } else if (type.includes('xml')) {
      const parsed = parseSitemap(body(o));
      if (parsed.state === 'complete' || parsed.state === 'truncated') {
        graphComplete &&= parsed.state === 'complete';
        for (const location of parsed.locations)
          edge(o.resourceId, location, 'sitemap', o.id);
      }
    }
  }
  if (bundle.observations.some((o) => metadata(o) && !edges.size))
    graphComplete = false;
  const times = bundle.observations
    .map((o) => o.capturedAt)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const complete = [...pages.values()].filter(Boolean).length;
  return readinessResourcesSchema.parse({
    targets: bundle.surfaces,
    observations: bundle.observations
      .map((o) => ({
        evidenceId: o.id,
        resourceId: o.resourceId,
        surfaceIds: sorted(o.surfaceIds),
        sourceUrl: publicLinkUrl(o.finalUrl),
        capturedAt: o.capturedAt,
        state: o.state,
        reasonCode: o.reasonCode,
      }))
      .sort((a, b) => (a.evidenceId < b.evidenceId ? -1 : 1)),
    resources: [...resources.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    relationships: [...edges.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    graphComplete,
    captureInterval: { from: times[0] ?? null, to: times.at(-1) ?? null },
    pageCoverage: {
      captured: pages.size,
      complete,
      incomplete: pages.size - complete,
      rendered: rendered.size,
      wholeSiteTotal: null,
    },
  });
}

// The unfetched graph has URLs but no response media types.
const ASSET_EXTENSIONS = new Set([
  '.7z',
  '.apk',
  '.avi',
  '.avif',
  '.bin',
  '.bmp',
  '.bz2',
  '.css',
  '.csv',
  '.dmg',
  '.doc',
  '.docx',
  '.eot',
  '.exe',
  '.gif',
  '.gz',
  '.ico',
  '.jar',
  '.jpeg',
  '.jpg',
  '.js',
  '.m4a',
  '.map',
  '.mjs',
  '.mov',
  '.mp3',
  '.mp4',
  '.msi',
  '.odf',
  '.odt',
  '.otf',
  '.pdf',
  '.png',
  '.ppt',
  '.pptx',
  '.rar',
  '.svg',
  '.tar',
  '.tgz',
  '.ttf',
  '.wasm',
  '.wav',
  '.webm',
  '.webp',
  '.woff',
  '.woff2',
  '.xls',
  '.xlsx',
  '.zip',
]);

/** Captured pages and distinct page URLs named by links or sitemap entries. */
export function pagesFound(
  graph: Pick<
    ReadinessResources,
    'pageCoverage' | 'resources' | 'observations' | 'relationships'
  >,
): number {
  const byId = new Map(
    graph.resources.map((resource) => [resource.id, resource]),
  );
  const observedIds = new Set(
    graph.observations.map((observation) => observation.resourceId),
  );
  const observedUrls = new Set<string>();
  const addObservedUrl = (value: string | null) => {
    const url = value === null ? null : publicLinkUrl(value);
    if (url !== null) observedUrls.add(url);
  };
  for (const resource of graph.resources) {
    if (resource.capture === 'observed') addObservedUrl(resource.url);
  }
  for (const observation of graph.observations) {
    addObservedUrl(observation.sourceUrl);
    addObservedUrl(byId.get(observation.resourceId)?.url ?? null);
  }

  const found = new Set<string>();
  for (const edge of graph.relationships) {
    if (edge.relation === 'reference' || observedIds.has(edge.targetResourceId))
      continue;
    const target = byId.get(edge.targetResourceId);
    if (!target?.url || target.capture === 'observed') continue;
    const url = publicLinkUrl(target.url);
    if (url === null || observedUrls.has(url)) continue;
    const path = new URL(url).pathname.toLowerCase();
    if (
      ASSET_EXTENSIONS.has(extname(path)) ||
      /\/(?:robots|llms(?:-full)?)\.txt$/u.test(path) ||
      /\/(?:openapi|swagger)[^/]*\.(?:json|ya?ml)(?:\/|$)/u.test(path) ||
      /\/(?:openapi|swagger|api-docs)\/?$/u.test(path) ||
      /\.xml$/u.test(path) ||
      /\/sitemap(?:_index|-index)?\/?$/u.test(path)
    )
      continue;
    found.add(url);
  }
  return graph.pageCoverage.captured + found.size;
}
