import type { ReactNode } from 'react';
import type { CallToolResult } from '@modelcontextprotocol/client';
import type { z } from 'zod';
import { viewCopy as copy } from './copy';
import { errorTextOf, type ViewHost } from './host';
import type { ToolView } from './use-tool-view';

/**
 * What every view shows before its data: connecting, waiting for the tool,
 * the call cancelled, the tool's own error, or a result its contract does
 * not describe. `children` renders once a result has arrived and parsed.
 */
export function ViewFrame<T>({
  view,
  schema,
  children,
}: {
  view: ToolView;
  /** The contract of the tool's structured result. */
  schema: z.ZodType<T>;
  children: (data: T, result: CallToolResult, host: ViewHost) => ReactNode;
}) {
  if (view.error) {
    return (
      <p className="view-status" role="alert">
        {copy.notConnected}
      </p>
    );
  }
  if (!view.host || !view.result) {
    return (
      <p className="view-status" role="status">
        {!view.host
          ? copy.connecting
          : view.cancelled
            ? copy.cancelled(view.cancelled.reason)
            : copy.loading}
      </p>
    );
  }
  if (view.result.isError) {
    return (
      <p className="view-status" role="alert">
        {errorTextOf(view.result)}
      </p>
    );
  }
  const parsed = schema.safeParse(view.result.structuredContent);
  return parsed.success ? (
    children(parsed.data, view.result, view.host)
  ) : (
    <p className="view-status" role="alert">
      {copy.unreadable}
    </p>
  );
}
