// Run with `node --test scripts/check-public-hygiene.test.mjs`. Every sample
// is assembled from pieces so this file does not carry what it tests for.
import assert from 'node:assert/strict';
import test from 'node:test';

import { findHygieneProblems } from './check-public-hygiene.mjs';

const join = (...parts) => parts.join('');

// Fails if someone drops or narrows a rule, so a private detail of that
// shape reaches the public tree.
test('each private detail is found on its own line, named by its rule', () => {
  const lines = [
    join('the composer (', 'ASK', '-012) sends it'),
    join('as the hosted', ' engine does'),
    join('the hosted', ' journey engine links them'),
    join('seen in production ', '2026'),
    join('see cloud/', 'packages/cloud-api/src/app.ts'),
    join('AFFECTUI', '_TOKEN=x'),
    join("import { Card } from '@", "affectui/pro';"),
    join('color: var(--', 'aui-red);'),
    join('agentrail-', 'prod+sim@example.com'),
    join('org ', '01a1', 'bd60'),
    join('(docs/', 'features/brand-vault/overview.md)'),
  ];
  assert.deepEqual(findHygieneProblems('a.ts', lines.join('\n')), [
    'a.ts:1: private requirement ID',
    'a.ts:2: hosted-engine wording',
    'a.ts:3: hosted-engine wording',
    'a.ts:4: dated production note',
    'a.ts:5: private Cloud path',
    'a.ts:6: affectUI Pro marker',
    'a.ts:7: affectUI Pro marker',
    'a.ts:8: affectUI Pro marker',
    'a.ts:9: internal test account',
    'a.ts:10: internal test account',
    'a.ts:11: link to a private document',
  ]);
});

// Fails if someone widens the requirement-ID shape over the public cipher,
// hash and standards names that share it, or over this repository's docs.
test('public standards names and Core docs are not findings', () => {
  const lines = [
    'SHA-256, AES-256 and RSA-OAEP-256',
    'IEEE-754 doubles, RFC-9110, ISO-8601, UTF-8, HTTP-200, TLS-130',
    'ECMA-262, CVE-2024, CWE-918 and GHSA-5jgf-p345-68v8',
    'see docs/self-hosting.md and docs/third-party-notices.md',
    'the cloud/ directory, the hosted product',
  ];
  assert.deepEqual(findHygieneProblems('b.md', lines.join('\n')), []);
});
