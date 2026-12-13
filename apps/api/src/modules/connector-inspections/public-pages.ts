import { attributeValueSchemas } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { z } from 'zod';

import { findPublicPageFacts } from './repository.js';
import type { ConnectorPages } from './scoring/inspection.js';

type PagePurpose = keyof ConnectorPages;

/**
 * An address a runner may be handed: the claim answer's own rule, so a vault
 * value it would refuse (a `mailto:`, a bare host) is never in one.
 */
const webAddress = z.url({ protocol: /^https?$/ });

/** Which page a key page is, by the purpose research wrote for it. */
const PURPOSES: readonly [PagePurpose, RegExp][] = [
  ['privacy', /privacy/iu],
  ['terms', /\bterms\b|terms of (?:service|use)|\btos\b/iu],
  ['support', /support|help|contact/iu],
];

/** The workspace's website, support, privacy and terms pages, as its vault names them. */
export async function publicPagesOf(
  executor: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
): Promise<ConnectorPages> {
  const facts = await findPublicPageFacts(executor, scope);
  const pages: Record<PagePurpose, string | null> = {
    website: null,
    support: null,
    privacy: null,
    terms: null,
  };
  const { website } = facts;
  if (website !== null) {
    const url = /^https?:\/\//u.test(website) ? website : `https://${website}`;
    if (webAddress.safeParse(url).success) pages.website = url;
  }
  for (const value of facts.keyPages) {
    const page = attributeValueSchemas.key_page.safeParse(value);
    if (!page.success || !webAddress.safeParse(page.data.url).success) continue;
    const purpose = PURPOSES.find(([, pattern]) =>
      pattern.test(page.data.purpose),
    )?.[0];
    if (purpose !== undefined && pages[purpose] === null)
      pages[purpose] = page.data.url;
  }
  return pages;
}
