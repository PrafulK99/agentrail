import { expect, it } from 'vitest';
import { parseDocument } from '../../src/index.js';
import { duringEvaluation } from '../../src/domain/parse-once.js';

it('reads the same page text at two addresses as two pages', () => {
  // A single-page app serves one HTML file at every address, and a relative
  // link in it points somewhere different from each page. No captured site
  // shows this yet, so the text is written here.
  const html = '<a href="next">Next</a>';
  const links = duringEvaluation(() =>
    ['https://example.com/docs/', 'https://example.com/blog/'].map((url) =>
      parseDocument(html, url).links.map((link) => link.url),
    ),
  );
  expect(links).toEqual([
    ['https://example.com/docs/next'],
    ['https://example.com/blog/next'],
  ]);
});
