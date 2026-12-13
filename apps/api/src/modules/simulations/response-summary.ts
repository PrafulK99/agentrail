import { NodeHtmlMarkdown } from 'node-html-markdown';

/** A body that is an HTML document, as research-service.ts tells them apart. */
const HTML_DOCUMENT = /^\s*(?:<!doctype html|<html[\s>])/iu;

/** The document's title element: the first `<title>`, the one its head holds. */
const HTML_TITLE = /<title[^>]*>([\s\S]*?)<\/title>/iu;

/**
 * The longest plain-text body shown as it is: an error line such as
 * "Invalid API key", where a longer one is a page of text.
 */
const PLAIN_LINE = 200;

/**
 * One line of a pretty-printed JSON error, as judging stores a body's first
 * error line: `"message": "Not found",`.
 */
const JSON_MESSAGE_LINE =
  /^"(?:message|error|detail|title)"\s*:\s*"((?:[^"\\]|\\.)*)",?$/u;

/** A line that is a piece of a JSON body: a key and value, or a bracket. */
const JSON_PIECE = /^(?:"[^"]*"\s*:|[{}[\]],?$)/u;

/** The fields an API's error body says what went wrong in, in plain words. */
const MESSAGE_FIELDS = ['message', 'error', 'detail', 'title'] as const;

/**
 * What the run page says of a response body, never the body itself: a page's
 * title ("Page not found · Agentrail"), the message an error body gives
 * (`{"message": "There is nothing at this address."}`), or a plain-text body
 * of one short line ("Invalid API key"). Anything else is not shown: its status is on the line, and the step's evidence link opens the
 * whole exchange. Without this, a run page showed 3,000 characters of a 404
 * page's HTML.
 */
export function responseSummary(body: string | null): string | null {
  if (body === null) return null;
  if (HTML_DOCUMENT.test(body)) {
    const title = HTML_TITLE.exec(body)?.[1];
    const text =
      title === undefined ? '' : NodeHtmlMarkdown.translate(title).trim();
    return text === '' ? null : `Page title: ${text}`;
  }
  const json = jsonOf(body);
  if (json === undefined) {
    const line = body.trim();
    const field = JSON_MESSAGE_LINE.exec(line)?.[1];
    if (field !== undefined) return messageOf(jsonOf(`{"message":"${field}"}`));
    // Any other piece of a JSON body (`"statusCode": 404,`, a lone `{`).
    if (JSON_PIECE.test(line)) return null;
    return line !== '' &&
      !line.startsWith('<') &&
      !line.includes('\n') &&
      line.length <= PLAIN_LINE
      ? line
      : null;
  }
  return messageOf(json);
}

/** The body as JSON; undefined when it is not (or was cut short). */
function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function messageOf(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  for (const field of MESSAGE_FIELDS) {
    const value = (parsed as Record<string, unknown>)[field];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}
