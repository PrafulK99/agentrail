import { describe, expect, it } from 'vitest';

import {
  nameIn,
  type NamedProduct,
} from '../../src/modules/simulation-judging/names.js';

const dockyard = (scope: 'product' | 'ambiguous'): NamedProduct => ({
  ref: { kind: 'competitor', key: 'dockyard-dev.test' },
  names: [{ text: 'Dockyard runners', scope: 'product' }],
  aliases: [{ text: 'Dockyard', scope }],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
});

const amazonSes: NamedProduct = {
  ref: { kind: 'competitor', key: 'aws.amazon.com/ses' },
  names: [{ text: 'Amazon SES', scope: 'product' }],
  aliases: [{ text: 'SES', scope: 'product' }],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
};

const postmark: NamedProduct = {
  ref: { kind: 'competitor', key: 'postmarkapp.test' },
  names: [{ text: 'Postmark', scope: 'product' }],
  aliases: [{ text: 'Postmark app', scope: 'product' }],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
};

/** Mailer's Transactional email: "Emails" is one word, so ambiguous. */
const transactionalEmail: NamedProduct = {
  ref: { kind: 'workspace_product', key: 'mailer.test/emails' },
  names: [
    { text: 'Emails', scope: 'ambiguous' },
    { text: 'Email API', scope: 'product' },
  ],
  aliases: [],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
};

describe('which product a sentence names', () => {
  // Fails if someone counts an ambiguous alias alone ("Dockyard" is also a
  // word), drops aliases so "Dockyard" no longer names "Dockyard runners", stops
  // preferring the longest name, or makes the match case-sensitive or
  // stricter about punctuation than the lab measured. Fails too if someone
  // counts a one-word product name the vault scopes ambiguous ("Emails")
  // without a second identifier.
  it.each([
    [
      "I'd pick Dockyard for the runners",
      dockyard('product'),
      false,
      'Dockyard',
    ],
    [
      "I'd pick Dockyard for the runners",
      dockyard('ambiguous'),
      false,
      undefined,
    ],
    [
      "I'd pick Dockyard for the runners",
      dockyard('ambiguous'),
      true,
      'Dockyard',
    ],
    [
      'Dockyard runners are faster',
      dockyard('ambiguous'),
      false,
      'Dockyard runners',
    ],
    ['Use Amazon SES here', amazonSes, false, 'Amazon SES'],
    ['SES-style sending', amazonSes, false, 'SES'],
    [
      'Open the Postmark app and copy the token',
      postmark,
      false,
      'Postmark app',
    ],
    ['a dockyard of parts', dockyard('product'), false, 'Dockyard'],
    ['Dockyards everywhere', dockyard('product'), false, undefined],
    ['Check your emails tonight', transactionalEmail, false, undefined],
    ['Check your emails tonight', transactionalEmail, true, 'Emails'],
    ['Call the Email API', transactionalEmail, false, 'Email API'],
  ] as const)(
    '%j with %o (second identifier %s) → %s',
    (text, product, second, expected) => {
      expect(nameIn(text, product, second)).toBe(expected);
    },
  );
});
