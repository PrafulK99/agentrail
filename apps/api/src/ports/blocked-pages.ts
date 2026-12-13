/**
 * A company's own page our capture could not read because the site refused
 * it (`blocked`), read instead through a scraping service (decision F,
 * 2026-11-08: Buildrunner's docs host refuses our collector on every page;
 * decided: "or you can use context.dev"). The Brand Vault reads a page this
 * way only after its capture came back blocked, and only on the company's
 * own domain.
 */
export interface BlockedPageReader {
  /**
   * The page as Markdown, and where reading it ended. Throws
   * `BlockedPageError`.
   */
  read(
    url: string,
  ): Promise<{ readonly finalUrl: string; readonly markdown: string }>;
}

/**
 * The page could not be read through the service. `failure` is what the
 * service answered, in its own words; `retriable` says whether asking again
 * can help: a busy or broken service can, a refused key or a page it could
 * not read either cannot. `providerRef` is the request id an operator quotes
 * to context.dev to trace a refused paid read.
 */
export class BlockedPageError extends Error {
  override readonly name = 'BlockedPageError';
  readonly provider = 'context_dev';

  constructor(
    readonly retriable: boolean,
    readonly failure: string,
    /** context.dev's request id; null when no answer arrived to carry one. */
    readonly providerRef: string | null,
    options?: ErrorOptions,
  ) {
    super(`context.dev could not read the page: ${failure}`, options);
  }
}
