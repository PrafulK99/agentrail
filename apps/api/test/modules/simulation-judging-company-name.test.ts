import type { BrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  nameIn,
  namedProductsOf,
  ownsHost,
} from '../../src/modules/simulation-judging/names.js';
import { listedNames } from '../../src/modules/simulation-judging/questions.js';

const FACT_ID = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e11';
const names = (...texts: string[]) => ({
  name: texts.map((text) => ({
    id: FACT_ID,
    status: 'live' as const,
    value: { text },
  })),
});
const product = (key: string, name: string, importance?: number) => ({
  key,
  facts: {
    ...names(name),
    ...(importance === undefined
      ? {}
      : {
          importance: [
            {
              id: FACT_ID,
              status: 'live' as const,
              value: { level: importance },
            },
          ],
        }),
  },
  surfaces: [],
});

const vault = (
  company: { key: string; name: string },
  products: ReturnType<typeof product>[],
) =>
  ({
    company: { key: company.key, facts: names(company.name), surfaces: [] },
    products,
    competitors: [],
  }) as unknown as BrandVaultSnapshot;

/** The products whose names offer the company's name, by key. */
const offering = (snapshot: BrandVaultSnapshot, company: string) =>
  namedProductsOf(snapshot, company)
    .filter((one) => one.names.some(({ text }) => text === company))
    .map(({ ref }) => ref.key);

describe('a final choice naming the company', () => {
  // Fails if the company name is removed from the main product’s choices.
  it('offers the main product by the company name', () => {
    const snapshot = vault({ key: 'example.com', name: 'Example' }, [
      product('inbox', 'Example Inbox', 3),
      product('mail', 'Example Mail', 4),
    ]);
    expect(listedNames(namedProductsOf(snapshot, 'Example'))).toEqual([
      'Example Inbox',
      'Example',
    ]);
    expect(offering(snapshot, 'Example')).toEqual(['mail']);
  });
});

describe('a mention of the company alone', () => {
  const snapshot = vault({ key: 'example.com', name: 'Example Software Inc' }, [
    product('actions-cache', 'Actions Cache', 3),
    product('example-runners', 'Example Runners', 4),
    product('testpods', 'Testpods', 2),
  ]);
  const mentioned = (sentence: string) =>
    namedProductsOf(snapshot, 'Example')
      .filter((one) => nameIn(sentence, one, false) !== undefined)
      .map(({ ref }) => ref.key);

  it('names only the main product', () => {
    expect(
      mentioned("Runner tag from Example's docs: example-4vcpu-ubuntu."),
    ).toEqual(['example-runners']);
  });

  it('leaves a product named by its own name named', () => {
    expect(mentioned('Turn on Actions Cache for this repo.')).toEqual([
      'actions-cache',
    ]);
  });
});

describe("a workspace product's hosts", () => {
  // Buildrunner's stamped vaults (2026-11-17) list no host fact on any
  // product or company surface. 54 prod final choices of [code]forge, a
  // one-word name counted only with a second identifier, were refused though
  // the agent had read docs.buildrunner.test. Fails if someone drops the
  // company's domain from a workspace product's hosts, or gives it to a
  // competitor.
  it('include the company’s domain, so its pages identify the product', () => {
    const [codeforge, runners] = namedProductsOf(
      vault({ key: 'buildrunner.test', name: 'Buildrunner' }, [
        product('code-smith', '[code]forge', 3),
        product('buildrunner-runners', 'Buildrunner runners', 4),
      ]),
      'Buildrunner',
    );
    expect(
      [codeforge, runners].map(
        (one) =>
          one !== undefined && ownsHost(one, 'docs.buildrunner.test', '/'),
      ),
    ).toEqual([true, true]);
    expect(
      codeforge !== undefined &&
        ownsHost(codeforge, 'buildrunner.example.com.evil.example.net', '/'),
    ).toBe(false);
  });
});

describe("a product's own places on a host its site shares", () => {
  // Fails if someone gives judging's products bare hosts or the company key
  // again: for a product whose site is github.com/acme/tool (company key
  // github.com), any github.com page would be its second identifier (one
  // rule everywhere, `recordedHosts`).
  it('owns only its path on github.com', () => {
    const [tool] = namedProductsOf(
      vault({ key: 'github.com', name: 'Acme' }, [
        {
          ...product('tool', 'Acme Tool'),
          surfaces: [
            { kind: 'website', key: 'github.com/acme/tool', facts: {} },
            {
              kind: 'cli',
              key: 'npm:acme-tool',
              facts: {
                host: [
                  {
                    id: FACT_ID,
                    status: 'live' as const,
                    value: { host: 'github.com', path: '/acme/tool' },
                  },
                ],
              },
            },
          ] as never,
        },
      ]),
      'Acme',
    );
    expect(
      tool !== undefined && ownsHost(tool, 'github.com', '/acme/tool/issues'),
    ).toBe(true);
    expect(tool !== undefined && ownsHost(tool, 'github.com', '/other')).toBe(
      false,
    );
  });
});
