import { describe, expect, it } from 'vitest';

import {
  checkEdit,
  type CheckedFact,
} from '../../src/modules/recommendations/edit-checks.js';
import { recheckOutcome } from '../../src/modules/recommendations/test-service.js';

// Northwind Runners (fictional), labelled example.
const f2404 = '01900000-0000-7000-8000-0000000000f1';
const fOther = '01900000-0000-7000-8000-0000000000f2';
const page = 'https://docs.northwind.example/introduction/quickstart.md';
const live =
  '| Label | OS |\n| `northwind-2vcpu-ubuntu-2204` | Ubuntu 22.04 |\n| `northwind-4vcpu` | Ubuntu 22.04 |\n';
const facts = new Map<string, CheckedFact>([
  [
    f2404,
    {
      valueText: 'northwind-2vcpu-ubuntu-2404 runs Ubuntu 24.04',
      sources: [
        {
          url: 'https://northwind.example/docs/instance-types',
          excerpt: 'northwind-2vcpu-ubuntu-2404 · Ubuntu 24.04 · 2 vCPU',
        },
      ],
    },
  ],
  [
    fOther,
    {
      valueText: 'ARM64 runners',
      sources: [{ url: 'https://shipfox.example/runners', excerpt: null }],
    },
  ],
]);
const isCompanySource = (url: string) =>
  new URL(url).hostname.endsWith('northwind.example');
const row = (after: string, factIds = [f2404]) => ({
  targets: [
    {
      change: 'passages' as const,
      url: page,
      passages: [
        {
          before: '| `northwind-2vcpu-ubuntu-2204` | Ubuntu 22.04 |\n',
          after,
          factIds,
        },
      ],
    },
  ],
  facts,
  isCompanySource,
  captured: new Map([[page, live]]),
  askTexts: ['Migrate this repo to Northwind runners on Ubuntu 24.04.'],
});

describe('the edit checks', () => {
  it('passes a row every value of which a cited fact holds', () => {
    expect(
      checkEdit(
        row(
          '| `northwind-2vcpu-ubuntu-2204` | Ubuntu 22.04 |\n| `northwind-2vcpu-ubuntu-2404` | Ubuntu 24.04 |\n',
        ),
      ),
    ).toEqual({ ok: true });
  });

  it('refuses a number no cited fact holds', () => {
    expect(
      checkEdit(
        row(
          '| `northwind-2vcpu-ubuntu-2204` | Ubuntu 22.04 |\n| `northwind-64vcpu` | 64 vCPU |\n',
        ),
      ),
    ).toMatchObject({ ok: false, check: 2 });
  });

  it('refuses a fact whose source is not on a company surface', () => {
    expect(
      checkEdit(
        row('| `northwind-2vcpu-ubuntu-2204` | ARM64 runners |\n', [fOther]),
      ),
    ).toMatchObject({ ok: false, check: 1 });
  });

  it('refuses a passage not found exactly once in the captured page', () => {
    const input = row('| `x` | Ubuntu 24.04 |\n');
    expect(
      checkEdit({
        ...input,
        targets: [
          {
            ...input.targets[0]!,
            passages: [
              {
                before: 'Ubuntu 22.04',
                after: 'Ubuntu 24.04',
                factIds: [f2404],
              },
            ],
          },
        ],
      }),
    ).toMatchObject({ ok: false, check: 4 });
  });
});

describe('a Recheck', () => {
  const cc = '01900000-0000-7000-8000-0000000000c1';
  const oc = '01900000-0000-7000-8000-0000000000c2';
  it('is Fixed only with two clean runs on every pair that had hit it', () => {
    expect(
      recheckOutcome(
        6,
        [
          { agentModelId: cc, reached: 3, hit: 0 },
          { agentModelId: oc, reached: 1, hit: 0 },
        ],
        [cc, oc],
      ),
    ).toBe('too_few_reached');
    expect(
      recheckOutcome(
        6,
        [
          { agentModelId: cc, reached: 3, hit: 0 },
          { agentModelId: oc, reached: 2, hit: 0 },
        ],
        [cc, oc],
      ),
    ).toBe('fixed');
    expect(
      recheckOutcome(6, [{ agentModelId: cc, reached: 3, hit: 1 }], [cc]),
    ).toBe('still_hit');
    expect(recheckOutcome(0, [], [cc])).toBe('no_pair_completed');
  });
});
