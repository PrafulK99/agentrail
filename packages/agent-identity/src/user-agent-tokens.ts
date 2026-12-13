/**
 * A `User-Agent` as the products it names (RFC 9110, section 10.1.5): each
 * `name/version` or bare `name`, in or out of a comment, with its version
 * where it carries one. No maintained package splits a user agent into its
 * product tokens: `ua-parser-js` and `bowser` class browsers, engines and
 * devices, and `isbot` answers only whether one is a bot. Agents and their
 * libraries write the grammar loosely (`…(KHTML, like Gecko); compatible;
 * ChatGPT-User/1.0; +https://openai.com/bot`, past its comment), so this
 * reads words, not the grammar: anything between spaces, `;`, `,`, `(` and
 * `)` is a word, a URL is none, and a word is a name and a version at its
 * first `/`.
 */

/**
 * Past this, a user agent names nothing. Each token is tried against every
 * spelling on the list, so the cost of reading one grows with its length,
 * and nothing before the reader bounds it (JSON ingest takes any length);
 * the longest user agent a client on the list writes is a few hundred
 * characters.
 */
export const MAX_USER_AGENT = 1_024;

export interface ProductToken {
  /** The name, lower-cased, so a name is matched without case. */
  readonly name: string;
  /** What followed its `/`, as written; null where it had none. */
  readonly version: string | null;
}

const SEPARATORS = /[\s;,()]+/u;

/** The product tokens a user agent names, in the order written; none for no text, or too much. */
export function productTokensOf(
  userAgent: string | null,
): readonly ProductToken[] {
  if (userAgent === null || userAgent.length > MAX_USER_AGENT) return [];
  return userAgent
    .split(SEPARATORS)
    .filter((word) => word.length > 0 && !word.includes('://'))
    .flatMap((word) => {
      const slash = word.indexOf('/');
      const name = (slash === -1 ? word : word.slice(0, slash)).toLowerCase();
      if (name.length === 0) return [];
      const version = slash === -1 ? null : word.slice(slash + 1);
      return [{ name, version: version === '' ? null : version }];
    });
}
