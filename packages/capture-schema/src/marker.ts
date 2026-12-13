import { InvalidMarkerInputError } from './errors.js';

/**
 * Planted markers (docs/research/agent-journey-correlation.md, 5.2 and 15.1).
 *
 * Our edge plants a marker in a response; when it comes back on another
 * request, the two steps are proven to belong together, with direction. A
 * marker is 64 random bits in Crockford base32 (13 characters) plus one check
 * character. A per-link marker adds a two-character link index before the
 * check, so k sub-agents that each follow a different link of one page echo
 * k different markers and the fan-out is proven lane by lane.
 *
 * Agents case-fold and "clean" URLs when they copy them, so parsing ignores
 * case and reads Crockford's look-alikes (I and L as 1, O as 0). The check
 * character is Luhn mod 32, which catches every single-character
 * substitution: a corrupted marker matches nothing rather than matching
 * another journey by luck.
 *
 * Pure: randomness is the caller's, so the edge mints with its own source and
 * tests mint with a fixed one.
 */

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BASE = ALPHABET.length;
const PAYLOAD_LENGTH = 13;
const LINK_LENGTH = 2;
const RANDOM_BYTES = 8;
export const MAX_LINK_INDEX = BASE ** LINK_LENGTH - 1;

const VALUE_OF = new Map<string, number>(
  [...ALPHABET].map((character, value) => [character, value]),
);

/** Crockford's reading of characters people and agents mistype. */
function canonical(raw: string): string {
  return raw
    .toUpperCase()
    .replaceAll('-', '')
    .replaceAll('I', '1')
    .replaceAll('L', '1')
    .replaceAll('O', '0');
}

function checkValue(values: readonly number[]): number {
  let sum = 0;
  let factor = 2;
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index];
    if (value === undefined)
      throw new InvalidMarkerInputError('Index out of range.');
    const addend = factor * value;
    sum += Math.floor(addend / BASE) + (addend % BASE);
    factor = factor === 2 ? 1 : 2;
  }
  return (BASE - (sum % BASE)) % BASE;
}

function characters(values: readonly number[]): string {
  return values
    .map((value) => {
      const character = ALPHABET[value];
      if (character === undefined)
        throw new InvalidMarkerInputError(`No character for ${String(value)}.`);
      return character;
    })
    .join('');
}

function withCheck(values: readonly number[]): string {
  return characters([...values, checkValue(values)]);
}

/** A response marker from eight random bytes. */
export function mintMarker(random: Uint8Array): string {
  if (random.length !== RANDOM_BYTES)
    throw new InvalidMarkerInputError(
      `A marker needs ${String(RANDOM_BYTES)} random bytes, not ${String(random.length)}.`,
    );
  let bits = 0n;
  for (const byte of random) bits = (bits << 8n) | BigInt(byte);
  const values: number[] = [];
  for (let index = PAYLOAD_LENGTH - 1; index >= 0; index -= 1)
    values.push(Number((bits >> BigInt(index * 5)) & 31n));
  return withCheck(values);
}

export type ParsedMarker =
  | {
      readonly valid: true;
      readonly base: string;
      readonly link: number | null;
    }
  | { readonly valid: false; readonly reason: 'length' | 'alphabet' | 'check' };

/** Reads a marker as an agent sent it back. */
export function parseMarker(raw: string): ParsedMarker {
  const text = canonical(raw);
  if (
    text.length !== PAYLOAD_LENGTH + 1 &&
    text.length !== PAYLOAD_LENGTH + LINK_LENGTH + 1
  )
    return { valid: false, reason: 'length' };
  const values: number[] = [];
  for (const character of text) {
    const value = VALUE_OF.get(character);
    if (value === undefined) return { valid: false, reason: 'alphabet' };
    values.push(value);
  }
  const check = values.pop();
  if (check !== checkValue(values)) return { valid: false, reason: 'check' };
  const base = characters(values.slice(0, PAYLOAD_LENGTH));
  if (values.length === PAYLOAD_LENGTH)
    return { valid: true, base, link: null };
  const [high, low] = values.slice(PAYLOAD_LENGTH);
  if (high === undefined || low === undefined)
    throw new InvalidMarkerInputError('A link marker lost its index.');
  return { valid: true, base, link: high * BASE + low };
}

/** The marker for one link of a response, so each lane is proven on its own. */
export function linkMarker(marker: string, index: number): string {
  const parsed = parseMarker(marker);
  if (!parsed.valid || parsed.link !== null)
    throw new InvalidMarkerInputError(`Not a response marker: ${marker}.`);
  if (!Number.isInteger(index) || index < 0 || index > MAX_LINK_INDEX)
    throw new InvalidMarkerInputError(
      `A link index is 0 to ${String(MAX_LINK_INDEX)}, not ${String(index)}.`,
    );
  const values = [...parsed.base].map((character) => {
    const value = VALUE_OF.get(character);
    if (value === undefined)
      throw new InvalidMarkerInputError(`Not in the alphabet: ${character}.`);
    return value;
  });
  values.push(Math.floor(index / BASE), index % BASE);
  return withCheck(values);
}
