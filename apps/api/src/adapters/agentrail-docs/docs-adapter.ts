/**
 * Agentrail's public docs, read for Ask Agentrail: the list of pages
 * (`llms.txt`) and one page as markdown. The docs change when a merge to main
 * publishes them, never within the hour, so each answer is kept in memory for
 * an hour per API task.
 *
 * What the chat can act on comes back as a refusal for the model to read, not
 * an exception: a page that does not exist, or docs that could not be reached.
 * Docs that could not be reached are also handed to `unreachable`, since the
 * model's sentence alone tells an operator nothing.
 */

const DOCS_ORIGIN = 'https://www.agentrail.co';
const DOCS_HOSTS = new Set(['agentrail.co', 'www.agentrail.co']);
const DOCS_FETCH_TIMEOUT_MS = 10_000;
const DOCS_CACHE_MS = 3_600_000;

const NO_SUCH_PAGE = 'No docs page has that path.';
const UNREACHABLE = "Agentrail's docs could not be reached.";

export type DocsAnswer =
  | { readonly kind: 'page'; readonly text: string }
  | { readonly kind: 'error'; readonly message: string };

export interface AgentrailDocs {
  /** Every page, with its one-line description and link. */
  list(): Promise<DocsAnswer>;
  /**
   * One page, given as its docs link (`https://agentrail.co/docs/guides/x`,
   * with or without `www` and `.md`) or its path (`/guides/x`).
   */
  read(page: string): Promise<DocsAnswer>;
}

/** The docs did not answer, or answered with a failure status. */
export class AgentrailDocsUnreachableError extends Error {
  override readonly name = 'AgentrailDocsUnreachableError';

  constructor(
    readonly url: string,
    readonly status: number | null,
    options?: { cause?: unknown },
  ) {
    super(
      status === null
        ? `Reading ${url} did not complete`
        : `Reading ${url} answered ${status}`,
      options,
    );
  }
}

export function createAgentrailDocs(deps: {
  unreachable: (error: AgentrailDocsUnreachableError) => void;
  now?: () => number;
}): AgentrailDocs {
  const now = deps.now ?? Date.now;
  const cache = new Map<
    string,
    { readonly text: string; readonly until: number }
  >();

  function unreachable(error: AgentrailDocsUnreachableError): DocsAnswer {
    deps.unreachable(error);
    return { kind: 'error', message: UNREACHABLE };
  }

  async function fetchText(url: URL): Promise<DocsAnswer> {
    const cached = cache.get(url.href);
    if (cached && cached.until > now())
      return { kind: 'page', text: cached.text };
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        signal: AbortSignal.timeout(DOCS_FETCH_TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      // fetch rejects a failed connection with a TypeError, and the timeout
      // with a DOMException named TimeoutError; anything else is a defect.
      if (
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === 'TimeoutError')
      )
        return unreachable(
          new AgentrailDocsUnreachableError(url.href, null, { cause: error }),
        );
      throw error;
    }
    if (response.status === 404)
      return { kind: 'error', message: NO_SUCH_PAGE };
    if (!response.ok)
      return unreachable(
        new AgentrailDocsUnreachableError(url.href, response.status),
      );
    cache.set(url.href, { text, until: now() + DOCS_CACHE_MS });
    return { kind: 'page', text };
  }

  return {
    list: () => fetchText(new URL('/docs/llms.txt', DOCS_ORIGIN)),
    async read(page) {
      const url = pageUrlOf(page);
      return url ? fetchText(url) : { kind: 'error', message: NO_SUCH_PAGE };
    },
  };
}

/**
 * The page's markdown address, or null for a link outside the docs. Resolving
 * through `URL` removes `..`, so a path cannot climb out of `/docs/`.
 */
function pageUrlOf(page: string): URL | null {
  const url = page.startsWith('/')
    ? new URL(`/docs${page}`, DOCS_ORIGIN)
    : URL.parse(page);
  if (
    url === null ||
    url.protocol !== 'https:' ||
    !DOCS_HOSTS.has(url.hostname) ||
    !url.pathname.startsWith('/docs/')
  )
    return null;
  const path = url.pathname.replace(/\.md$/, '').replace(/\/$/, '');
  return new URL(`${path}.md`, DOCS_ORIGIN);
}
