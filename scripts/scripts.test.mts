import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { catalogBlock, withBlock } from './check-catalog-docs.mts';
import { camelCase, scaffold, testSource } from './scaffold-check.mts';
import { verifyNotice } from './verify-notice.mts';

const notice = readFileSync(new URL('../NOTICE', import.meta.url), 'utf8');

describe('verify:notice', () => {
  it('passes on the repository as committed', () => {
    expect(verifyNotice().problems).toEqual([]);
  });

  // Fails if someone weakens the check so a dropped attribution passes.
  it('fails when a family loses its NOTICE block', () => {
    const { problems } = verifyNotice(
      notice.replace('lock.json family: webmcp ', 'lock.json family: gone '),
    );
    expect(problems).toContainEqual(
      expect.stringMatching(/NOTICE has no block for family webmcp/u),
    );
  });
});

describe('check:catalog-docs', () => {
  it('finds README.md in step with the catalog', () => {
    const readme = readFileSync(
      new URL('../README.md', import.meta.url),
      'utf8',
    );
    expect(withBlock(readme, catalogBlock())).toBe(readme);
  });
});

describe('scaffold:check', () => {
  it('names the export after the id', () => {
    expect(camelCase('llms-txt-exists')).toBe('llmsTxtExists');
  });

  it('writes the five synthetic cases', () => {
    const source = testSource('foundations', 'example-check');
    for (const name of [
      'valid',
      'invalid',
      'missing',
      'blocked',
      'unsupported',
    ])
      expect(source).toContain(`'${name}:`);
  });

  // Fails if the scaffold could overwrite or shadow a catalog check.
  it('refuses an id the catalog has, and a family that does not exist', () => {
    expect(() => scaffold('foundations', 'sitemap', { dryRun: true })).toThrow(
      /already has a check named sitemap/u,
    );
    expect(() => scaffold('nope', 'new-check', { dryRun: true })).toThrow(
      /No check family "nope"/u,
    );
  });
});
