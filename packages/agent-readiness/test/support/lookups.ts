import { readFileSync } from 'node:fs';
import {
  readinessLookupsSchema,
  type ReadinessLookups,
} from '@agentrail/readiness-contracts';

import { unansweredLookups } from '../../src/domain/lookups.js';

/** Lookups no test asked: every source failed, for tests about the site. */
export function noLookups(): ReadinessLookups {
  return unansweredLookups(
    { domain: 'example.com', brand: 'example' },
    'not asked in this test',
  );
}

/** Captured lookups, from `test/fixtures/lookups/` (see its README). */
export function readLookups(name: string): ReadinessLookups {
  return readinessLookupsSchema.parse(
    JSON.parse(
      readFileSync(
        new URL(`../fixtures/lookups/${name}.json`, import.meta.url),
        'utf8',
      ),
    ),
  );
}
