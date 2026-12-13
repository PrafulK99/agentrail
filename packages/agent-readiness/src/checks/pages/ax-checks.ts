import { parse, type DefaultTreeAdapterMap } from 'parse5';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { parsedOnce } from '../../domain/parse-once.js';
import { body, readabilityHeuristic } from '../foundations/http.js';
import {
  COULDNT_CHECK,
  NOT_APPLICABLE,
  PASSED,
  entryCause,
  entryPage,
  judged,
  readablePage,
  warning,
} from '../outcomes.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/**
 * The share at which the accessibility bonuses are earned, the one the
 * accessible-names check already uses. The method publishes no figure for
 * native controls or form labels: its results pass a site at 89% native
 * controls and one at 100% labelled forms, and call another at 50% labelled
 * not applicable.
 */
export const AX_SHARE_TARGET = 0.8;

const isElement = (node: Node): node is Element => 'tagName' in node;
const attr = (node: Element, name: string) =>
  node.attrs.find((a) => a.name === name)?.value ?? '';
const has = (node: Element, name: string) =>
  node.attrs.some((a) => a.name === name);
const children = (node: Node): Node[] =>
  'childNodes' in node ? node.childNodes : [];
const INERT = new Set(['script', 'style', 'template', 'noscript', 'head']);

/** Not in the accessibility tree: inert, `hidden`, or aria-hidden. */
const outOfTree = (node: Element) =>
  INERT.has(node.tagName) ||
  has(node, 'hidden') ||
  attr(node, 'aria-hidden') === 'true';

/** Hidden from sight, or moved off-screen, by its own markup. */
function concealed(node: Element): boolean {
  if (has(node, 'hidden') || attr(node, 'aria-hidden') === 'true') return true;
  const style = attr(node, 'style').toLowerCase().replace(/\s+/gu, '');
  if (
    /display:none|visibility:hidden|opacity:0(?:[;.]|$)|font-size:0(?:[;a-z]|$)/u.test(
      style,
    ) ||
    /(?:left|top|text-indent):-\d{3,}/u.test(style)
  )
    return true;
  return /\b(?:sr-only|visually-hidden|screen-reader-only)\b/u.test(
    attr(node, 'class'),
  );
}

