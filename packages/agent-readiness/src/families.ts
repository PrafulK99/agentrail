import { evaluateLlms } from './checks/foundations/llms.js';
import type {
  Assertion,
  CaptureBundle,
  Finding,
  Observation,
} from '@agentrail/readiness-contracts';
import type { CheckDefinition } from './domain/check.js';
import {
  assertion,
  body,
  entryRefusal,
  finding,
  unavailable,
  observations,
  fileReads,
  pageFor,
  mediaType,
  evaluateHttp,
  notReached,
  successful,
} from './checks/foundations/http.js';
import {
  parseDocument,
  evaluateStructure,
} from './checks/foundations/document-structure.js';
import {
  parseMarkdown,
  evaluateReadability,
} from './checks/foundations/markdown.js';
import { parseRobots } from './checks/foundations/robots.js';
import {
  inspectSitemap,
  sitemapObservationUrls,
} from './checks/foundations/sitemap.js';
import { evaluateNavigation } from './checks/foundations/links.js';
import { inspectStructuredData } from './checks/foundations/structured-data.js';
import { withRenderedAlternatives } from './checks/foundations/rendered.js';
import {
  apiAuthCapabilityDefinitions,
  apiAuthProtocolDefinitions,
} from './checks/api-auth/catalog.js';
import {
  agentInterfaceProtocolDefinitions,
  agentInterfaceCapabilityDefinition,
} from './checks/agent-interfaces/catalog.js';
import {
  aiBotRulesDefinition,
  discoveryCommerceDefinitions,
} from './checks/discovery-commerce/catalog.js';
import { agentidDefinition } from './checks/lookups/agentid.js';
import { mergeProtocolFindings } from './domain/protocol-aggregation.js';

