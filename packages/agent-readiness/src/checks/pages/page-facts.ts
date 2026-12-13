import { parse, type DefaultTreeAdapterMap } from 'parse5';

import { parsedOnce } from '../../domain/parse-once.js';
import { readJson, readabilityHeuristic } from '../foundations/http.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** A JSON-LD node with a type: a block, or an item of a block's `@graph`. */
export type JsonLdNode = Readonly<Record<string, unknown>> & {
  readonly types: readonly string[];
};

export interface PageFacts {
  /** The text an agent reads: everything outside scripts, styles and templates, hidden text included. */
  readonly text: string;
  /**
   * The method's "extracted text": `text` without the page chrome, the
   * header, navigation and footer (by element or by ARIA role). Measured on
   * the 2026-11-19 scans against reference homepage counts:
   * allbirds.com 1,755 characters to its 1,803 (89,000 more sit in the
   * footer), stripe.com 11,032 to 11,098, mailer.example 13,974 to 13,299.
   */
  readonly contentText: string;
  readonly links: readonly { readonly href: string; readonly text: string }[];
  readonly lang: string;
  readonly canonical: string;
  readonly ogImage: string;
  readonly ogType: string;
  /** The address a `<meta http-equiv="refresh">` sends to; null without one. */
  readonly refreshTo: string | null;
  /** A script that sends the page elsewhere (`location.href = …`). */
  readonly scriptRedirect: boolean;
  /** The `<title>`'s text; empty without one. */
  readonly title: string;
  /** Visible headings' levels, in document order. */
  readonly headings: readonly number[];
  /**
   * The visible headings inside the main region, the order a reader of the
   * page's content follows; the whole page's when it has no main region.
   */
  readonly contentHeadings: readonly number[];
  readonly hasMain: boolean;
  /** Which of the four landmarks the page has: banner, navigation, main, contentinfo. */
  readonly landmarks: number;
  /** Every JSON-LD block, parsed; null for a block that is not JSON. */
  readonly jsonLd: readonly (JsonLdNode[] | null)[];
  /** Characters of inline script source (JSON-LD aside). */
  readonly scriptCharacters: number;
  /** The text of the page's `<noscript>` elements. */
  readonly noscriptText: string;
  /** An empty element with an id beside a script: an app's mount point. */
  readonly emptyMountNode: boolean;
  /** Whether the page has a form, and a password field. */
  readonly hasForm: boolean;
  readonly hasPassword: boolean;
  readonly complete: boolean;
}

/** Elements whose text an agent does not read; `head` is still walked for its tags. */
const SKIP = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'head',
]);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'nav',
  'li',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'br',
  'tr',
  'td',
  'th',
  'table',
  'main',
  'aside',
  'form',
  'button',
  'a',
  'span',
  'label',
  'option',
  'dt',
  'dd',
  'figcaption',
  'blockquote',
  'pre',
]);
const LANDMARK_ROLES: Readonly<Record<string, string>> = {
  header: 'banner',
  nav: 'navigation',
  main: 'main',
  footer: 'contentinfo',
};

/** The landmarks that are page chrome rather than the page's content. */
const CHROME_ROLES: ReadonlySet<string | undefined> = new Set([
  'banner',
  'navigation',
  'contentinfo',
]);

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}
function attr(node: Element, name: string): string {
  return node.attrs.find((a) => a.name === name)?.value ?? '';
}
function childrenOf(node: Node): readonly Node[] {
  const own = 'childNodes' in node ? node.childNodes : [];
  const content = 'content' in node ? node.content.childNodes : [];
  return [...own, ...content];
}
/** A node's text, read no deeper than the page walk reads. */
function textOf(node: Node, depth = 0): string {
  if (depth > readabilityHeuristic.parserDepth) return '';
  if (node.nodeName === '#text' && 'value' in node) return node.value;
  if (SKIP.has(node.nodeName)) return '';
  return childrenOf(node)
    .map((child) => textOf(child, depth + 1))
    .join(' ');
}
function hidden(node: Element): boolean {
  return (
    node.attrs.some((a) => a.name === 'hidden') ||
    attr(node, 'aria-hidden') === 'true'
  );
}

