// Fails unless NOTICE and LICENSES/ attribute every specification the engine
// vendors or implements:
//
// - every entry of packages/agent-readiness/src/specifications/lock.json has its
//   family and source URL in NOTICE, and each SPDX id its license maps to is
//   named in NOTICE with its text in LICENSES/<id>.txt;
// - the same for every OpenAPI schema in api-auth/sources.json;
// - every vendored `*.upstream` copy is pinned by one of the two;
// - every file in LICENSES/ is one an entry needs (none left over), is not
//   empty, and is named in NOTICE, CODE_OF_CONDUCT.md or
//   docs/third-party-notices.md;
// - every workspace package.json (the root's, and each one under apps/,
//   packages/, cli/ and action/) declares "license": "Apache-2.0";
// - no file git tracks or would add (untracked, not ignored) carries an
//   affectUI Pro marker: its registry token, its package scope or its CSS
//   variables. Pro items are licensed to us, not to whoever takes Core; only
//   affectUI's free (MIT) items may ship.
//
//   pnpm verify:notice
import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SPECIFICATIONS = join(
  root,
  'packages/agent-readiness/src/specifications',
);

/** A lock.json `license` (up to its first `;` or ` (`) → SPDX ids to ship. */
export const LICENSE_TEXTS: Readonly<Record<string, readonly string[]>> = {
  'Apache-2.0': ['Apache-2.0'],
  'Apache-2.0 AND MIT': ['Apache-2.0', 'MIT'],
  'CC-BY-4.0': ['CC-BY-4.0'],
  'CC0-1.0 policy': ['CC0-1.0'],
  'W3C-20230101': ['W3C-20230101'],
  'IETF Trust Legal Provisions': ['LicenseRef-IETF-Trust'],
};

interface LockEntry {
  readonly family: string;
  readonly specVersion: string;
  readonly sourceUrl: string;
  readonly license: string;
  readonly artifactPath: string;
}
interface Sources {
  readonly sources: readonly {
    readonly file: string;
    readonly url: string;
    readonly license: string;
  }[];
}

const licenseKey = (license: string): string =>
  license.split(/;| \(/u)[0]?.trim() ?? license;

const WORKSPACES = ['apps', 'packages', 'cli', 'action'];
const NOT_SOURCE = new Set(['node_modules', 'dist', '.next']);

/** The root package.json and every one under the workspace directories. */
export function workspaceManifests(at: string = root): string[] {
  const found: string[] = [join(at, 'package.json')];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (NOT_SOURCE.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name === 'package.json') found.push(path);
    }
  };
  for (const workspace of WORKSPACES) {
    const directory = join(at, workspace);
    if (existsSync(directory)) walk(directory);
  }
  return found;
}

export function packageLicenseProblems(at: string = root): string[] {
  return workspaceManifests(at).flatMap((manifest) => {
    const { license } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      license?: unknown;
    };
    return license === 'Apache-2.0'
      ? []
      : [
          `${relative(at, manifest).split(sep).join('/')} declares license ${JSON.stringify(license)}, not "Apache-2.0"`,
        ];
  });
}

// Spelled in pieces so this file does not carry the markers it looks for.
// Note: this marker guard catches known affectUI Pro registry, CSS, and
// Trace Waterfall identifiers; it complements (rather than replaces) legal review.
const AFFECTUI_PRO_MARKERS = [
  ['AFFECTUI', 'TOKEN'].join('_'),
  ['@', 'affectui'].join(''),
  ['--', 'aui-'].join(''),
  ['ui', '-trwc'].join(''),
  ['TraceWaterfall', 'Props'].join(''),
  ['mark', 'Slowest'].join(''),
];

export function affectUiProblems(
  files: Iterable<{ readonly path: string; readonly text: string }>,
): string[] {
  const problems: string[] = [];
  for (const { path, text } of files)
    text.split('\n').forEach((line, index) => {
      const lower = line.toLowerCase();
      for (const marker of AFFECTUI_PRO_MARKERS)
        if (lower.includes(marker.toLowerCase()))
          problems.push(
            `${path}:${String(index + 1)}: affectUI Pro marker ${marker}`,
          );
    });
  return problems;
}

/**
 * Every UTF-8 text file in the working tree that git tracks or would add (an
 * untracked file not ignored), so a file not yet added is checked too.
 */
