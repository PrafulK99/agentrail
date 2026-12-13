import { expect, it } from 'vitest';

import { starterRegistrationSchema } from '../../src/modules/repositories/starter-service.js';

const registration = {
  name: 'nextjs',
  displayName: 'Next.js starter',
  ref: 'main',
  frameworks: ['Next.js'],
  tags: [],
  isDefault: false,
};

// A typo in the starters list, or a token pasted into a URL, is refused when
// the starter is registered rather than stored and failing every build.
it.each([
  'https://user:ghp_exampletoken@github.com/agentrail-co/starter-nextjs',
  'https://ghp_exampletoken@github.com/agentrail-co/starter-nextjs',
  'git@github.com:agentrail-co/starter-nextjs.git',
  'github.com/agentrail-co/starter-nextjs',
])('refuses the starter URL %s', (url) => {
  expect(
    starterRegistrationSchema.safeParse({ ...registration, url }).success,
  ).toBe(false);
});

it('accepts a public https starter URL', () => {
  expect(
    starterRegistrationSchema.safeParse({
      ...registration,
      url: 'https://github.com/agentrail-co/starter-nextjs',
    }).success,
  ).toBe(true);
});
