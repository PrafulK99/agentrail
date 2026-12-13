import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { slugKey } from '../../../src/modules/brand-vaults/research/candidate.js';

// Buildrunner's own llms.txt (docs.buildrunner.test, the repo's capture) names
// its agent product "[code]forge" and files it under /codeforge/. The two
// spellings were split into two products. Fails if someone lets brackets
// split a word in a key again.
describe('slugKey', () => {
  it("keys Buildrunner's [code]forge and its /codeforge/ path as one product", () => {
    const llms = readFileSync(
      new URL(
        '../../fixtures/brand-vaults/buildrunner-llms.txt',
        import.meta.url,
      ),
      'utf8',
    );
    const line = llms
      .split('\n')
      .find((text) => text.startsWith('- [Why [code]forge]'));
    const name = /Why (\[code\]forge)/u.exec(line ?? '')?.[1];
    const path = /docs\.buildrunner\.test\/([^/]+)\//u.exec(line ?? '')?.[1];

    expect([name, path]).toEqual(['[code]forge', 'codeforge']);
    expect(slugKey(name ?? '')).toBe(slugKey('Codeforge'));
    expect(slugKey(name ?? '')).toBe(path);
  });
});