export function* workingTreeTextFiles(
  at: string = root,
): Generator<{ path: string; text: string }> {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: at, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  for (const path of listed.split('\0')) {
    if (path === '' || path.endsWith('pnpm-lock.yaml')) continue;
    // Deleted in the working tree, the deletion not yet staged.
    const stat = lstatSync(join(at, path), { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const bytes = readFileSync(join(at, path));
    if (bytes.includes(0) || !isUtf8(bytes)) continue;
    yield { path, text: bytes.toString('utf8') };
  }
}

export function licenseFileProblems(at: string = root): string[] {
  const references = [
    'NOTICE',
    'CODE_OF_CONDUCT.md',
    'docs/third-party-notices.md',
  ]
    .map((file) => readFileSync(join(at, file), 'utf8'))
    .join('\n');
  return readdirSync(join(at, 'LICENSES')).flatMap((name) => {
    const problems: string[] = [];
    if (readFileSync(join(at, 'LICENSES', name), 'utf8').trim() === '')
      problems.push(`LICENSES/${name} is empty`);
    if (name === 'MIT.txt') {
      const text = readFileSync(join(at, 'LICENSES', name), 'utf8');
      if (
        text.includes('Model Context Protocol') ||
        text.includes('LF Projects')
      )
        problems.push(
          'LICENSES/MIT.txt contains project-specific MCP copyright/preamble; keep LICENSES/MIT.txt generic',
        );
    }
    if (
      !references.includes(`LICENSES/${name}`) &&
      !references.includes(name.replace(/\.txt$/u, ''))
    )
      problems.push(
        `LICENSES/${name} is named in none of NOTICE, CODE_OF_CONDUCT.md and docs/third-party-notices.md`,
      );
    return problems;
  });
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile());
}

export function verifyNotice(
  notice: string = readFileSync(join(root, 'NOTICE'), 'utf8'),
): {
  problems: string[];
  lockEntries: number;
  sourceEntries: number;
} {
  const problems: string[] = [];
  // https://www.apache.org/licenses/LICENSE-2.0.txt, including its appendix.
  const apache =
    'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30';
  for (const file of [
    'LICENSE',
    'LICENSES/Apache-2.0.txt',
    'apps/simulation-runner/images/browser/LICENSE',
  ]) {
    const content = readFileSync(join(root, file), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    if (createHash('sha256').update(content).digest('hex') !== apache)
      problems.push(`${file} differs from the official Apache License 2.0`);
  }
  const lock = JSON.parse(
    readFileSync(join(SPECIFICATIONS, 'lock.json'), 'utf8'),
  ) as LockEntry[];
  const sources = JSON.parse(
    readFileSync(join(SPECIFICATIONS, 'api-auth/sources.json'), 'utf8'),
  ) as Sources;
  const needed = new Set<string>();
  const pinned = new Set<string>();

  const license = (label: string, value: string) => {
    const ids = LICENSE_TEXTS[licenseKey(value)];
    if (ids === undefined) {
      problems.push(`${label}: unreviewed license "${value}"`);
      return;
    }
    for (const id of ids) {
      needed.add(id);
      if (!notice.includes(id))
        problems.push(`${label}: NOTICE does not name ${id}`);
      const text = join(root, 'LICENSES', `${id}.txt`);
      if (!existsSync(text) || readFileSync(text, 'utf8').trim() === '')
        problems.push(`${label}: LICENSES/${id}.txt is missing or empty`);
    }
  };

  for (const entry of lock) {
    const label = `lock.json ${entry.family} ${entry.specVersion}`;
    if (!notice.includes(`lock.json family: ${entry.family} `))
      problems.push(`${label}: NOTICE has no block for family ${entry.family}`);
    if (!notice.includes(entry.sourceUrl))
      problems.push(`${label}: NOTICE does not cite ${entry.sourceUrl}`);
    license(label, entry.license);
    const artifact = join(SPECIFICATIONS, entry.artifactPath);
    if (!existsSync(artifact))
      problems.push(`${label}: ${entry.artifactPath} does not exist`);
    pinned.add(artifact);
  }
  for (const source of sources.sources) {
    const label = `api-auth/sources.json ${source.file}`;
    if (!notice.includes(source.url))
      problems.push(`${label}: NOTICE does not cite ${source.url}`);
    license(label, source.license);
    pinned.add(join(SPECIFICATIONS, 'api-auth', source.file));
  }
  for (const path of filesUnder(SPECIFICATIONS))
    if (path.endsWith('.upstream') && !pinned.has(path))
      problems.push(
        `${relative(root, path).split(sep).join('/')} is vendored but pinned by neither lock.json nor sources.json`,
      );
  for (const name of readdirSync(join(root, 'LICENSES')))
    if (!needed.has(name.replace(/\.txt$/u, '')))
      problems.push(`LICENSES/${name} is not needed by any entry`);
  problems.push(
    ...licenseFileProblems(),
    ...packageLicenseProblems(),
    ...affectUiProblems(workingTreeTextFiles()),
  );
  return {
    problems,
    lockEntries: lock.length,
    sourceEntries: sources.sources.length,
  };
}

if (import.meta.main) {
  const { problems, lockEntries, sourceEntries } = verifyNotice();
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(`${String(problems.length)} attribution problems.`);
    process.exitCode = 1;
  } else {
    console.log(
      `NOTICE and LICENSES/ attribute all ${String(lockEntries)} lock.json entries and ${String(sourceEntries)} sources.json entries.`,
    );
  }
}
