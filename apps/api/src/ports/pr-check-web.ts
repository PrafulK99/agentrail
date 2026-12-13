/**
 * The public web a PR check reads: pkg.pr.new's builds, npm's registry metadata, docs
 * pages and hosted MCP servers on the live host and on a preview. No
 * credentials: everything read is public, and a preview that asks for a
 * sign-in is an answer the check reports.
 */
export interface PrCheckWeb {
  /** Whether a package build answers at `url` (HEAD): 200 found, 404 not. Throws `PrCheckWebError` otherwise. */
  packageBuildExists(url: string): Promise<boolean>;
  /** npm's full metadata for the package (its "packument"), parsed JSON. Throws `PrCheckWebError` unless npm answers 200. */
  readNpmPackument(packageName: string): Promise<unknown>;
  /** The bytes of a package build's tarball. Throws `PrCheckWebError` unless it answers 200. */
  downloadPackage(url: string): Promise<Uint8Array>;
  /**
   * A page's status and body, whatever the status: both are what a docs
   * page's change is read from. The address comes from a repository (a
   * deployment's `environment_url`) or a run's record, so only a public
   * https address is read, redirects included: throws `PrCheckPageRefusedError`
   * for any other.
   */
  readPage(url: string): Promise<{ status: number; body: string }>;
  /**
   * A hosted MCP server's tools, over streamable HTTP with no sign-in, or
   * `needs_sign_in` when it answers 401 or 403. Only a public https address
   * is read: throws `PrCheckPageRefusedError` for any other.
   */
  readMcpTools(url: string): Promise<McpToolsRead>;
  /** Closes the connections it keeps; the app's close calls it. */
  close(): Promise<void>;
}

/** One tool as `tools/list` answers it: what an agent sees of it. */
export interface McpTool {
  readonly name: string;
  readonly description: string | null;
  readonly inputSchema: unknown;
}

export type McpToolsRead =
  | { readonly kind: 'tools'; readonly tools: readonly McpTool[] }
  | { readonly kind: 'needs_sign_in' };

/**
 * A page was not read because it, or a redirect it answered, is not a
 * public https address: another scheme, a name that leads nowhere, or one
 * that leads to a private or internal address.
 */
export class PrCheckPageRefusedError extends Error {
  override readonly name = 'PrCheckPageRefusedError';
}

/**
 * A read of the public web failed. `retriable` says whether asking again can
 * help: no answer, 408, 429 or 5xx can; another answer would come again.
 */
export class PrCheckWebError extends Error {
  override readonly name = 'PrCheckWebError';

  constructor(
    readonly retriable: boolean,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
