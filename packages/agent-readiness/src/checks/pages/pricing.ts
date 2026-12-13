import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import { body, pageFor, successful } from '../foundations/http.js';
import { readablePages } from '../outcomes.js';
import { pageFacts, type JsonLdNode } from './page-facts.js';

export const PRICING_PATH = /^\/pricing\/?$/u;

/** A price an offer states: `price` (0 counts as free) or an aggregate's `lowPrice`. */
function statesPrice(node: Readonly<Record<string, unknown>>): boolean {
  return ['price', 'lowPrice'].some((key) => {
    const value = node[key];
    return (
      typeof value === 'number' ||
      (typeof value === 'string' && value.trim() !== '')
    );
  });
}

/**
 * A JSON-LD offer that carries a price, as the method asks: an Offer or
 * AggregateOffer node, or a node's `offers`, with a price on it.
 */
function offersPrice(nodes: readonly JsonLdNode[]): boolean {
  return nodes.some((node) => {
    if (
      (node.types.includes('Offer') || node.types.includes('AggregateOffer')) &&
      statesPrice(node)
    )
      return true;
    const offers = node.offers;
    return (Array.isArray(offers) ? offers : [offers]).some(
      (offer) =>
        typeof offer === 'object' &&
        offer !== null &&
        statesPrice(offer as Record<string, unknown>),
    );
  });
}

/**
 * The site's `/pricing` page at the origin the entry page landed on, when it
 * answered: a site with one sells something. Only this page decides the
 * paid-product fact (JSON-LD offers can be free, and the site-facts step
 * reads the entry page and this page, not every page).
 */
export function pricingPage(
  bundle: CaptureBundle,
  origin: string,
): Observation | null {
  const page = pageFor(bundle, `${origin}/pricing`);
  return page && successful(page) ? page : null;
}

/**
 * Where the scan found the site's prices: a `/pricing` page at the origin
 * the entry page landed on that answered, or a page whose JSON-LD offers a
 * price. Pricing info passes on it, and a site with it sells something.
 */
export function pricingEvidence(
  bundle: CaptureBundle,
  origin: string,
):
  | { readonly kind: 'page'; readonly page: Observation }
  | { readonly kind: 'offer'; readonly page: Observation }
  | null {
  const page = pricingPage(bundle, origin);
  if (page) return { kind: 'page', page };
  const priced = readablePages(bundle).find((o) =>
    pageFacts(body(o), o.finalUrl).jsonLd.some(
      (block) => block !== null && offersPrice(block),
    ),
  );
  return priced ? { kind: 'offer', page: priced } : null;
}