function jsonLdNodes(value: unknown): JsonLdNode[] {
  const nodes: JsonLdNode[] = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) {
      for (const each of item) visit(each);
      return;
    }
    if (!item || typeof item !== 'object') return;
    const node = item as Record<string, unknown>;
    const type = node['@type'];
    const types = (Array.isArray(type) ? type : [type]).filter(
      (t): t is string => typeof t === 'string',
    );
    if (types.length) nodes.push({ ...node, types });
    if ('@graph' in node) visit(node['@graph']);
  };
  visit(value);
  return nodes;
}

/**
 * What a page says about itself, read the way the site-facts lab read
 * homepages (2026-10-11): text outside scripts, styles and templates with a
 * line break around each block, and every link with its text.
 */
function readPage(html: string, base: string): PageFacts {
  if (html.length > readabilityHeuristic.parserCharacters)
    return {
      text: '',
      contentText: '',
      links: [],
      lang: '',
      canonical: '',
      ogImage: '',
      ogType: '',
      refreshTo: null,
      scriptRedirect: false,
      title: '',
      headings: [],
      contentHeadings: [],
      hasMain: false,
      landmarks: 0,
      jsonLd: [],
      scriptCharacters: 0,
      noscriptText: '',
      emptyMountNode: false,
      hasForm: false,
      hasPassword: false,
      complete: false,
    };
  const texts: string[] = [];
  const contentTexts: string[] = [];
  let scriptCharacters = 0;
  const noscript: string[] = [];
  let emptyMountNode = false;
  let hasForm = false;
  let hasPassword = false;
  const links: { href: string; text: string }[] = [];
  const headings: number[] = [];
  const mainHeadings: number[] = [];
  let insideMain = 0;
  let insideChrome = 0;
  const landmarks = new Set<string>();
  const jsonLd: (JsonLdNode[] | null)[] = [];
  let lang = '';
  let canonical = '';
  let ogImage = '';
  let ogType = '';
  let refreshTo: string | null = null;
  let scriptRedirect = false;
  let title = '';
  // Set inside the walk; an object so the type checker sees it change.
  const found = { main: false };
  let elements = 0;
  let complete = true;

  // `inBody` is false inside <head>: its tags count, its text does not.
  const walk = (
    node: Node,
    depth: number,
    visible: boolean,
    inBody: boolean,
  ) => {
    if (
      depth > readabilityHeuristic.parserDepth ||
      ++elements > readabilityHeuristic.parserNodes
    ) {
      complete = false;
      return;
    }
    if (node.nodeName === '#text' && 'value' in node) {
      const t = node.value.replace(/\s+/g, ' ').trim();
      if (t && inBody) texts.push(t);
      if (t && inBody && !insideChrome) contentTexts.push(t);
      return;
    }
    if (!isElement(node)) {
      for (const child of childrenOf(node))
        walk(child, depth + 1, visible, inBody);
      return;
    }
    const tag = node.tagName;
    if (tag === 'html') lang = attr(node, 'lang').trim();
    if (
      tag === 'link' &&
      attr(node, 'rel').toLowerCase().split(/\s+/).includes('canonical')
    )
      canonical = attr(node, 'href').trim();
    if (tag === 'meta') {
      const property = (
        attr(node, 'property') || attr(node, 'name')
      ).toLowerCase();
      if (property === 'og:image') ogImage = attr(node, 'content').trim();
      if (property === 'og:type') ogType = attr(node, 'content').trim();
      if (attr(node, 'http-equiv').toLowerCase() === 'refresh') {
        const target = /url\s*=\s*['"]?([^'";]+)/i.exec(attr(node, 'content'));
        refreshTo =
          target?.[1] && URL.canParse(target[1].trim(), base)
            ? new URL(target[1].trim(), base).href
            : base;
      }
    }
    if (tag === 'script') {
      const source = childrenOf(node)
        .map((n) => ('value' in n ? n.value : ''))
        .join('');
      if (attr(node, 'type').toLowerCase() === 'application/ld+json') {
        const parsed = readJson(source);
        jsonLd.push(parsed ? jsonLdNodes(parsed.value) : null);
        return;
      }
      scriptCharacters += source.length;
      if (
        /\b(?:window\.|document\.)?location(?:\.href)?\s*=(?!=)|\blocation\.(?:replace|assign)\s*\(/.test(
          source,
        )
      )
        scriptRedirect = true;
      return;
    }
    if (tag === 'title' && !title)
      title = textOf(node).replace(/\s+/g, ' ').trim();
    if (tag === 'noscript')
      noscript.push(
        childrenOf(node)
          .map((n) => ('value' in n ? n.value : textOf(n)))
          .join(' '),
      );
    if (tag === 'form') hasForm = true;
    if (tag === 'input' && attr(node, 'type').toLowerCase() === 'password')
      hasPassword = true;
    if (
      inBody &&
      attr(node, 'id') &&
      !childrenOf(node).some(
        (n) => isElement(n) || ('value' in n && n.value.trim() !== ''),
      ) &&
      node.parentNode &&
      childrenOf(node.parentNode).some(
        (n) => isElement(n) && n.tagName === 'script',
      )
    )
      emptyMountNode = true;
    if (tag === 'head') {
      for (const child of childrenOf(node))
        walk(child, depth + 1, false, false);
      return;
    }
    if (SKIP.has(tag)) return;
    const shown = visible && !hidden(node);
    if (shown) {
      const level = /^h([1-6])$/.exec(tag)?.[1];
      if (level) {
        headings.push(Number(level));
        if (insideMain) mainHeadings.push(Number(level));
      }
      const role = attr(node, 'role') || LANDMARK_ROLES[tag];
      if (role === 'main') found.main = true;
      if (role && Object.values(LANDMARK_ROLES).includes(role))
        landmarks.add(role);
    }
    if (tag === 'a') {
      const href = attr(node, 'href');
      if (href && !href.startsWith('javascript:') && URL.canParse(href, base))
        links.push({
          href: new URL(href, base).href,
          text:
            textOf(node).replace(/\s+/g, ' ').trim() ||
            attr(node, 'aria-label') ||
            attr(node, 'title'),
        });
    }
    const main =
      shown && (attr(node, 'role') || LANDMARK_ROLES[tag]) === 'main';
    const chrome = CHROME_ROLES.has(attr(node, 'role') || LANDMARK_ROLES[tag]);
    if (main) insideMain++;
    if (chrome) insideChrome++;
    if (BLOCK.has(tag)) texts.push('\n');
    if (BLOCK.has(tag) && !insideChrome) contentTexts.push('\n');
    for (const child of childrenOf(node)) walk(child, depth + 1, shown, inBody);
    if (BLOCK.has(tag)) texts.push('\n');
    if (BLOCK.has(tag) && !insideChrome) contentTexts.push('\n');
    if (main) insideMain--;
    if (chrome) insideChrome--;
  };
  walk(parse(html), 0, true, true);

  const seen = new Set<string>();
  const joined = (parts: readonly string[]) =>
    parts
      .join(' ')
      .replace(/[ \t]*\n[ \t\n]*/g, '\n')
      .replace(/ +/g, ' ')
      .trim();
  return {
    text: joined(texts),
    contentText: joined(contentTexts),
    links: links.filter((link) => {
      const key = link.href + '|' + link.text;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    lang,
    canonical,
    ogImage,
    ogType,
    refreshTo,
    scriptRedirect,
    title,
    headings,
    contentHeadings: found.main ? mainHeadings : headings,
    hasMain: found.main,
    landmarks: landmarks.size,
    jsonLd,
    scriptCharacters,
    noscriptText: noscript.join(' ').replace(/\s+/g, ' ').trim(),
    emptyMountNode,
    hasForm,
    hasPassword,
    complete,
  };
}

export const pageFacts = parsedOnce(readPage);
