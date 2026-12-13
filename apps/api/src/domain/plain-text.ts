import { convert as htmlToText } from 'html-to-text';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toString } from 'mdast-util-to-string';
import { gfm } from 'micromark-extension-gfm';

import { normalizeWhitespace } from './text-normalize.js';

/**
 * A page as the text a person reads. The Brand Vault's questions read a page
 * as Markdown (an HTML page is turned into it), and a model quoting a
 * sentence copies what it reads there: the words, without a link's address,
 * a table's bars or the backslash before an underscore. So a quote is looked
 * for in the page's text, never in its Markdown.
 *
 * One line per block of the page (a heading, a paragraph, a table cell, a
 * code block), in the page's order. HTML blocks are read as visible text,
 * and inline tags stay within their paragraph. Parsed by `mdast-util-from-markdown`
 * with the GFM extension, which is what reads a table as a table.
 */
export function plainTextLines(markdown: string): string[] {
  const lines: string[] = [];
  const visit = (node: Node): void => {
    // A block that holds other blocks (a list, a quote, a table row) is read
    // through them; any other block is one line of text.
    if (
      node.type !== 'paragraph' &&
      node.type !== 'heading' &&
      node.children?.some((child) => BLOCKS.has(child.type))
    ) {
      node.children.forEach(visit);
      return;
    }
    const text = visibleNodeText(node);
    if (text.trim() !== '') lines.push(text);
  };
  visit(
    fromMarkdown(markdown, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    }),
  );
  return lines;
}

interface Node {
  readonly type: string;
  readonly children?: readonly Node[];
}

function visibleNodeText(node: Node): string {
  if (node.type === 'html') return htmlText(toString(node));
  return node.children?.map(visibleNodeText).join('') ?? toString(node);
}

const BLOCKS: ReadonlySet<string> = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'list',
  'listItem',
  'table',
  'tableRow',
  'tableCell',
  'code',
  'html',
  'thematicBreak',
  'definition',
  'footnoteDefinition',
]);

/**
 * Every link address a Markdown page holds, as written (`/docs/auth`,
 * `https://mailer.example.com/setup.md`): inline links, reference links' definitions
 * and GFM's bare URLs, in the page's order. Read by the same parser as
 * `plainTextLines`.
 */
export function markdownLinks(markdown: string): string[] {
  const links: string[] = [];
  const visit = (node: LinkNode): void => {
    if (
      (node.type === 'link' || node.type === 'definition') &&
      typeof node.url === 'string'
    )
      links.push(node.url);
    node.children?.forEach(visit);
  };
  visit(
    fromMarkdown(markdown, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    }),
  );
  return links;
}

interface LinkNode {
  readonly type: string;
  readonly url?: string;
  readonly children?: readonly LinkNode[];
}

const HTML_DOCUMENT_START = /^\s*(?:<!doctype\s+html|<html\b)/i;

/**
 * Single-line visible text preview of a response body. HTML documents are
 * converted via `html-to-text` so `<head>` markup does not crowd out content.
 */
export function htmlVisiblePreview(output: string, maxChars: number): string {
  if (HTML_DOCUMENT_START.test(output)) {
    const visible = normalizeWhitespace(htmlText(output));
    if (visible !== '') return visible.slice(0, maxChars);
  }
  return normalizeWhitespace(output).slice(0, maxChars);
}

function htmlText(html: string): string {
  return htmlToText(html, {
    wordwrap: false,
    selectors: [
      { selector: 'script', format: 'skip' },
      { selector: 'style', format: 'skip' },
      { selector: 'noscript', format: 'skip' },
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
    ],
  });
}
