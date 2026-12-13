import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';

/**
 * The MCP Apps views: self-contained HTML that a host shows with a
 * tool's result, built by @agentrail/agent-views. A host without views uses the
 * tool's text and structured result, which stay complete.
 */
const VIEW_NAMES = ['simulation-run'] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

export function viewUri(name: ViewName): string {
  return `ui://agentrail/${name}.html`;
}

export { RESOURCE_MIME_TYPE };

/**
 * Where a view's "Open in Agentrail" goes, in the `_meta` of the result of a
 * tool with a view. Hosts without views ignore it.
 */
export const WEB_APP_URL_META = 'co.agentrail/webAppUrl';

export type ViewPages = Readonly<Record<ViewName, string>>;

const require = createRequire(import.meta.url);

/**
 * Each built view, read once at startup. A missing one fails startup: the
 * views package is built before the API.
 */
export async function loadViews(): Promise<ViewPages> {
  const pages = await Promise.all(
    VIEW_NAMES.map(
      async (name) =>
        [
          name,
          await readFile(
            require.resolve(`@agentrail/agent-views/${name}.html`),
            'utf8',
          ),
        ] as const,
    ),
  );
  return Object.fromEntries(pages) as Record<ViewName, string>;
}
