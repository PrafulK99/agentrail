// Stubs a new readiness check and its five synthetic test cases.
//
//   pnpm scaffold:check <family> <check-id> [--dry-run]
//
// Writes, refusing to overwrite anything:
//   packages/agent-readiness/src/checks/<family>/<check-id>.ts
//       a `Check` that answers couldn't-check `method.no_check` (left out of
//       the score) until you write it;
//   packages/agent-readiness/test/checks/<family>/<check-id>.test.ts
//       one synthetic example.com case for each of valid, invalid, missing,
//       blocked and unsupported, failing until the check is written.
// Then it prints the three hand edits that wire the check in: its catalog
// entry, its registry line and its fix-steps template. A new scored check
// or a change to points goes through an RFC first (GOVERNANCE.md).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { checkCatalog } from '../packages/agent-readiness/src/catalog.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const ENGINE = join(root, 'packages/agent-readiness');

export class ScaffoldError extends Error {
  override readonly name = 'ScaffoldError';
}

/** The identifier a check's export takes: `llms-txt-exists` → `llmsTxtExists`. */
export function camelCase(id: string): string {
  return id.replace(/-([a-z0-9])/gu, (_, letter: string) =>
    letter.toUpperCase(),
  );
}

export function families(): string[] {
  return readdirSync(join(ENGINE, 'src/checks'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function checkSource(id: string): string {
  const name = camelCase(id);
  return `import type { Check } from '../../domain/outcome.js';

/**
 * ${id}: what this check judges, the specification section it follows, and
 * the five cases its test covers (valid, invalid, missing, blocked,
 * unsupported). Read the observations in \`bundle\` only: a check never
 * fetches anything itself.
 */
export const ${name}: Check = ({ bundle }) => {
  void bundle;
  // Not written yet: left out of the score, never counted against a site.
  return {
    status: 'couldnt_check',
    earned: 0,
    reasonCode: 'method.no_check',
    details: {},
    findings: [],
  };
};
`;
}

export function testSource(family: string, id: string): string {
  const name = camelCase(id);
  return `import type {
  CaptureBundle,
  Observation,
  ReadinessCheckStatus,
} from '@agentrail/readiness-contracts';
import { describe, expect, it } from 'vitest';

import { ${name} } from '../../../src/checks/${family}/${id}.js';
import { noLookups } from '../../support/lookups.js';
import { siteFacts } from '../../support/site-facts.js';

const ORIGIN = 'https://example.com';

/** One synthetic HTTP read of \`path\` on example.com. */
function read(
  path: string,
  answer: {
    status: number | null;
    contentType?: string;
    text?: string | null;
    state?: Observation['state'];
    reasonCode?: string | null;
  },
): Observation {
  const url = \`\${ORIGIN}\${path}\`;
  return {
    id: \`obs-\${path}\`,
    attemptId: \`attempt-\${path}\`,
    resourceId: url,
    surfaceIds: ['website'],
    requestedUrl: url,
    finalUrl: url,
    capturedAt: '2026-01-01T00:00:00.000Z',
    kind: 'http',
    request: { method: 'GET', headers: [], bodySha256: null },
    response: {
      status: answer.status,
      headers:
        answer.contentType === undefined
          ? []
          : [{ name: 'content-type', value: answer.contentType }],
      text: answer.text ?? null,
    },
    state: answer.state ?? 'complete',
    reasonCode: answer.reasonCode ?? null,
    payload: null,
  };
}

function judge(observations: Observation[]) {
  const bundle: CaptureBundle = {
    schemaVersion: 1,
    collectionVersion: 'synthetic-test',
    referenceTime: '2026-01-01T00:00:00.000Z',
    surfaces: [{ id: 'website', kind: 'website', url: \`\${ORIGIN}/\` }],
    observations,
  };
  return ${name}({
    bundle,
    kind: 'website',
    siteFacts: siteFacts(),
    checkAnswers: null,
    lookups: noLookups(),
  });
}

// Replace each read with the synthetic answer the case describes, and each
// expected status with the one the specification gives.
const cases: [string, Observation[], ReadinessCheckStatus][] = [
  [
    'valid: the site publishes it as the specification says',
    [read('/', { status: 200, contentType: 'text/html', text: '<html></html>' })],
    'passed',
  ],
  [
    'invalid: the site publishes it, but malformed',
    [read('/', { status: 200, contentType: 'text/html', text: '<html>' })],
    'failed',
  ],
  [
    'missing: the site does not publish it',
    [read('/', { status: 404, contentType: 'text/plain', text: 'not found' })],
    'failed',
  ],
  [
    'blocked: the read was refused or failed',
    [read('/', { status: null, state: 'blocked', reasonCode: 'http.timeout' })],
    'couldnt_check',
  ],
  [
    'unsupported: the site uses a version or form the check does not judge',
    [read('/', { status: 200, contentType: 'application/octet-stream' })],
    'not_applicable',
  ],
];

describe('${id}', () => {
  it.each(cases)('%s', (_case, observations, expected) => {
    expect(judge(observations).status).toBe(expected);
  });
});
`;
}

export function scaffold(
  family: string,
  id: string,
  options: { readonly dryRun: boolean },
): string[] {
  if (!families().includes(family))
    throw new ScaffoldError(
      `No check family "${family}". Families: ${families().join(', ')}.`,
    );
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(id))
    throw new ScaffoldError(
      `A check id is lowercase words joined by hyphens, such as llms-txt-exists; not "${id}".`,
    );
  if (checkCatalog.some((entry) => entry.id === id))
    throw new ScaffoldError(`The catalog already has a check named ${id}.`);
  const files = [
    [join(ENGINE, 'src/checks', family, `${id}.ts`), checkSource(id)],
    [
      join(ENGINE, 'test/checks', family, `${id}.test.ts`),
      testSource(family, id),
    ],
  ] as const;
  for (const [path] of files)
    if (existsSync(path))
      throw new ScaffoldError(`${path} exists; nothing was written.`);
  if (!options.dryRun)
    for (const [path, text] of files) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  return files.map(([path]) => path);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean', default: false } },
  });
  const [family, id] = positionals;
  if (family === undefined || id === undefined || positionals.length !== 2) {
    console.error(
      `usage: pnpm scaffold:check <family> <check-id> [--dry-run]\nfamilies: ${families().join(', ')}`,
    );
    process.exit(2);
  }
  try {
    const written = scaffold(family, id, { dryRun: values['dry-run'] });
    const verb = values['dry-run'] ? 'Would write' : 'Wrote';
    console.log(
      `${verb}:\n${written.map((path) => `  ${path.slice(root.length)}`).join('\n')}

Next, by hand:
  1. Add its entry to packages/agent-readiness/src/catalog.ts (layer, points,
     label 'emerging' until an RFC makes it scored; see GOVERNANCE.md).
  2. Register it in packages/agent-readiness/src/checks/registry.ts as
     '${id}': ${camelCase(id)}.
  3. Add its fix steps in packages/agent-readiness/src/remediation/templates.ts.
Run the five cases: pnpm --filter @agentrail/agent-readiness exec vitest run test/checks/${family}/${id}.test.ts`,
    );
  } catch (error) {
    if (!(error instanceof ScaffoldError)) throw error;
    console.error(error.message);
    process.exit(2);
  }
}
