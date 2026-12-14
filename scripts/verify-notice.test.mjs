// The checks verify:notice adds to the attribution check, each run on a
// small synthetic tree. Run with `node --test scripts/verify-notice.test.mjs`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  affectUiProblems,
  licenseFileProblems,
  packageLicenseProblems,
  workingTreeTextFiles,
} from './verify-notice.mts';

function tree(t, files) {
  const at = mkdtempSync(join(tmpdir(), 'verify-notice-'));
  t.after(() => rmSync(at, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), text);
  }
  return at;
}

const manifest = (fields) => JSON.stringify({ name: 'x', ...fields });

// Fails if someone lets a workspace package ship without the Apache-2.0
// license (accepting a missing field, or not walking a workspace directory).
test('a workspace package.json without "license": "Apache-2.0" is a problem', (t) => {
  const at = tree(t, {
    'package.json': manifest({ license: 'Apache-2.0' }),
    'packages/engine/package.json': manifest({}),
    'apps/web/package.json': manifest({ license: 'MIT' }),
    'cli/package.json': manifest({ license: 'Apache-2.0' }),
    'packages/engine/node_modules/dep/package.json': manifest({}),
    'apps/web/.next/package.json': manifest({}),
  });
  assert.deepEqual(packageLicenseProblems(at).sort(), [
    'apps/web/package.json declares license "MIT", not "Apache-2.0"',
    'packages/engine/package.json declares license undefined, not "Apache-2.0"',
  ]);
});

// Fails if someone drops an affectUI Pro marker from the list, so a Pro
// component or its CSS variables could ship in Core.
test('every affectUI Pro marker is a problem, wherever it appears', () => {
  const token = ['AFFECTUI', 'TOKEN'].join('_');
  const scope = ['@', 'affectui', '/pro'].join('');
  const variable = ['var(--', 'aui-red)'].join('');
  const trwc = ['ui', '-trwc__row'].join('');
  const props = ['TraceWaterfall', 'Props'].join('');
  const slowest = ['mark', 'Slowest'].join('');
  assert.deepEqual(
    affectUiProblems([
      { path: '.env.example', text: `# ${token}=` },
      { path: 'packages/ui/a.tsx', text: `import x from '${scope}';\nok` },
      { path: 'packages/ui/b.css', text: `ok\ncolor: ${variable};` },
      { path: 'apps/web/c.tsx', text: `${trwc}\n${props}\n${slowest}` },
      { path: 'docs/c.md', text: "affectUI's free (MIT) items" },
    ]),
    [
      `.env.example:1: affectUI Pro marker ${token}`,
      `packages/ui/a.tsx:1: affectUI Pro marker ${['@', 'affectui'].join('')}`,
      `packages/ui/b.css:2: affectUI Pro marker ${['--', 'aui-'].join('')}`,
      `apps/web/c.tsx:1: affectUI Pro marker ${['ui', '-trwc'].join('')}`,
      `apps/web/c.tsx:2: affectUI Pro marker ${props}`,
      `apps/web/c.tsx:3: affectUI Pro marker ${slowest}`,
    ],
  );
});

// Fails if someone stops checking that a shipped license text is non-empty
// and named by one of the notices.
test('an empty or unreferenced LICENSES/ file is a problem', (t) => {
  const at = tree(t, {
    NOTICE: 'Apache-2.0 and MIT',
    'CODE_OF_CONDUCT.md': 'licensed under LICENSES/CC-BY-4.0.txt',
    'docs/third-party-notices.md': '',
    'LICENSES/Apache-2.0.txt': 'text',
    'LICENSES/MIT.txt': ' \n',
    'LICENSES/CC-BY-4.0.txt': 'text',
    'LICENSES/BSD-3-Clause.txt': 'text',
  });
  assert.deepEqual(licenseFileProblems(at).sort(), [
    'LICENSES/BSD-3-Clause.txt is named in none of NOTICE, CODE_OF_CONDUCT.md and docs/third-party-notices.md',
    'LICENSES/MIT.txt is empty',
  ]);
});

// Fails if someone pastes a project-specific MCP copyright into generic LICENSES/MIT.txt.
test('LICENSES/MIT.txt with project-specific MCP preamble is a problem', (t) => {
  const at = tree(t, {
    NOTICE: 'MIT',
    'CODE_OF_CONDUCT.md': '',
    'docs/third-party-notices.md': '',
    'LICENSES/MIT.txt':
      'MIT License\nCopyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC.\n',
  });
  assert.deepEqual(licenseFileProblems(at), [
    'LICENSES/MIT.txt contains project-specific MCP copyright/preamble; keep LICENSES/MIT.txt generic',
  ]);
});

// Fails if someone lists only the files git tracks: a file not yet added
// would then pass a local run of verify:notice and check-public-hygiene
// unchecked, and reach the tree with the commit that adds it.
test('the scanned files include untracked ones and leave out ignored and deleted ones', (t) => {
  const at = tree(t, {
    '.gitignore': 'ignored.txt\n',
    'tracked.txt': 'a',
    'removed.txt': 'b',
  });
  const git = (...args) => execFileSync('git', args, { cwd: at });
  git('init', '-q');
  git('add', '.');
  rmSync(join(at, 'removed.txt'));
  writeFileSync(join(at, 'untracked.txt'), 'c');
  writeFileSync(join(at, 'ignored.txt'), 'd');
  assert.deepEqual(
    [...workingTreeTextFiles(at)].map(({ path }) => path).sort(),
    ['.gitignore', 'tracked.txt', 'untracked.txt'],
  );
});
