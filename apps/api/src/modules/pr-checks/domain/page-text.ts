import { NodeHtmlMarkdown } from 'node-html-markdown';

/** A body that is an HTML document, as research-service.ts tells them apart. */
const HTML_DOCUMENT = /^\s*(?:<!doctype html|<html[\s>])/iu;

/**
 * HTML as the words a reader sees: node-html-markdown, which the Brand Vault
 * research reads pages with, drops scripts, styles and framework payloads;
 * links keep their text without their address and images are left out, so
 * a build's hashed asset names and its own host in absolute links do not
 * count as a change.
 */
const visibleHtml = new NodeHtmlMarkdown({}, { a: {}, img: { ignore: true } });

/**
 * What a docs page's change is read from: its visible text, with
 * whitespace runs made one space. Two builds of the same docs differ in
 * build ids and hashed assets even when no word changed; only the words are
 * compared. A Markdown or plain body is its own text.
 */
export function visibleTextOf(body: string): string {
  const text = HTML_DOCUMENT.test(body) ? visibleHtml.translate(body) : body;
  return text.replace(/\s+/gu, ' ').trim();
}
