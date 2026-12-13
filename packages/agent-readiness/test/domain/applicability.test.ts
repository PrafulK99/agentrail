import { expect, it } from 'vitest';
import type {
  ReadinessScanKind,
  ReadinessSiteFact,
} from '@agentrail/readiness-contracts';

import { catalogById } from '../../src/index.js';
import { applicability } from '../../src/domain/applicability.js';
import { siteFacts } from '../support/site-facts.js';

// Fails if someone stops reading the site facts or the kind of scan: a site
// with no API would then lose points for API checks it cannot pass.
it.each<
  [
    string,
    ReadinessScanKind,
    Partial<Record<ReadinessSiteFact, boolean | string>>,
    ReturnType<typeof applicability>,
  ]
>([
  ['openapi-spec', 'website', { api: true }, { kind: 'applies' }],
  [
    'openapi-spec',
    'website',
    {},
    { kind: 'not_applicable', reasonCode: 'applicability.no_api' },
  ],
  [
    'openapi-spec',
    'website',
    { api: 'the homepage could not be read because the site refused access' },
    {
      kind: 'couldnt_check',
      reasonCode: 'applicability.fact_undecided',
      details: {
        fact: 'api',
        cause: 'the homepage could not be read because the site refused access',
      },
    },
  ],
  [
    'openapi-spec',
    'mcp-server',
    { api: true },
    { kind: 'not_applicable', reasonCode: 'applicability.runs_on_website' },
  ],
  [
    'pagination-shape',
    'website',
    { api: true, 'rest-api': true },
    { kind: 'not_applicable', reasonCode: 'applicability.no_openapi' },
  ],
  ['mcp-server', 'website', { 'mcp-server': true }, { kind: 'applies' }],
  [
    'mcp-server',
    'website',
    {},
    {
      kind: 'not_applicable',
      reasonCode: 'applicability.no_api_or_mcp_server',
    },
  ],
  ['sitemap', 'website', {}, { kind: 'applies' }],
])('%s on a %s with %o', (id, kind, facts, expected) => {
  const entry = catalogById.get(id);
  if (!entry) throw new Error(`no ${id}`);
  expect(applicability(entry, kind, siteFacts(facts))).toEqual(expected);
});
