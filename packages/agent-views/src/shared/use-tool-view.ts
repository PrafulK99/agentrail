import { useState } from 'react';
import type { CallToolResult } from '@modelcontextprotocol/client';
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import { LinkNotOpenedError, type ViewHost } from './host';

export interface ToolView {
  /** Null until the host has connected. */
  readonly host: ViewHost | null;
  readonly error: Error | null;
  /** What the agent passed to the tool, once the host has sent it. */
  readonly input: Record<string, unknown>;
  /** What the tool returned, once the host has sent it. */
  readonly result: CallToolResult | undefined;
  /** Set when the host cancelled the tool call: no result will come. */
  readonly cancelled: { readonly reason: string | undefined } | null;
  readonly fullScreen: boolean;
}

/**
 * Connects to the host and follows its theme: the tool's input and result as
 * they arrive, and a host the view's actions go through.
 */
export function useToolView(name: string): ToolView {
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [result, setResult] = useState<CallToolResult>();
  const [cancelled, setCancelled] = useState<ToolView['cancelled']>(null);
  const [displayMode, setDisplayMode] = useState<McpUiDisplayMode>();
  const { app, error } = useApp({
    appInfo: { name, version: '1.0.0' },
    capabilities: {},
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (params) => setResult(params);
      created.ontoolcancelled = (params) =>
        setCancelled({ reason: params.reason });
      created.onhostcontextchanged = (context) => {
        if (context.displayMode) setDisplayMode(context.displayMode);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());

  const context = app?.getHostContext();
  const mode = displayMode ?? context?.displayMode ?? 'inline';
  const canExpand =
    mode !== 'fullscreen' &&
    (context?.availableDisplayModes?.includes('fullscreen') ?? false);
  const host: ViewHost | null = app
    ? {
        callTool: (toolName, args) =>
          app.callServerTool({ name: toolName, arguments: args }),
        openLink: async (url) => {
          const opened = await app.openLink({ url });
          if (opened.isError)
            throw new LinkNotOpenedError(
              'Opening a link failed: the host refused to open it',
            );
        },
        ...(canExpand
          ? {
              expand: async () => {
                const shown = await app.requestDisplayMode({
                  mode: 'fullscreen',
                });
                setDisplayMode(shown.mode);
              },
            }
          : {}),
      }
    : null;
  return {
    host,
    error,
    input,
    result,
    cancelled,
    fullScreen: mode === 'fullscreen',
  };
}