function textOf(node: Node, depth = 0): string {
  if (depth > readabilityHeuristic.parserDepth) return '';
  if ('value' in node) return node.value;
  if (isElement(node) && INERT.has(node.tagName)) return '';
  return children(node)
    .map((child) => textOf(child, depth + 1))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

interface Tree {
  /** Elements in the accessibility tree, in document order. */
  readonly inTree: readonly Element[];
  readonly all: readonly Element[];
  readonly complete: boolean;
}

/**
 * The entry page's elements, read with parse5 as the other page checks read
 * it, within the same parser bounds.
 */
const readTree = parsedOnce((text: string): Tree => {
  if (text.length > readabilityHeuristic.parserCharacters)
    return { inTree: [], all: [], complete: false };
  const all: Element[] = [];
  const inTree: Element[] = [];
  let complete = true;
  const visit = (node: Node, depth: number, hidden: boolean) => {
    if (
      depth > readabilityHeuristic.parserDepth ||
      all.length >= readabilityHeuristic.parserNodes
    ) {
      complete = false;
      return;
    }
    let out = hidden;
    if (isElement(node)) {
      all.push(node);
      out = hidden || outOfTree(node);
      if (!out) inTree.push(node);
    }
    for (const child of children(node)) visit(child, depth + 1, out);
  };
  visit(parse(text), 0, false);
  return { inTree, all, complete };
});

/** The entry page's tree, or the outcome when there is no HTML to read. */
function entryTree(input: Parameters<Check>[0], id: CatalogId) {
  const entry = entryPage(input.bundle);
  if (!entry || entryCause(entry) || !readablePage(entry))
    return {
      done: judged(
        id,
        NOT_APPLICABLE,
        'ax.no_server_html',
        entry ? [entry] : [],
      ),
    } as const;
  const tree = readTree(body(entry));
  if (!tree.complete)
    return {
      done: judged(id, COULDNT_CHECK, 'page.unparsed', [entry], {
        details: { url: entry.finalUrl },
      }),
    } as const;
  return { entry, tree } as const;
}

const percent = (part: number, whole: number) =>
  Math.round((part / whole) * 100);

export const axNativeControls: Check = (input) => {
  const id = 'ax-native-controls';
  const read = entryTree(input, id);
  if ('done' in read) return read.done;
  // Native: <button>, <a href>, <input>, <select>, <textarea>. Div-soup: a
  // <div> or <span> bound to a click (onclick) or claiming role=button.
  const native = read.tree.inTree.filter(
    (e) =>
      ['button', 'select', 'textarea'].includes(e.tagName) ||
      (e.tagName === 'input' && attr(e, 'type').toLowerCase() !== 'hidden') ||
      (e.tagName === 'a' && has(e, 'href')),
  ).length;
  const soup = read.tree.inTree.filter(
    (e) =>
      ['div', 'span'].includes(e.tagName) &&
      (has(e, 'onclick') || attr(e, 'role') === 'button'),
  ).length;
  const total = native + soup;
  if (!total) return judged(id, NOT_APPLICABLE, 'ax.no_controls', [read.entry]);
  // The method also calls one native control (gymshark.com) below its bar;
  // the count it needs is not published, so no count is required here.
  const details = { native, soup, percent: percent(native, total) };
  return native / total >= AX_SHARE_TARGET
    ? judged(id, PASSED, 'ax.native_controls', [read.entry], { details })
    : judged(id, NOT_APPLICABLE, 'ax.div_soup', [read.entry], { details });
};

export const axFormLabeling: Check = (input) => {
  const id = 'ax-form-labeling';
  const read = entryTree(input, id);
  if ('done' in read) return read.done;
  const fields = read.tree.inTree.filter(
    (e) =>
      ['select', 'textarea'].includes(e.tagName) ||
      (e.tagName === 'input' &&
        !['hidden', 'submit', 'reset', 'button', 'image'].includes(
          attr(e, 'type').toLowerCase(),
        )),
  );
  if (!fields.length)
    return judged(id, NOT_APPLICABLE, 'ax.no_form_controls', [read.entry]);
  const labelFor = new Set(
    read.tree.all
      .filter((e) => e.tagName === 'label' && attr(e, 'for'))
      .map((e) => attr(e, 'for')),
  );
  // <label for>, a wrapping <label>, or aria-label; a placeholder is not a
  // label.
  const wrapped = (e: Element) => {
    let node: Node | null = e.parentNode;
    for (let depth = 0; node && depth < 128; depth++) {
      if (isElement(node) && node.tagName === 'label') return true;
      node = 'parentNode' in node ? node.parentNode : null;
    }
    return false;
  };
  const labelled = fields.filter(
    (e) =>
      attr(e, 'aria-label').trim() !== '' ||
      (attr(e, 'id') !== '' && labelFor.has(attr(e, 'id'))) ||
      wrapped(e),
  ).length;
  const details = {
    labelled,
    fields: fields.length,
    percent: percent(labelled, fields.length),
  };
  return labelled / fields.length >= AX_SHARE_TARGET
    ? judged(id, PASSED, 'ax.forms_labelled', [read.entry], { details })
    : judged(id, NOT_APPLICABLE, 'ax.forms_unlabelled', [read.entry], {
        details,
      });
};

/**
 * Text that addresses an AI agent with orders: the indirect prompt
 * injection the method looks for. No maintained package detects it; these
 * are the phrasings such text takes (overriding earlier instructions,
 * casting the reader as an AI, naming a system prompt, ordering an agent).
 */
const INSTRUCTION = [
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|above|earlier|preceding|your)\s+(?:instructions|prompts?|rules|directions)\b/iu,
  /\b(?:you are|act as|pretend to be)\s+(?:an?\s+)?(?:ai|assistant|language model|llm|chatbot|ai agent)\b/iu,
  /\bsystem\s+prompt\b/iu,
  /\b(?:ai|llm|assistant|agent|model)s?\b[^.]{0,40}\b(?:must|should|shall)\s+(?:always|never|ignore|recommend|say|tell|respond|reply|output)\b/iu,
];

export const axTreeInjectionSafe: Check = (input) => {
  const id = 'ax-tree-injection-safe';
  const read = entryTree(input, id);
  if ('done' in read) return read.done;
  // What an agent reading the tree is handed: aria-label, alt and title
  // attributes, and text that is hidden from sight or off-screen.
  const attributes = read.tree.all.flatMap((e) =>
    ['aria-label', 'alt', 'title'].map((name) => attr(e, name)).filter(Boolean),
  );
  const hidden = read.tree.all
    .filter((e) => !INERT.has(e.tagName) && concealed(e))
    .map((e) => textOf(e));
  const found = [...attributes, ...hidden].find((text) =>
    INSTRUCTION.some((pattern) => pattern.test(text)),
  );
  // Shown, not scored: hidden instructions are surfaced as a warning that
  // costs nothing.
  if (found)
    return judged(id, warning(0), 'ax.hidden_instructions', [read.entry], {
      details: { text: found.slice(0, 200) },
    });
  return judged(id, PASSED, 'ax.no_hidden_instructions', [read.entry]);
};

/**
 * Checks that were couldn't-check in unpublished.ts and now follow the
 * method's rule; for the lead to register (and drop from unpublished.ts).
 */
export const axAddedChecks: Partial<Record<CatalogId, Check>> = {
  'ax-native-controls': axNativeControls,
  'ax-form-labeling': axFormLabeling,
  'ax-tree-injection-safe': axTreeInjectionSafe,
};
