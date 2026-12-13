import type { LinkageEvent } from './event.js';

/**
 * Pure readings of one stored step that every reader of a journey shares:
 * whether its call failed, and its path as a template. They read the wire
 * shape only.
 */

/**
 * Whether a call failed: an error status, a JSON-RPC error, or a tool's own
 * answer that said so. Null where the answer was not read: a tool call can
 * fail inside a success, so for a tool its status alone decides nothing.
 */
export function callFailed(
  event: Pick<LinkageEvent, 'http' | 'content'>,
): boolean | null {
  if (answerFailed(event.content)) return true;
  const status = event.http?.status ?? null;
  if (status !== null && status >= 400) return true;
  // A tool's own answer decides, whatever its status said.
  if ((event.http?.tool ?? null) !== null)
    return event.content?.isError === false ? false : null;
  return status === null ? null : false;
}

/** Whether a JSON-RPC answer said it failed: a tool's error result, or an error. */
function answerFailed(content: LinkageEvent['content']): boolean {
  return content?.isError === true || (content?.errorCode ?? null) !== null;
}

/** An API version segment (`v1`, `v20`), which a template keeps. */
const VERSION = /^v\d+$/u;

/**
 * A path as a template: its query dropped and every segment that holds a
 * digit, other than an API version, read as `:id`.
 */
export function pathTemplate(path: string): string {
  const queryAt = path.indexOf('?');
  const bare = queryAt === -1 ? path : path.slice(0, queryAt);
  return bare
    .split('/')
    .map((segment) =>
      /\d/u.test(segment) && !VERSION.test(segment) ? ':id' : segment,
    )
    .join('/');
}
