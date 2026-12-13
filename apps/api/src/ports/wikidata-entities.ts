/**
 * Wikidata's items for a company, read through Wikidata's public API. The
 * Brand Vault reads them for the company's name. Not every company has an item: none is an answer, not a failure.
 */
export interface WikidataEntityLookup {
  /**
   * The company's own items, as Wikidata served them, or null when it has
   * none. `named` are the items the company's own JSON-LD names as its
   * `sameAs`: when there are any, those are asked for and nothing is
   * searched. Otherwise the items whose official website (P856) is the
   * domain's site, kept only when their instance-of (P31) is a company: a
   * site also names its SDKs' items (Mailer's `mailer`, a Python library).
   * Throws `WikidataError`.
   */
  companyItems(
    domain: string,
    named: readonly string[],
  ): Promise<WikidataEntities | null>;
}

/** One answer of Wikidata's API: where it was asked and the JSON it sent. */
export interface WikidataEntities {
  readonly url: string;
  readonly text: string;
}

/**
 * Wikidata could not be read. `failure` is what it answered, in its own
 * words; `retriable` says whether asking again can help: a busy or broken
 * service can, a request it rejects cannot.
 */
export class WikidataError extends Error {
  override readonly name = 'WikidataError';
  readonly provider = 'wikidata';

  constructor(
    readonly retriable: boolean,
    readonly failure: string,
    options?: ErrorOptions,
  ) {
    super(`Reading the company's Wikidata items failed: ${failure}`, options);
  }
}
