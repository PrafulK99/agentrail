import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { type Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import { companyRef, isRecord, stringField } from './parse.js';

const SCRIPT =
  /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
const ORGANIZATION_TYPES = new Set(['Organization', 'Corporation']);
const WIKIDATA_ITEM = /^https?:\/\/(?:www\.)?wikidata\.org\/wiki\/(Q\d+)\/?$/;

/**
 * JSON-LD in a page: the company's name and its GitHub organisations from
 * `sameAs`. Only what the markup states, and only on the company's own
 * domain: a competitor's homepage or a cited page states its own
 * organisation, not the company's. Products and plans come from the
 * company's own lists, read once: a page's `SoftwareApplication` is
 * often not a product (Tailspin marks up each integration page as one, "Tailspin +
 * Airtable", 74 of them on 2026-11-08).
 */
export const jsonLdReader: ExactReader = {
  name: 'json-ld',
  origin: 'page',
  accepts(document) {
    return /application\/ld\+json/i.test(document.text);
  },
  read(document, context) {
    if (
      registrableDomain(document.finalUrl, { privateSuffixes: true }) !==
      context.domain
    )
      return { findings: [], urls: [], packages: [] };
    const findings: Finding[] = [];
    for (const match of document.text.matchAll(SCRIPT)) {
      const block = parseBlock(match[1] ?? '');
      for (const node of nodes(block))
        findings.push(...readNode(node, context));
    }
    return { findings, urls: [], packages: [] };
  },
};

/**
 * The Wikidata items the company's own page names as its organisation's
 * `sameAs` (`https://www.wikidata.org/wiki/Q123921042` on mailer.example): the
 * company's own word for which item is it. None on another domain's page.
 */
export function wikidataItemsNamed(
  document: { readonly finalUrl: string; readonly text: string },
  domain: string,
): string[] {
  if (
    registrableDomain(document.finalUrl, { privateSuffixes: true }) !== domain
  )
    return [];
  const items = new Set<string>();
  for (const match of document.text.matchAll(SCRIPT))
    for (const node of nodes(parseBlock(match[1] ?? ''))) {
      if (!types(node).some((type) => ORGANIZATION_TYPES.has(type))) continue;
      const sameAs = Array.isArray(node.sameAs) ? node.sameAs : [node.sameAs];
      for (const link of sameAs) {
        const item =
          typeof link === 'string' ? WIKIDATA_ITEM.exec(link)?.[1] : undefined;
        if (item !== undefined) items.add(item);
      }
    }
  return [...items];
}

/**
 * One block's JSON. Pages publish broken JSON-LD often enough that one bad
 * block is an expected case, not a failed read: it states nothing, and the
 * page's other blocks are still read.
 */
function parseBlock(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function nodes(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isRecord(value)) return [];
  const graph = Array.isArray(value['@graph'])
    ? value['@graph'].flatMap(nodes)
    : [];
  return [value, ...graph];
}

function types(node: Record<string, unknown>): string[] {
  const type = node['@type'];
  if (typeof type === 'string') return [type];
  return Array.isArray(type)
    ? type.filter((t): t is string => typeof t === 'string')
    : [];
}

function readNode(
  node: Record<string, unknown>,
  context: { name: string; domain: string },
): Finding[] {
  const name = stringField(node, 'name');
  const nodeTypes = types(node);
  const findings: Finding[] = [];
  if (name !== null && nodeTypes.some((type) => ORGANIZATION_TYPES.has(type))) {
    const company = companyRef(context);
    findings.push({
      entity: company,
      attribute: 'name',
      value: { text: name },
      link: null,
    });
    const sameAs = Array.isArray(node.sameAs) ? node.sameAs : [node.sameAs];
    for (const link of sameAs) {
      const org =
        typeof link === 'string'
          ? /^https?:\/\/github\.com\/([\w.-]+)\/?$/.exec(link)?.[1]
          : undefined;
      if (org !== undefined)
        findings.push({
          entity: company,
          attribute: 'github_org',
          value: { org },
          link: null,
        });
    }
  }
  return findings;
}
