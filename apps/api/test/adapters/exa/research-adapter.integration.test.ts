import { describe, expect, it } from 'vitest';

import {
  createExaPageCopy,
  createExaWordingSearch,
} from '../../../src/adapters/exa/exa-adapter.js';
import { readCapture, replay } from '../research-replay.js';

/**
 * Exa's search and contents endpoints, replayed from the captures in
 * `fixtures/exa/` (the real check of 2026-11-20, trimmed; README there).
 */

describe('exa wording search', () => {
  // Fails if someone drops a result's title (the wording a person gave the
  // page), its highlights, or the cost Exa reports for the call.
  it('reads each result with its title and passages, and the cost', async () => {
    const search = readCapture('exa', 'search');
    const server = await replay({ 'POST /search': [search] });
    const found = await createExaWordingSearch({
      apiKey: 'fixture-key',
      baseUrl: server.baseUrl,
    }).search({
      query: 'Forum threads about CI jobs waiting for a runner.',
      situation: 'CI jobs sit in a queue waiting for a machine to pick them up',
      excludeDomain: 'buildrunner.test',
    });
    expect(found.results.map(({ url }) => url)).toEqual([
      'https://github.com/actions/actions-runner-controller/discussions/2651',
      'https://github.com/ubiq/ubiq/discussions/1218',
      'https://github.com/kunchenguid/runner-up',
    ]);
    expect(found.results[0]?.title).toContain(
      'Seeking advice for shortening job queue times',
    );
    expect(found.results.every(({ passages }) => passages.length > 0)).toBe(
      true,
    );
    expect(found.costDollars).toBe(0.007);
  });
});

describe('exa page copy', () => {
  // Fails if someone loses a page Exa read, or reads it under another
  // address than the one asked for.
  it('reads the copy of the page asked for', async () => {
    const contents = readCapture('exa', 'contents');
    const server = await replay({ 'POST /contents': [contents] });
    const url =
      'https://dockyard-dev.test/resources/guides/how-can-i-eliminate-github-actions-queue-times';
    const [page] = await createExaPageCopy({
      apiKey: 'fixture-key',
      baseUrl: server.baseUrl,
    }).read([url]);
    expect(page?.url).toBe(url);
    expect(page !== undefined && 'text' in page ? page.text : null).toContain(
      'queue',
    );
  });
});
