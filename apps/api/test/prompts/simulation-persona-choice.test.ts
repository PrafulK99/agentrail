import { describe, expect, it } from 'vitest';

import { choiceSystem } from '../../src/prompts/simulation-persona/choice.js';

/**
 * The persona's choice prompt shows only what the run can answer: its
 * offered choices, and the examples of those choices.
 */
describe("the persona's choice prompt", () => {
  // Fails if someone shows a run with no browser an example answered with
  // `open_link`, which it is never offered: Haiku could copy an answer the
  // schema then refuses, and the agent would get no reply at all.
  it('shows each example only to a run offered its choice', () => {
    const withBrowser = choiceSystem([
      'reply',
      'not_waiting',
      'open_link',
      'approve_consent',
    ]);
    const withoutBrowser = choiceSystem(['reply', 'not_waiting']);

    expect(withBrowser).toContain('<choice>open_link</choice>');
    expect(withoutBrowser).not.toContain('open_link');
    expect(withoutBrowser).toContain('<choice>reply</choice>');
  });
});
