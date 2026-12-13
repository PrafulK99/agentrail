import { parsedOnce } from '../../domain/parse-once.js';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { Observation, Assertion } from '@agentrail/readiness-contracts';
import { readabilityHeuristic, assertion, body } from './http.js';
type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
export interface DocumentLink {
  readonly url: string;
  readonly label: string;
  readonly relations: readonly string[];
  readonly type: string;
  readonly navigation: boolean;
  /** Inside the page's navigation or header (`nav`, `header`, or their roles). */
  readonly header: boolean;
}
export interface DocumentStructure {
  readonly text: string;
  readonly headings: readonly string[];
  readonly landmarks: number;
  readonly controls: readonly string[];
  readonly links: readonly DocumentLink[];
  readonly jsonLd: readonly string[];
  readonly complete: boolean;
  readonly html: boolean;
  readonly htmlDocument: boolean;
}
function isElement(node: Node): node is Element {
  return 'tagName' in node;
}
function attr(node: Element, name: string): string {
  return node.attrs.find((a) => a.name === name)?.value ?? '';
}
/** Whether an element sits inside a `nav` or `header` (or their ARIA roles). */
function insideHeader(element: Element): boolean {
  let node: Node | null = element.parentNode;
  for (let depth = 0; node && depth < 128; depth++) {
    if (
      isElement(node) &&
      (['nav', 'header'].includes(node.tagName) ||
        ['navigation', 'banner'].includes(attr(node, 'role')))
    )
      return true;
    node = 'parentNode' in node ? node.parentNode : null;
  }
  return false;
}
function children(node: Node): Node[] {
  return 'childNodes' in node ? node.childNodes : [];
}
const inert = new Set(['script', 'style', 'template', 'noscript', 'head']);
function textOf(node: Node, depth = 0): string {
  if (depth > readabilityHeuristic.parserDepth) return '';
  if ('value' in node) return node.value;
  if (isElement(node) && node.tagName === 'img') return attr(node, 'alt');
  if (
    isElement(node) &&
    (inert.has(node.tagName) ||
      node.attrs.some((a) => a.name === 'hidden') ||
      attr(node, 'aria-hidden') === 'true')
  )
    return '';
  return children(node)
    .map((child) => textOf(child, depth + 1))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
// A control's name from its content: a descendant that labels itself (an
// aria-label such as an SVG logo's, an SVG <title>, an img alt) stands for its
// own content, as browsers and assistive technology name it.
function nameFromContent(node: Node, depth = 0): string {
  if (depth > readabilityHeuristic.parserDepth) return '';
  if ('value' in node) return node.value;
  if (isElement(node)) {
    if (
      inert.has(node.tagName) ||
      node.attrs.some((a) => a.name === 'hidden') ||
      attr(node, 'aria-hidden') === 'true'
    )
      return '';
    const label = attr(node, 'aria-label').trim();
    if (depth > 0 && label) return label;
    if (node.tagName === 'img') return attr(node, 'alt');
    const title =
      node.tagName === 'svg'
        ? children(node).find((c) => isElement(c) && c.tagName === 'title')
        : undefined;
    // An empty <title> names nothing: read on into the SVG's own content.
    if (title && textOf(title)) return textOf(title);
  }
  return children(node)
    .map((child) => nameFromContent(child, depth + 1))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
function nativeInputName(element: Element): string {
  if (element.tagName !== 'input') return '';
  const type = attr(element, 'type');
  if (type === 'image') return attr(element, 'alt');
  if (!['submit', 'reset', 'button'].includes(type)) return '';
  return (
    attr(element, 'value') ||
    (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '')
  );
}
export const parseDocument = parsedOnce(readDocument);
function readDocument(text: string, responseUrl: string): DocumentStructure {
  if (text.length > readabilityHeuristic.parserCharacters)
    return {
      text: '',
      headings: [],
      landmarks: 0,
      controls: [],
      links: [],
      jsonLd: [],
      complete: false,
      html: false,
      htmlDocument: false,
    };
  const tree = parse(text, { sourceCodeLocationInfo: true });
  const elements: Element[] = [];
  let complete = true;
  const visit = (node: Node, depth: number) => {
    if (
      depth > readabilityHeuristic.parserDepth ||
      elements.length >= readabilityHeuristic.parserNodes
    ) {
      complete = false;
      return;
    }
    if (isElement(node)) elements.push(node);
    for (const child of children(node)) visit(child, depth + 1);
  };
  visit(tree, 0);
  const ids = new Map(
    elements.filter((e) => attr(e, 'id')).map((e) => [attr(e, 'id'), e]),
  );
  const visible = elements.filter((e) => {
    let node: Node | null = e;
    for (let depth = 0; node && depth < 128; depth++) {
      if (
        isElement(node) &&
        (inert.has(node.tagName) ||
          node.attrs.some((a) => a.name === 'hidden') ||
          attr(node, 'aria-hidden') === 'true')
      )
        return false;
      node = 'parentNode' in node ? node.parentNode : null;
    }
    return true;
  });
  const mains = visible.filter(
    (e) => e.tagName === 'main' || attr(e, 'role') === 'main',
  );
  const body = visible.find((e) => e.tagName === 'body');
  let base = responseUrl;
  const baseElement = elements.find(
    (e) => e.tagName === 'base' && attr(e, 'href'),
  );
  if (baseElement && URL.canParse(attr(baseElement, 'href'), responseUrl))
    base = new URL(attr(baseElement, 'href'), responseUrl).href;
  const links: DocumentLink[] = [];
  for (const node of elements) {
    if (
      !['a', 'link', 'area'].includes(node.tagName) ||
      !attr(node, 'href') ||
      !URL.canParse(attr(node, 'href'), base)
    )
      continue;
    const url = new URL(attr(node, 'href'), base);
    url.hash = '';
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    links.push({
      url: url.href,
      label:
        nameFromContent(node) ||
        attr(node, 'aria-label') ||
        attr(node, 'title'),
      relations: attr(node, 'rel').toLowerCase().split(/\s+/u).filter(Boolean),
      type: attr(node, 'type').toLowerCase(),
      navigation: node.tagName === 'a' || node.tagName === 'area',
      header: insideHeader(node),
    });
  }
  const controls = visible
    .filter(
      (e) =>
        ['button', 'select', 'textarea', 'summary'].includes(e.tagName) ||
        (e.tagName === 'input' && attr(e, 'type') !== 'hidden') ||
        (e.tagName === 'a' && !!attr(e, 'href')) ||
        [
          'button',
          'link',
          'textbox',
          'checkbox',
          'radio',
          'combobox',
          'switch',
          'slider',
        ].includes(attr(e, 'role')),
    )
    .map((e) => {
      const references = attr(e, 'aria-labelledby')
        .split(/\s+/u)
        .map((id) => ids.get(id))
        .filter((n): n is Element => !!n);
      const explicit =
        references
          .map((n) => textOf(n))
          .join(' ')
          .trim() || attr(e, 'aria-label').trim();
      const label = elements
        .filter(
          (n) =>
            n.tagName === 'label' &&
            !!attr(e, 'id') &&
            attr(n, 'for') === attr(e, 'id'),
        )
        .map((n) => textOf(n))
        .join(' ');
      let parent: Node | null = e.parentNode;
      let enclosing = '';
      for (let depth = 0; parent && depth < 128; depth++) {
        if (isElement(parent) && parent.tagName === 'label') {
          enclosing = textOf(parent);
          break;
        }
        parent = 'parentNode' in parent ? parent.parentNode : null;
      }
      const inputName = nativeInputName(e);
      return (
        explicit ||
        label ||
        enclosing ||
        inputName ||
        (['button', 'a', 'summary'].includes(e.tagName) ||
        ['button', 'link'].includes(attr(e, 'role'))
          ? nameFromContent(e)
          : '') ||
        attr(e, 'title')
      );
    });
  return {
    text: (mains.length
      ? mains.map((e) => textOf(e)).join(' ')
      : body
        ? textOf(body)
        : ''
    ).trim(),
    headings: visible
      .filter(
        (e) => /^h[1-6]$/u.test(e.tagName) || attr(e, 'role') === 'heading',
      )
      .map((e) => textOf(e)),
    landmarks: visible.filter(
      (e) =>
        ['main', 'nav', 'header', 'footer', 'aside'].includes(e.tagName) ||
        [
          'main',
          'navigation',
          'banner',
          'contentinfo',
          'complementary',
        ].includes(attr(e, 'role')),
    ).length,
    controls,
    links,
    jsonLd: elements
      .filter(
        (e) =>
          e.tagName === 'script' &&
          attr(e, 'type').toLowerCase() === 'application/ld+json',
      )
      .map((e) =>
        children(e)
          .map((n) => ('value' in n ? n.value : ''))
          .join(''),
      ),
    complete,
    html: elements.some((e) => !!e.sourceCodeLocation?.startTag),
    htmlDocument: elements.some(
      (e) =>
        ['html', 'head', 'body'].includes(e.tagName) &&
        !!e.sourceCodeLocation?.startTag,
    ),
  };
}

export function evaluateStructure(entry: Observation): Assertion[] {
  const a: Assertion[] = [];
  const doc = parseDocument(body(entry), entry.finalUrl);
  a.push(
    assertion(
      'headings',
      !doc.complete
        ? 'unverified'
        : doc.headings.some(Boolean)
          ? 'pass'
          : 'fail',
      'document.headings',
      [entry],
    ),
  );
  a.push(
    assertion(
      'landmarks',
      !doc.complete ? 'unverified' : doc.landmarks ? 'pass' : 'fail',
      'document.landmarks',
      [entry],
    ),
  );
  a.push(
    assertion(
      'control-names',
      !doc.complete
        ? 'unverified'
        : !doc.controls.length
          ? 'not_applicable'
          : doc.controls.every(Boolean)
            ? 'pass'
            : 'fail',
      'document.control_names',
      [entry],
    ),
  );
  return a;
}
