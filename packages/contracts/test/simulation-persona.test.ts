import { describe, expect, it } from 'vitest';

import {
  simulationPageNodeSchema,
  simulationPersonaConsentButtonAnswerSchema,
  simulationPersonaLoginFieldsAnswerSchema,
  simulationPersonaPageAnswerSchema,
  simulationPersonaPageSchema,
} from '../src/index.js';

/**
 * The persona's page-reading schemas: CDP flattens accessibility nodes starting
 * at 1, and `consent_button` uses `null` to say no approval button is present
 * on the page rather than a negative sentinel.
 */
describe('simulation persona page schemas', () => {
  // Fails if someone reverts `consent_button` to disallow `null` (re-breaking
  // pages with no approval button) or rejects valid 1-based node numbers.
  it('accepts { node: null } and 1-based node numbers for consent_button', () => {
    expect(
      simulationPersonaConsentButtonAnswerSchema.parse({ node: null }),
    ).toEqual({ node: null });
    expect(simulationPersonaPageAnswerSchema.parse({ node: null })).toEqual({
      node: null,
    });
    expect(
      simulationPersonaConsentButtonAnswerSchema.parse({ node: 1 }),
    ).toEqual({ node: 1 });
  });

  // Fails if someone weakens node numbers back to `.nonnegative()` or drops
  // `.min(1)`: 0 or negative sentinels like -1 would pass validation instead of
  // being rejected as invalid schema shapes.
  it.each([
    { label: 'negative consent_button node (-1)', value: { node: -1 } },
    { label: 'zero consent_button node (0)', value: { node: 0 } },
    {
      label: 'zero login_fields node',
      value: { login: 0, password: 2, submit: 3 },
    },
    {
      label: 'negative login_fields node',
      value: { login: 1, password: -1, submit: 3 },
    },
  ])('refuses $label', ({ value }) => {
    expect(simulationPersonaPageAnswerSchema.safeParse(value).success).toBe(
      false,
    );
  });

  // Fails if someone widens `simulationPageNodeSchema.n` or `login_fields` back
  // to accept 0 or negative numbers.
  it('refuses 0 and negative node numbers on page nodes and login_fields', () => {
    expect(
      simulationPageNodeSchema.safeParse({ n: 0, role: 'button', name: 'Go' })
        .success,
    ).toBe(false);
    expect(
      simulationPageNodeSchema.safeParse({ n: -1, role: 'button', name: 'Go' })
        .success,
    ).toBe(false);
    expect(
      simulationPersonaLoginFieldsAnswerSchema.safeParse({
        login: 0,
        password: 2,
        submit: 3,
      }).success,
    ).toBe(false);
  });

  // Fails if someone removes `acceptsNullNode` from `simulationPersonaPageSchema`
  // or makes it required (breaking older runners/base images that omit it).
  it('accepts optional acceptsNullNode boolean on page requests for rolling deploys', () => {
    const page = {
      url: 'https://app.example.com/oauth/consent',
      nodes: [{ n: 1, role: 'button', name: 'Approve' }],
    };
    expect(
      simulationPersonaPageSchema.parse({
        purpose: 'consent_button',
        page,
      }),
    ).toEqual({ purpose: 'consent_button', page });
    expect(
      simulationPersonaPageSchema.parse({
        purpose: 'consent_button',
        page,
        acceptsNullNode: true,
      }),
    ).toEqual({ purpose: 'consent_button', page, acceptsNullNode: true });
    expect(
      simulationPersonaPageSchema.safeParse({
        purpose: 'consent_button',
        page,
        acceptsNullNode: 'yes',
      }).success,
    ).toBe(false);
  });
});
