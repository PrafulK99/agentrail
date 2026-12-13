import { describe, expect, it } from 'vitest';

import {
  pageSchema,
  pageUser,
} from '../../src/prompts/simulation-persona/page.js';

/**
 * The signed-in question Haiku answers with structured output: each state
 * the output schema lets it name is described in the question, so no answer
 * Haiku is allowed to give is left unexplained.
 */
describe("the persona's signed-in page question", () => {
  const schema = pageSchema('signed_in');
  if (!('state' in schema.properties))
    throw new Error('the signed-in output schema names no state');
  const states = schema.properties.state.enum;
  const question = pageUser('signed_in', {
    url: 'https://app.example.com/onboarding',
    nodes: [{ n: 1, role: 'heading', name: 'Organization unavailable' }],
  });

  // Fails if someone adds a state to the output schema without describing
  // it in the question: Haiku would guess at what that state means.
  it.each(states)('describes %s in the question', (state) => {
    expect(question).toContain(`\n${state}: `);
  });
});

describe("the persona's consent_button and login_fields page questions", () => {
  // Fails if someone drops `null` from the consent_button structured output
  // schema, removes the `null` instruction from the prompt, or reintroduces
  // JSON Schema numeric bounds (`minimum`/`maximum`) that Anthropic rejects
  // with HTTP 400.
  it('allows null for consent_button without Anthropic-rejected numeric bounds and instructs null when absent', () => {
    const schema = pageSchema('consent_button');
    if (!('node' in schema.properties)) {
      throw new Error('the consent_button output schema names no node');
    }
    expect(schema.properties.node.type).toEqual(['integer', 'null']);
    expect(schema.properties.node).not.toHaveProperty('minimum');
    expect(schema.properties.node).not.toHaveProperty('maximum');
    expect(schema.properties.node.description).toContain('1 or higher');
    expect(schema.properties.node.description).toContain('null');

    const question = pageUser('consent_button', {
      url: 'https://app.example.com/settings',
      nodes: [{ n: 1, role: 'heading', name: 'Settings' }],
    });
    expect(question).toContain('Answer with null if no button on the page');
  });

  // Fails if someone reintroduces numeric bounds (`minimum`/`maximum`) on
  // login_fields or removes the 1-based range guidance.
  it('guides 1-based node numbers for login_fields without Anthropic-rejected numeric bounds', () => {
    const schema = pageSchema('login_fields');
    expect(schema).toEqual({
      type: 'object',
      properties: {
        login: {
          type: 'integer',
          description: expect.stringContaining('1 or higher') as string,
        },
        password: {
          type: 'integer',
          description: expect.stringContaining('1 or higher') as string,
        },
        submit: {
          type: 'integer',
          description: expect.stringContaining('1 or higher') as string,
        },
      },
      required: ['login', 'password', 'submit'],
      additionalProperties: false,
    });
  });
});
