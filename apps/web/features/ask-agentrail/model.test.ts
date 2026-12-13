import { describe, expect, it } from 'vitest';
import {
  clampPanelWidth,
  editDiffOf,
  greetingFor,
  runSpendOf,
  titlesMatching,
} from './model';

describe('clampPanelWidth', () => {
  it('stops at 360 and 640, and keeps the rest of the page usable', () => {
    expect(clampPanelWidth(200, 1600)).toBe(360);
    expect(clampPanelWidth(500, 1600)).toBe(500);
    expect(clampPanelWidth(900, 1600)).toBe(640);
    expect(clampPanelWidth(600, 1280)).toBe(560);
    expect(clampPanelWidth(640, 1024)).toBe(360);
  });
});

describe('greetingFor', () => {
  it('splits the day at noon and 5pm', () => {
    expect(greetingFor(0)).toBe('morning');
    expect(greetingFor(11)).toBe('morning');
    expect(greetingFor(12)).toBe('afternoon');
    expect(greetingFor(16)).toBe('afternoon');
    expect(greetingFor(17)).toBe('evening');
    expect(greetingFor(23)).toBe('evening');
  });
});

describe('titlesMatching', () => {
  const conversations = [
    { id: 'a', title: 'Why did the last run fail?' },
    { id: 'b', title: 'How do we stack up against CodeRabbit?' },
  ];

  it('keeps every conversation when the query is blank', () => {
    expect(titlesMatching(conversations, '   ')).toEqual(conversations);
  });

  it('matches a word in the title, ignoring case', () => {
    expect(
      titlesMatching(conversations, 'coderabbit').map((row) => row.id),
    ).toEqual(['b']);
  });
});

describe('runSpendOf', () => {
  const nothing = {
    tokensIn: null,
    tokensOut: null,
    providerCalls: null,
    cost: null,
  };
  const used = (cost: string | null) => ({
    tokensIn: '62000',
    tokensOut: '2000',
    providerCalls: 14,
    cost,
  });
  const neverStarted = { ending: 'could_not_start', usage: nothing };
  // Fails if someone reads "no usage" as "nothing spent" (a finished Cursor
  // run, whose traffic the gateway cannot count, would look free), counts a
  // never-started attempt as unpriced, or sums the priced attempts and drops
  // an unpriced one.
  it.each([
    { why: 'no attempt', attempts: [], spend: { kind: 'nothing' } },
    {
      why: 'three attempts that could not start',
      attempts: [neverStarted, neverStarted, neverStarted],
      spend: { kind: 'nothing' },
    },
    {
      why: 'a finished Cursor attempt with no usage',
      attempts: [{ ending: 'finished', usage: nothing }],
      spend: { kind: 'not_priced' },
    },
    {
      why: 'one unpriced attempt',
      attempts: [
        { ending: 'agent_failed', usage: used('0.12') },
        { ending: 'finished', usage: used(null) },
      ],
      spend: { kind: 'not_priced' },
    },
    {
      why: 'two priced attempts',
      attempts: [
        neverStarted,
        { ending: 'agent_failed', usage: used('0.12') },
        { ending: 'finished', usage: used('0.05') },
      ],
      spend: { kind: 'spent', usd: '0.170000' },
    },
  ])('$why → $spend.kind', ({ attempts, spend }) => {
    expect(runSpendOf(attempts)).toEqual(spend);
  });
});

describe('editDiffOf', () => {
  // Fails if someone lets removed and added text touch again: samples 1 → 3
  // would read "13" and a readiness URL /docs → /pricing "docspricing"
  //.
  it('keeps removed and added text apart, whole or word by word', () => {
    expect(editDiffOf('1', '3')).toEqual({
      kind: 'whole',
      before: '1',
      after: '3',
    });
    expect(
      editDiffOf('https://mailer.test/docs', 'https://mailer.test/pricing'),
    ).toEqual({
      kind: 'words',
      parts: [
        { kind: 'same', value: 'https://mailer.test/' },
        { kind: 'removed', value: 'docs' },
        { kind: 'arrow' },
        { kind: 'added', value: 'pricing' },
      ],
    });
  });
});
