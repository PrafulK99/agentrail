import { expect, it } from 'vitest';
import { overviewRows } from './overview-model';

const counts = {
  members: { active: 2, pending: 0 },
  agents: { connected: 1 },
  sources: { total: 3, receiving: 1, awaitingFirstEvent: 2 },
  plugins: { total: 1 },
  feedback: { projects: 0 },
};

// Fails if someone decides "needs you" from anything but the counts, or
// leaves a finished area out of All set.
it('splits the areas into what needs someone and what is all set', () => {
  const rows = overviewRows(counts);
  expect(rows.needsYou.map((row) => [row.area, row.action])).toEqual([
    ['sources', 'Finish setup'],
    ['feedback', 'New project'],
  ]);
  expect(rows.allSet.map((row) => row.area)).toEqual([
    'general',
    'members',
    'account',
    'agents',
    'plugins',
  ]);
  expect(rows.allSet.every((row) => row.action === undefined)).toBe(true);
});

// Fails if a Member, who has no counts, is shown an area only an Admin
// can judge.
it('shows a Member only General and Account', () => {
  expect(overviewRows(undefined)).toEqual({
    needsYou: [],
    allSet: [
      expect.objectContaining({ area: 'general' }),
      expect.objectContaining({ area: 'account' }),
    ],
  });
});
