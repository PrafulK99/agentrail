/**
 * What changed in a hosted MCP server: its tools, as `tools/list` answers them on the live server
 * and on the preview. A tool changed when its description or input schema
 * differs; a server whose code changed but whose tools did not is not a
 * change (product doc edge case 12). Pure.
 */
import { isDeepStrictEqual } from 'node:util';

import type { McpTool } from '../../../ports/pr-check-web.js';

export interface ToolDiff {
  readonly added: { readonly name: string }[];
  readonly removed: { readonly name: string }[];
  readonly changed: { readonly name: string }[];
}

export function diffTools(
  live: readonly McpTool[],
  preview: readonly McpTool[],
): ToolDiff {
  const before = new Map(live.map((tool) => [tool.name, tool]));
  const after = new Map(preview.map((tool) => [tool.name, tool]));
  const named = (tool: McpTool) => ({ name: tool.name });
  return {
    added: preview.filter((tool) => !before.has(tool.name)).map(named),
    removed: live.filter((tool) => !after.has(tool.name)).map(named),
    changed: preview
      .filter((tool) => {
        const old = before.get(tool.name);
        return (
          old !== undefined &&
          (old.description !== tool.description ||
            // Object keys in any order, array order kept.
            !isDeepStrictEqual(old.inputSchema, tool.inputSchema))
        );
      })
      .map(named),
  };
}

export function toolsChanged(diff: ToolDiff): boolean {
  return diff.added.length + diff.removed.length + diff.changed.length > 0;
}
