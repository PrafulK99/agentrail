import { siteHost } from '@agentrail/readiness-contracts/site';

import type { Check, EngineInput } from '../../domain/outcome.js';
import type { CatalogId } from '../../catalog.js';
import { body, mediaType } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  PASSED,
  entryCause,
  entryPage,
  judged,
  readablePage,
} from '../outcomes.js';
import { pageFacts, type JsonLdNode } from './page-facts.js';
import { scaledWarning } from './scaled.js';

/** The types that say what a site is, as the method names them. */
const IDENTITY_TYPES = [
  'SoftwareApplication',
  'Product',
  'Organization',
  'LocalBusiness',
  'Person',
  'Article',
];
const ORGANIZATION_TYPES = ['Organization', 'Corporation', 'LocalBusiness'];
/** The fields beyond name, description and url that make an identity rich, by type. */
const RICH_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Organization: ['sameAs', 'logo', 'address'],
  LocalBusiness: ['sameAs', 'logo', 'address'],
  SoftwareApplication: ['applicationCategory', 'offers'],
  Product: ['offers', 'brand'],
  Person: ['sameAs', 'jobTitle'],
  Article: ['author', 'datePublished'],
};

const present = (node: JsonLdNode, field: string) => {
  const value = node[field];
  return Array.isArray(value)
    ? value.length > 0
    : value !== undefined && value !== null && value !== '';
};

/** The entry page's JSON-LD nodes, or the outcome when there are none to read. */
function readJsonLd(input: EngineInput, id: CatalogId) {
  const entry = entryPage(input.bundle);
  const cause = entryCause(entry);
  if (cause || !entry)
    return {
      done: judged(id, FAILED, 'access.cant_get_in', entry ? [entry] : [], {
        details: { cause: cause ?? 'collection.not_observed' },
      }),
    } as const;
  if (!readablePage(entry))
    return {
      done: judged(id, FAILED, 'page.not_html', [entry], {
        details: { type: mediaType(entry) || 'none' },
      }),
    } as const;
  const facts = pageFacts(body(entry), entry.finalUrl);
  if (!facts.complete)
    return {
      done: judged(id, COULDNT_CHECK, 'page.unparsed', [entry], {
        details: { url: entry.finalUrl },
      }),
    } as const;
  const blocks = facts.jsonLd;
  if (!blocks.length)
    return { done: judged(id, FAILED, 'json_ld.none', [entry]) } as const;
  const nodes = blocks.flatMap((block) => block ?? []);
  return { entry, blocks: blocks.length, nodes } as const;
}

/** How complete an identity node is, 1 to 4, and what it lacks. */
function identityScore(node: JsonLdNode): { score: number; missing: string[] } {
  const type = node.types.find((t) => IDENTITY_TYPES.includes(t)) ?? '';
  const rich = RICH_FIELDS[type] ?? ['sameAs'];
  const missing = [
    ...['name', 'description', 'url'].filter((f) => !present(node, f)),
    ...(rich.some((f) => present(node, f)) ? [] : [rich.join('/')]),
  ];
  if (!present(node, 'name')) return { score: 1, missing };
  if (!present(node, 'description')) return { score: 2, missing };
  return { score: missing.length ? 3 : 4, missing };
}

export const jsonLd: Check = (input) => {
  const read = readJsonLd(input, 'json-ld');
  if ('done' in read) return read.done;
  const identities = read.nodes
    .filter((node) => node.types.some((t) => IDENTITY_TYPES.includes(t)))
    .map((node) => ({ node, ...identityScore(node) }))
    .sort((a, b) => b.score - a.score);
  const best = identities[0];
  if (!best)
    return judged(
      'json-ld',
      scaledWarning('json-ld', 1, 4),
      'json_ld.no_identity',
      [read.entry],
      {
        details: { blocks: read.blocks },
      },
    );
  const details = {
    type: best.node.types.join(', '),
    missing: best.missing.join(', '),
    blocks: read.blocks,
  };
  if (best.score === 4)
    return judged('json-ld', PASSED, 'json_ld.rich_identity', [read.entry], {
      details,
    });
  return judged(
    'json-ld',
    // The method grades 1-4 points, rescaled to the check's points.
    scaledWarning('json-ld', best.score, 4),
    'json_ld.partial_identity',
    [read.entry],
    {
      details,
    },
  );
};

export const jsonLdEntityLinking: Check = (input) => {
  const read = readJsonLd(input, 'json-ld-entity-linking');
  if ('done' in read) return read.done;
  const sites = new Set(
    read.nodes
      .flatMap((node): unknown[] => {
        const sameAs: unknown = node.sameAs;
        return Array.isArray(sameAs) ? (sameAs as unknown[]) : [sameAs];
      })
      .filter(
        (url): url is string => typeof url === 'string' && URL.canParse(url),
      )
      .flatMap((url) => siteHost(url) ?? []),
  );
  const details = { sites: [...sites].join(', ') };
  if (!sites.size)
    return judged('json-ld-entity-linking', FAILED, 'entity_linking.none', [
      read.entry,
    ]);
  return judged(
    'json-ld-entity-linking',
    sites.size >= 2 ? PASSED : scaledWarning('json-ld-entity-linking', 1, 2),
    sites.size >= 2 ? 'entity_linking.strong' : 'entity_linking.one_site',
    [read.entry],
    { details },
  );
};

export const orgSchemaCompleteness: Check = (input) => {
  const read = readJsonLd(input, 'org-schema-completeness');
  if ('done' in read) return read.done;
  const organization = read.nodes.find((node) =>
    node.types.some((t) => ORGANIZATION_TYPES.includes(t)),
  );
  if (!organization)
    return judged('org-schema-completeness', FAILED, 'org_schema.none', [
      read.entry,
    ]);
  const missing = ['contactPoint', 'address'].filter(
    (f) => !present(organization, f),
  );
  return judged(
    'org-schema-completeness',
    missing.length ? scaledWarning('org-schema-completeness', 1, 2) : PASSED,
    missing.length ? 'org_schema.partial' : 'org_schema.complete',
    [read.entry],
    { details: { missing: missing.join(', ') } },
  );
};
