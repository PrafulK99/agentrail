import { normaliseQuote } from '../../../domain/quote.js';

/**
 * The code rule for a documented step's check (decision F, 2026-11-08: "Code
 * must refuse a check the docs don't state as a check"). A check is kept
 * only when its expected output sits inside code formatting on the page it
 * was read from (a `code span` or a fenced block, which the captured page's
 * markdown keeps) and its sentence is on that page too. A feature blurb, a
 * marketing sentence or a promise names no output in code formatting, so it
 * is refused: on Buildrunner's quickstart all eight checks the test's GPT-6
 * Luna wrote were of that kind (decision F test, section 6).
 */
export function keptCheck(
  pageText: string,
  check: { readonly text: string; readonly expected: string } | null,
): { readonly text: string; readonly expected: string } | undefined {
  if (check === null) return undefined;
  const expected = normaliseQuote(check.expected);
  const sentence = normaliseQuote(check.text);
  if (expected === '' || sentence === '') return undefined;
  if (!normaliseQuote(pageText).includes(sentence)) return undefined;
  const inCode = codeFormatted(pageText).some((code) =>
    normaliseQuote(code).includes(expected),
  );
  return inCode
    ? { text: check.text.trim(), expected: check.expected.trim() }
    : undefined;
}

/** The page's code spans and fenced blocks, as markdown writes them. */
export function codeFormatted(pageText: string): string[] {
  const fenced = [...pageText.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(
    ([, body]) => body ?? '',
  );
  const outside = pageText.replace(/```[^\n]*\n[\s\S]*?```/g, '\n');
  const spans = [...outside.matchAll(/`([^`\n]+)`/g)].map(
    ([, body]) => body ?? '',
  );
  return [...fenced, ...spans];
}
