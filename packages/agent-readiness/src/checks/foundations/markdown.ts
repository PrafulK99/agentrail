import { parseDocument } from './document-structure.js';
import { parsedOnce } from '../../domain/parse-once.js';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type {
  CaptureBundle,
  Observation,
  Assertion,
} from '@agentrail/readiness-contracts';
import {
  readabilityHeuristic,
  observations,
  successful,
  mediaType,
  content,
  assertion,
} from './http.js';
type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  identifier?: string;
  depth?: number;
  children?: readonly MarkdownNode[];
};
function boundedMarkdownNodes(ast: MarkdownNode) {
  const nodes: MarkdownNode[] = [];
  const pending = [{ node: ast, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    if (!current) break;
    if (
      nodes.length >= readabilityHeuristic.parserNodes ||
      current.depth > readabilityHeuristic.parserDepth
    )
      return { nodes, complete: false };
    nodes.push(current.node);
    for (const node of [...(current.node.children ?? [])].reverse())
      pending.push({ node, depth: current.depth + 1 });
  }
  return { nodes, complete: true };
}
function headingText(node: MarkdownNode, depth = 0): string {
  if (depth > readabilityHeuristic.parserDepth) return '';
  return (
    node.value ??
    (node.children ?? []).map((child) => headingText(child, depth + 1)).join('')
  );
}
function markdownDefinitions(nodes: readonly MarkdownNode[]) {
  const definitions = new Map<string, string>();
  for (const node of nodes)
    if (
      node.type === 'definition' &&
      node.identifier &&
      node.url &&
      !definitions.has(node.identifier)
    )
      definitions.set(node.identifier, node.url);
  return definitions;
}
type MarkdownResult = {
  text: string;
  headings: string[];
  links: string[];
  complete: boolean;
  html: boolean;
};
function consumeMarkdownNode(
  node: MarkdownNode,
  definitions: ReadonlyMap<string, string>,
  result: MarkdownResult,
  words: string[],
): void {
  if (['text', 'inlineCode', 'code'].includes(node.type) && node.value)
    words.push(node.value);
  if (node.type === 'heading' && node.depth === 1)
    result.headings.push(headingText(node));
  if (node.type === 'link' && node.url) result.links.push(node.url);
  if (node.type === 'linkReference' && node.identifier) {
    const url = definitions.get(node.identifier);
    if (url) result.links.push(url);
    else result.complete = false;
  }
  if (node.type === 'html' && node.value) {
    const html = parseDocument(node.value, 'https://markdown.invalid/');
    result.html ||= html.htmlDocument;
    // Raw HTML hrefs require document context; omitted edges keep proof incomplete.
    result.complete &&= html.complete && !html.links.length;
    words.push(html.text);
  }
}
export interface ParsedMarkdown {
  readonly text: string;
  readonly headings: readonly string[];
  readonly links: readonly string[];
  readonly complete: boolean;
  readonly html: boolean;
}
export const parseMarkdown: (text: string) => ParsedMarkdown =
  parsedOnce(readMarkdown);
function readMarkdown(text: string): MarkdownResult {
  const result: MarkdownResult = {
    text: '',
    headings: [],
    links: [],
    complete: true,
    html: false,
  };
  if (text.length > readabilityHeuristic.parserCharacters)
    return { ...result, complete: false };
  const parsed = boundedMarkdownNodes(
    fromMarkdown(text.replace(/^\uFEFF/u, '')),
  );
  result.complete = parsed.complete;
  const definitions = markdownDefinitions(parsed.nodes);
  const words: string[] = [];
  for (const node of parsed.nodes)
    consumeMarkdownNode(node, definitions, result, words);
  result.text = words.join(' ').trim();
  return result;
}

export function evaluateReadability(
  bundle: CaptureBundle,
  entry: Observation,
): Assertion[] {
  const parsed = content(entry),
    a: Assertion[] = [];
  const variants = observations(bundle).filter(
    (o) =>
      o.requestedUrl === entry.requestedUrl &&
      successful(o) &&
      ['text/html', 'text/markdown', 'text/plain'].includes(mediaType(o)),
  );
  const readable = variants.find(
    (o) => content(o).complete && !!content(o).text,
  );
  a.push(
    assertion(
      'main-text',
      readable ? 'pass' : !parsed.complete ? 'unverified' : 'fail',
      'content.main_text',
      readable ? [readable] : [entry],
    ),
  );
  return a;
}
