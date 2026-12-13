import { describe, expect, it } from 'vitest';

import {
  productNames,
  type BrandVaultSnapshot,
} from '../src/brand-vaults/snapshot.js';

// Mailer's names as its live re-run's vault holds them (2026-11-05).
const FACT_ID = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e11';
const names = (...texts: string[]) => ({
  name: texts.map((text) => ({
    id: FACT_ID,
    status: 'proposed' as const,
    value: { text },
  })),
});

describe('productNames', () => {
  // Decided 2026-11-05 (N2 = a). Fails if someone hands a one-word name on as
  // naming the product (any ask containing "email" would name Transactional
  // email), or marks the company's own name ambiguous ("Mailer" would no
  // longer name Mailer's main product).
  it('marks a one-word name ambiguous, except the company name', () => {
    const snapshot = {
      company: { facts: names('Mailer') },
      products: [
        { key: 'mailer', facts: names('Mailer') },
        { key: 'transactional-email', facts: names('Emails', 'Email API') },
      ],
    } as unknown as BrandVaultSnapshot;

    expect(productNames(snapshot, 'transactional-email')?.names).toEqual([
      { text: 'Emails', scope: 'ambiguous' },
      { text: 'Email API', scope: 'product' },
    ]);
    expect(productNames(snapshot, 'mailer')?.names).toEqual([
      { text: 'Mailer', scope: 'product' },
    ]);
  });
});

describe('productNames, the company’s names', () => {
  // Decided 2026-11-08 (D-a). Fails if someone stops counting the company's
  // names for a product: Buildrunner's vault holds "Buildrunner Software Inc",
  // the workspace is "Buildrunner", and agents write "Buildrunner".
  it('adds the workspace’s and the company’s names as aliases of every product', () => {
    const snapshot = {
      company: { facts: names('Buildrunner Software Inc') },
      products: [
        {
          key: 'actions-cache',
          facts: {
            ...names('Actions Cache'),
            alias: [
              {
                id: FACT_ID,
                status: 'live' as const,
                value: { text: 'buildrunner', scope: 'ambiguous' },
              },
            ],
          },
        },
      ],
    } as unknown as BrandVaultSnapshot;

    expect(productNames(snapshot, 'actions-cache', 'Buildrunner')).toEqual({
      names: [{ text: 'Actions Cache', scope: 'product' }],
      aliases: [
        { text: 'buildrunner', scope: 'ambiguous' },
        { text: 'Buildrunner Software Inc', scope: 'product' },
      ],
    });
  });
});
