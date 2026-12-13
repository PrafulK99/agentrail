import { randomInt } from 'node:crypto';

import { ProductRequestError } from './product-requests.js';

/**
 * The text a run's agent sees where the product's test key would be: the real key's prefix -- its text up to the last `_`
 * or `-` within its first 16 characters -- then random characters of the
 * alphabet the rest of the key uses, to the key's length. An SDK that checks
 * a key's shape accepts it; the proxy swaps it for the real key on the
 * product's hosts. Made at claim, per execution. The prefix always leaves a
 * tail to replace, and a placeholder equal to the key is refused: the agent
 * would hold the real key.
 */

const PREFIX_WINDOW = 16;

const CLASSES = [
  'abcdefghijklmnopqrstuvwxyz',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  '0123456789',
] as const;

function prefixOf(key: string): string {
  const window = key.slice(0, PREFIX_WINDOW);
  const cut = Math.max(window.lastIndexOf('_'), window.lastIndexOf('-'));
  return cut === -1 || cut + 1 === key.length ? '' : key.slice(0, cut + 1);
}

/** Each character class the tail uses whole, and any other character as itself. */
function alphabetOf(tail: string): string {
  const used = new Set(tail);
  const classes = CLASSES.filter((chars) =>
    [...chars].some((char) => used.has(char)),
  );
  const others = [...used].filter(
    (char) => !CLASSES.some((chars) => chars.includes(char)),
  );
  return classes.join('') + others.join('');
}

export function placeholderFor(
  key: string,
  pick: (max: number) => number = randomInt,
): string {
  const prefix = prefixOf(key);
  const tail = key.slice(prefix.length);
  const alphabet = alphabetOf(tail);
  let random = '';
  for (let i = 0; i < tail.length; i += 1) {
    random += alphabet.charAt(pick(alphabet.length));
  }
  const placeholder = prefix + random;
  if (placeholder === key) {
    throw new ProductRequestError(
      'The test key has no part a placeholder can replace, so it was not given to the agent.',
    );
  }
  return placeholder;
}
