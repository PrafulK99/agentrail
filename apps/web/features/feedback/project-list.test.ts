import { expect, it } from 'vitest';
import { hostedPageLabel } from './project-list';

it('shows the hosted page without its scheme', () => {
  expect(hostedPageLabel('https://feedback.agentrail.test/p/greptile')).toBe(
    'feedback.agentrail.test/p/greptile',
  );
  expect(hostedPageLabel('http://localhost:3001/p/agentrail')).toBe(
    'localhost:3001/p/agentrail',
  );
});
