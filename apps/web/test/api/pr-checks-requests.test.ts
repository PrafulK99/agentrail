import { describe, expect, it } from 'vitest';
import type { PrCheckSummary } from '@agentrail/contracts';
import type { Api } from '../../api/client';
import {
  getPrCheckFileDraft,
  listPrChecksSince,
} from '../../api/pr-checks/requests';

function check(id: string, checkedAt: string): PrCheckSummary {
  return {
    id,
    repository: 'mailer/mailer-node',
    prNumber: 1193,
    prTitle: 'feat(domains): add forge activation methods',
    headSha: '1e4377d0000000000000000000000000000000aa',
    baseRef: 'canary',
    baseSha: '71df7e70000000000000000000000000000000bb',
    state: 'ended',
    conclusion: 'success',
    reason: null,
    checkedAt,
  };
}

/** The list API, newest first, two checks a page, over a year of checks. */
const pages: Record<string, { items: PrCheckSummary[]; nextCursor: string }> = {
  '': {
    items: [
      check('c1', '2026-11-15T10:00:00.000Z'),
      check('c2', '2026-11-10T10:00:00.000Z'),
    ],
    nextCursor: 'p2',
  },
  p2: {
    items: [
      check('c3', '2026-11-03T10:00:00.000Z'),
      check('c4', '2026-10-20T10:00:00.000Z'),
    ],
    nextCursor: 'p3',
  },
  p3: {
    items: [
      check('c5', '2026-01-02T10:00:00.000Z'),
      check('c6', '2025-12-01T10:00:00.000Z'),
    ],
    nextCursor: 'p4',
  },
};

describe('listPrChecksSince', () => {
  // Fails if someone follows the cursor to the end again: the page would
  // read every check the workspace ever had to draw 14 days.
  it('stops paging at the first page that reaches past the window, keeping only checks inside it', async () => {
    const asked: string[] = [];
    const api = ((path: string) => {
      const cursor =
        new URL(path, 'https://api.test').searchParams.get('cursor') ?? '';
      asked.push(cursor);
      const page = pages[cursor];
      if (page === undefined) throw new Error(`no page ${cursor}`);
      return Promise.resolve(page);
    }) as Api;

    const checks = await listPrChecksSince(
      api,
      '019a0000-0000-7000-8000-000000000002',
      {},
      new Date('2026-11-02T00:00:00.000Z'),
      new AbortController().signal,
    );

    expect(checks.map((item) => item.id)).toEqual(['c1', 'c2', 'c3']);
    expect(asked).toEqual(['', 'p2']);
  });
});

describe('getPrCheckFileDraft', () => {
  // Fails if someone puts the repository in the path, where its slash makes
  // another route, or renames the query the API reads it from.
  it('asks the check-file route with the repository as its query', async () => {
    const asked: string[] = [];
    const api = ((path: string) => {
      asked.push(path);
      return Promise.resolve({
        repository: 'mailer/mailer-node',
        text: 'checks: []\n',
      });
    }) as Api;

    await getPrCheckFileDraft(
      api,
      '019a0000-0000-7000-8000-000000000002',
      'mailer/mailer-node',
      new AbortController().signal,
    );

    const url = new URL(asked[0] ?? '', 'https://api.test');
    expect(url.pathname).toBe(
      '/v1/workspaces/019a0000-0000-7000-8000-000000000002/pr-checks/check-file',
    );
    expect(url.searchParams.get('repository')).toBe('mailer/mailer-node');
  });
});
