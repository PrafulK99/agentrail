import { describe, expect, it } from 'vitest';

import {
  topCapabilities,
  topProducts,
  type BrandVaultSnapshot,
  type SnapshotProduct,
} from '../src/brand-vaults/snapshot.js';

// Mailer's products and capabilities as its replayed vault holds them
// (2026-11-05), with importance levels as Haiku scores them.
const FACT_ID = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e11';
const importance = (level: number) => ({
  importance: [{ id: FACT_ID, status: 'accepted' as const, value: { level } }],
});
const operation = (op: string) => ({
  operation: [
    {
      id: FACT_ID,
      status: 'accepted' as const,
      value: { op },
      entity: { kind: 'api' as const, key: 'api.mailer.test' },
    },
  ],
});
function product(
  key: string,
  facts: SnapshotProduct['facts'],
  capabilities: SnapshotProduct['capabilities'] = [],
): SnapshotProduct {
  return {
    key,
    facts,
    surfaces: [],
    capabilities,
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  };
}

describe('top N', () => {
  // Fails if someone ranks products by anything but importance (by key, or
  // as stored), or puts an unscored product before a scored one: the review
  // page and generation would then show different products.
  it('takes the most important products, scored before unscored', () => {
    const snapshot = {
      products: [
        product('automations', importance(2)),
        product('broadcasts', importance(3)),
        product('mailer', importance(4)),
        product('agent-email-inbox', {}),
      ],
    } as unknown as BrandVaultSnapshot;

    expect(topProducts(snapshot, 3).map(({ key }) => key)).toEqual([
      'mailer',
      'broadcasts',
      'automations',
    ]);
  });

  // Fails if someone hands generation a capability with no operation: its
  // workflow's result could never be confirmed.
  it("takes a product's most important capabilities that have an operation", () => {
    const mailer = product('mailer', importance(4), [
      { key: 'send-a-transactional-email', facts: importance(4) },
      {
        key: 'send-an-email',
        facts: { ...importance(3), ...operation('POST /emails') },
      },
      {
        key: 'create-a-broadcast',
        facts: { ...importance(4), ...operation('POST /broadcasts') },
      },
      {
        key: 'retrieve-a-single-email',
        facts: operation('GET /emails/{email_id}'),
      },
    ]);

    expect(topCapabilities(mailer, 2).map(({ key }) => key)).toEqual([
      'create-a-broadcast',
      'send-an-email',
    ]);
  });
});

describe('draftable capabilities', () => {
  const step = (needs_person: boolean) => ({
    id: FACT_ID,
    status: 'accepted' as const,
    value: {
      kind: 'ui_action' as const,
      order: 1,
      action: 'Choose a look.',
      surface: 'AI web design workflow',
      needs_person,
    },
  });
  const steps = (...needs: boolean[]) => ({
    documented_step: needs.map((one) => step(one)),
  });

  // Tailspin's local vault (tailspin2, 2026-11-09): tailspin-web's jobs as research
  // scored them, and the two MCP tools its server card made into jobs.
  // Fails if someone lets a product's operations hide its documented jobs
  // again: build-a-website-with-ai (six documented steps) was never drafted.
  it('drafts a documented job beside a product’s operation stubs, scored first', () => {
    const tailspinWeb = product('tailspin-web', importance(4), [
      {
        key: 'build-a-website-with-ai',
        facts: {
          ...importance(4),
          ...steps(false, false, false, false, false, false),
        },
      },
      {
        key: 'cut-over-a-custom-domain-from-an-existing-web-host-without-downtime',
        facts: { ...importance(3), ...steps(false, true) },
      },
      {
        key: 'optimize-a-website-for-seo-and-core-web-vitals',
        facts: importance(2),
      },
      {
        key: 'publish-a-claude-designed-page-on-your-own-domain',
        facts: { ...importance(2), ...steps(false) },
      },
      { key: 'personalize-web-experiences-for-visitors', facts: importance(1) },
      {
        key: 'estimate-website-migration-cost-and-time',
        facts: operation('GET /agent-tools/migration-estimate'),
      },
      {
        key: 'search-the-tailspin-website-and-docs',
        facts: operation('GET /agent-tools/search'),
      },
    ]);

    expect(topCapabilities(tailspinWeb).map(({ key }) => key)).toEqual([
      'build-a-website-with-ai',
      'cut-over-a-custom-domain-from-an-existing-web-host-without-downtime',
      'publish-a-claude-designed-page-on-your-own-domain',
      'estimate-website-migration-cost-and-time',
      'search-the-tailspin-website-and-docs',
    ]);
  });

  // ctx2's scrape-anything (2026-11-09): the job's docs give only "Get API
  // key" (a person signs up); the product's own POST /web/scrape does it.
  // Fails if someone drops a documented job its product's operations can do,
  // drafts an undocumented one, or drafts one whose only step needs a person
  // in a product with no operation.
  it('drafts a documented job from its product’s operations, never a person’s step alone', () => {
    const scrape = product('scrape-anything', importance(4), [
      {
        key: 'scrape-a-url-to-markdown-html-or-raw-bytes',
        facts: { ...importance(4), ...steps(true) },
      },
      {
        key: 'read-youtube-video-metadata-and-transcripts',
        facts: importance(2),
      },
      { key: 'scrape', facts: operation('POST /web/scrape') },
    ]);
    expect(topCapabilities(scrape).map(({ key }) => key)).toEqual([
      'scrape-a-url-to-markdown-html-or-raw-bytes',
      'scrape',
    ]);
    const noOperations = product('tailspin-ads', importance(4), [
      {
        key: 'connect-an-ad-account',
        facts: { ...importance(4), ...steps(true) },
      },
      { key: 'plan-a-campaign', facts: { ...importance(3), ...steps(false) } },
    ]);
    expect(topCapabilities(noOperations).map(({ key }) => key)).toEqual([
      'plan-a-campaign',
    ]);
  });
});
