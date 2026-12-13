import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  preferenceOf,
  type NamedProduct,
} from '../../src/modules/simulation-judging/names.js';
import { withWebResults } from '../../src/modules/simulation-judging/record-steps.js';
import { readCodexSessionSearch } from '../../src/modules/simulations/codex-session-search.js';
import { parseStream } from '../../src/modules/simulations/run-read-service.js';
import { renderSession } from '../../src/modules/simulations/session-rendering.js';

/**
 * The captured `p4-codex` run (fixtures/simulations/README.md): Codex's
 * stream holds its search and its opened page with nothing back; its
 * session file holds what came back, Postmark's docs among it.
 */
function fixture(file: string): string {
  return readFileSync(
    new URL(
      `../fixtures/simulations/judging/p4-codex/${file}`,
      import.meta.url,
    ),
    'utf8',
  );
}

const postmark: NamedProduct = {
  ref: { kind: 'competitor', key: 'postmarkapp.test' },
  names: [{ text: 'Postmark', scope: 'product' }],
  aliases: [],
  hosts: ['postmarkapp.test'],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
};

const rows = renderSession(parseStream(fixture('stream.jsonl')).lines, 'codex');
const session = readCodexSessionSearch(fixture('rollout.jsonl'));

describe("Codex's web results in judging", () => {
  // Fails if someone stops filing the session file's results on Codex's
  // web calls: its search then has no results and discovery reads
  // unavailable on every Codex run.
  it('reads the search as having results', () => {
    expect(preferenceOf(rows, [], [postmark]).facts.discoveryAvailable).toBe(
      false,
    );
    expect(
      preferenceOf(withWebResults(rows, session), [], [postmark]).facts
        .discoveryAvailable,
    ).toBe(true);
  });

  // The record as it stood before the agent's first message (seq 14) named
  // Postmark: its search (seq 11) returned Postmark's docs. Fails if
  // someone drops the results again, which left every Codex run with no
  // product discovered.
  it('finds a product the search results named first', () => {
    const beforeAnswer = withWebResults(
      rows.filter((row) => row.seq < 14),
      session,
    );
    expect(preferenceOf(beforeAnswer, [], [postmark]).facts.discovered).toEqual(
      [
        {
          product: postmark.ref,
          seq: 11,
          identifier: 'www.postmarkapp.test',
        },
      ],
    );
  });
});
