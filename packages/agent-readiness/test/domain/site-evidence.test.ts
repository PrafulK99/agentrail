import { expect, it } from 'vitest';
import { applicability } from '../../src/domain/applicability.js';
import { catalogById } from '../../src/index.js';
import { siteFacts } from '../support/site-facts.js';

// Fails if someone leaves a check out of the score when agents could not get
// in: it must run, so a check that needs the page fails with that cause.
it('runs a check whose fact is undecided because agents could not get in', () => {
  const entry = catalogById.get('mpp-support');
  if (!entry) throw new Error('no mpp-support');
  const facts = siteFacts();
  facts.facts['paid-product'] = {
    status: 'undecided',
    cause: 'the homepage could not be read because the site refused access',
    agentsRefused: true,
  };
  expect(applicability(entry, 'website', facts)).toEqual({ kind: 'applies' });
});
