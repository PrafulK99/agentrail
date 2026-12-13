import { expect, it } from 'vitest';

import { createAgentMailClient } from '../../src/adapters/agentmail/agentmail-client.js';

/**
 * The address an attempt's simulated user types into a product's sign-up
 * form. Products check it as an email address: the part before the `@` may
 * hold at most 64 characters (RFC 5321), and common checks, Zod's
 * `.email()` among them, refuse a `*`.
 */

// Fails if someone builds the address from more than the attempt (the org,
// the workflow and the run joined by `*` was proposed on 2026-11-19: three
// ids are over 100 characters, and the `*` is refused), or from anything
// that does not tell two attempts apart.
it('is the shared inbox, a plus, and the attempt alone, short enough for any sign-up form', () => {
  const inbox = createAgentMailClient({
    apiKey: 'agentmail-test-key',
    inbox: 'agentrail-test',
  });
  const address = inbox.addressOf('0195b2aa-0000-7000-8000-000000000021');

  expect(address).toBe(
    'agentrail-test+0195b2aa000070008000000000000021@agentmail.to',
  );
  const [local] = address.split('@');
  expect(local?.length).toBeLessThanOrEqual(64);
  expect(local).toMatch(/^[a-z0-9-]+\+[0-9a-f]+$/);
  expect(inbox.addressOf('0195b2aa-0000-7000-8000-000000000022')).not.toBe(
    address,
  );
});
