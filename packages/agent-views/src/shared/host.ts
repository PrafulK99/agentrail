import type { CallToolResult } from '@modelcontextprotocol/client';

/** What a view may ask of the host it runs in. */
export interface ViewHost {
  /**
   * Calls one of this server's tools: the same authorization as any call the
   * agent makes.
   */
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult>;
  openLink(url: string): Promise<void>;
  /** Present when the host can show the view full screen and does not yet. */
  expand?: () => Promise<void>;
}

/** Where the server says the web app is, for "Open in Agentrail". */
const WEB_APP_URL_META = 'co.agentrail/webAppUrl';

/** The pages of the web app the views open, as agentrail/apps/web/lib/routes.ts names them. */
export const webPaths = {
  execution: (runId: string) => `/executions/${encodeURIComponent(runId)}`,
} as const;

export function webAppUrlOf(result: CallToolResult): string | undefined {
  const url = result._meta?.[WEB_APP_URL_META];
  return typeof url === 'string' ? url : undefined;
}

/** The text a tool returned with an error, which says what went wrong. */
export function errorTextOf(result: CallToolResult): string {
  return result.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n');
}

/** A tool the view called answered with an error. */
export class ToolCallError extends Error {
  override readonly name = 'ToolCallError';

  constructor(toolName: string, result: CallToolResult) {
    super(`Calling ${toolName} failed: ${errorTextOf(result)}`);
  }
}

/** The host refused to open a link the view asked it to. */
export class LinkNotOpenedError extends Error {
  override readonly name = 'LinkNotOpenedError';
}

/** The view's page is missing the element the view renders into. */
export class ViewMountError extends Error {
  override readonly name = 'ViewMountError';
}