function unknown(id: string, o?: Observation): Assertion | null {
  const reason = unavailable(o);
  return reason ? assertion(id, 'unverified', reason, o ? [o] : []) : null;
}
function protocol(
  bundle: CaptureBundle,
  family: string,
  predicate: (
    o: Observation,
  ) => 'complete' | 'invalid' | 'unsupported' | 'truncated',
): Finding[] {
  // A document is what the plain read (no JavaScript) got: a browser view of the same URL
  // (Chrome rendering a .md page) never stands in for it. robots.txt and a
  // sitemap are files agents read: one read per address, the one made as an
  // agent (`fileReads`), never the crawl's page read of the same address.
  const reads =
    family === 'robots' || family === 'sitemap'
      ? fileReads(bundle)
      : observations(bundle);
  const selected = reads.filter(
    (o) =>
      o.kind !== 'browser' &&
      !notReached(o) &&
      (family === 'markdown'
        ? mediaType(o) === 'text/markdown' ||
          new URL(o.requestedUrl).pathname.endsWith('.md')
        : family === 'sitemap'
          ? sitemapObservationUrls(bundle).has(o.requestedUrl)
          : family === 'structured-data'
            ? mediaType(o) === 'text/html'
            : new URL(o.requestedUrl).pathname.endsWith(
                family === 'robots' ? '/robots.txt' : '.xml',
              )),
  );
  if (!selected.length) {
    const first = bundle.surfaces[0];
    const entry = first && pageFor(bundle, first.url);
    return [
      finding(
        'foundation.' + family,
        'protocol:' + family,
        bundle.surfaces.map((s) => s.id),
        [
          unknown('document', entry) ??
            assertion(
              'document',
              'unverified',
              'collection.not_observed',
              entry ? [entry] : [],
            ),
        ],
      ),
    ];
  }
  return selected.map((o) => {
    // Only a success is the document itself; any other answer (a redirect
    // that could not be followed, a 400) leaves it unread.
    const issue =
      unknown('document', o) ??
      (o.state !== 'missing' && !successful(o)
        ? assertion('document', 'unverified', family + '.http_failure', [o])
        : null);
    const state = issue
      ? 'unsupported'
      : o.state === 'missing'
        ? 'missing'
        : predicate(o);
    const a =
      issue ??
      assertion(
        'document',
        state === 'complete'
          ? 'pass'
          : state === 'invalid'
            ? 'fail'
            : state === 'missing'
              ? 'not_applicable'
              : 'unverified',
        state === 'invalid'
          ? family + '.invalid_document'
          : family + '.' + state,
        [o],
      );
    return finding('foundation.' + family, o.resourceId, o.surfaceIds, [a]);
  });
}
/** One finding per surface entry page, judged by `evaluate`. */
function pageCheck(
  checkId: string,
  parts: readonly string[],
  evaluate: (
    bundle: CaptureBundle,
    entry: Observation,
    surfaceId: string,
  ) => Assertion[],
): (bundle: CaptureBundle) => Finding[] {
  return (bundle) => {
    // The entry is what the plain read got; a browser view never stands in.
    const plain: CaptureBundle = {
      ...bundle,
      observations: bundle.observations.filter((o) => o.kind !== 'browser'),
    };
    const seen = new Set<string>();
    return bundle.surfaces.flatMap((surface) => {
      if (seen.has(surface.url)) return [];
      seen.add(surface.url);
      const surfaceIds = bundle.surfaces
          .filter((s) => s.url === surface.url)
          .map((s) => s.id),
        entry = pageFor(plain, surface.url);
      const judged = (outcome: Assertion['outcome'], reason: string) =>
        finding(
          checkId,
          surface.url,
          surfaceIds,
          parts.map((id) =>
            assertion(id, outcome, reason, entry ? [entry] : []),
          ),
        );
      const refusal = entry && entryRefusal(entry);
      if (refusal) return [judged('fail', refusal)];
      const issue = unavailable(entry);
      if (issue || !entry)
        return [judged('unverified', issue ?? 'collection.not_observed')];
      return [
        finding(
          checkId,
          surface.url,
          surfaceIds,
          evaluate(bundle, entry, surface.id),
        ),
      ];
    });
  };
}
const shown = (
  id: string,
  name: string,
  family: string,
  supportedVersions: readonly string[],
  evaluate: CheckDefinition['evaluate'],
): CheckDefinition => ({
  id,
  name,
  version: '1.0.0',
  family,
  maturity:
    family === 'robots' || family === 'sitemap' ? 'standard' : 'heuristic',
  supportedVersions,
  mergesRepeats: true,
  parts: null,
  evaluate,
});
const foundationChecks: readonly CheckDefinition[] = [
  {
    id: 'foundation.http',
    name: 'Agents can get in',
    version: '2.0.1',
    family: 'http',
    maturity: 'heuristic',
    supportedVersions: ['agentrail-foundations-v2'],
    mergesRepeats: false,
    parts: ['entry-access', 'response-identity'],
    evaluate: pageCheck(
      'foundation.http',
      ['entry-access', 'response-identity'],
      evaluateHttp,
    ),
  },
  {
    id: 'foundation.navigation',
    name: 'Links and sitemap',
    version: '2.0.4',
    family: 'links',
    maturity: 'heuristic',
    supportedVersions: ['agentrail-foundations-v2'],
    mergesRepeats: false,
    parts: ['working-links', 'sitemap-locations'],
    evaluate: pageCheck(
      'foundation.navigation',
      ['working-links', 'sitemap-locations'],
      evaluateNavigation,
    ),
  },
  {
    id: 'foundation.readability',
    name: 'Readable text',
    version: '3.0.1',
    family: 'markdown',
    maturity: 'heuristic',
    supportedVersions: ['agentrail-foundations-rendered-v2'],
    mergesRepeats: false,
    parts: ['main-text'],
    evaluate: withRenderedAlternatives(
      pageCheck('foundation.readability', ['main-text'], evaluateReadability),
    ),
  },
  {
    id: 'foundation.structure',
    name: 'Page structure',
    version: '3.0.1',
    family: 'document-structure',
    maturity: 'heuristic',
    supportedVersions: ['agentrail-foundations-rendered-v2'],
    mergesRepeats: false,
    parts: ['headings', 'landmarks', 'control-names'],
    evaluate: withRenderedAlternatives(
      pageCheck(
        'foundation.structure',
        ['headings', 'landmarks', 'control-names'],
        (_bundle, entry) => evaluateStructure(entry),
      ),
    ),
  },
  {
    ...shown(
      'foundation.llms',
      'llms.txt',
      'llms',
      ['llms.txt-v2-2026-08-10', 'llms.txt-v1'],
      evaluateLlms,
    ),
    version: '1.0.2',
    mergesRepeats: false,
    parts: ['document'],
  },
  shown(
    'foundation.robots',
    'robots.txt validity',
    'robots',
    ['RFC9309'],
    (b) =>
      protocol(b, 'robots', (o) =>
        parseDocument(body(o), o.finalUrl).html
          ? 'invalid'
          : parseRobots(body(o)).complete
            ? 'complete'
            : 'truncated',
      ),
  ),
  shown(
    'foundation.sitemap',
    'Sitemap format',
    'sitemap',
    ['sitemaps.org-0.9'],
    (b) => protocol(b, 'sitemap', (o) => inspectSitemap(o, b).state),
  ),
  shown(
    'foundation.markdown',
    'Markdown alternatives',
    'markdown',
    ['CommonMark-0.31.2'],
    (b) =>
      protocol(b, 'markdown', (o) => {
        const p = parseMarkdown(body(o));
        return !p.complete
          ? 'truncated'
          : p.html || !p.text
            ? 'invalid'
            : 'complete';
      }),
  ),
  shown(
    'foundation.structured-data',
    'Structured data',
    'structured-data',
    ['JSON-LD-1.1', 'schema.org-30.0-agentrail-subset-v2'],
    (b) =>
      protocol(b, 'structured-data', (o) => {
        const p = parseDocument(body(o), o.finalUrl);
        if (!p.complete) return 'truncated';
        if (!p.jsonLd.length) return 'unsupported';
        const states = p.jsonLd.map(inspectStructuredData);
        return states.includes('invalid')
          ? 'invalid'
          : states.includes('truncated')
            ? 'truncated'
            : states.includes('unsupported')
              ? 'unsupported'
              : 'complete';
      }),
  ),
];

/**
 * The check families the engine ran before the scoring method: every scan still
 * runs them and shows their findings as "Other checks"; they never count.
 * A family whose repeated captures of one resource merge does so into one
 * finding; conflicting evidence cannot earn a pass.
 */
export const families: readonly CheckDefinition[] = Object.freeze(
  [
    ...foundationChecks,
    aiBotRulesDefinition,
    ...apiAuthCapabilityDefinitions,
    agentInterfaceCapabilityDefinition,
    ...apiAuthProtocolDefinitions,
    ...agentInterfaceProtocolDefinitions,
    ...discoveryCommerceDefinitions,
    agentidDefinition,
  ].map((check): CheckDefinition =>
    check.mergesRepeats
      ? {
          ...check,
          version: '1.1.2',
          supportedVersions: [
            ...check.supportedVersions,
            'agentrail-protocol-aggregation-v1',
          ],
          evaluate: (bundle, lookups) =>
            mergeProtocolFindings(check.evaluate(bundle, lookups)),
        }
      : check,
  ),
);
