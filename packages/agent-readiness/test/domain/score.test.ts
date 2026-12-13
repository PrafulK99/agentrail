import { expect, it } from 'vitest';

import { gradeOf } from '../../src/domain/score.js';

// Fails if the grade bands drift from the read-time thresholds.
it.each([
  [89, 'B'],
  [90, 'A'],
  [95, 'A+'],
])('grades %i as %s', (score, grade) => {
  expect(gradeOf(score)).toBe(grade);
});
