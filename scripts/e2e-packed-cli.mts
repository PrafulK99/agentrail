// The packed agentrail-cli, installed where nothing of this repository is
// reachable, run against a mock site with every DNS lookup, connection and
// module load recorded.
//
//   pnpm build && pnpm e2e:packed
//
// It packs cli/ with npm, checks what the tarball holds (NOTICE, LICENSES/,
// dist/cli.js; no upstream specification copy, fixture or workspace package)
// and what its package.json depends on (no @agentrail/* package), installs
// it into an empty directory with npm, and runs `agentrail check` there:
//
// - exit 0 at the default threshold, 1 with --fail-below 99 (the mock scores
//   lower), 2 for a URL that is not one, 4 for a port nothing listens on;
// - every request the mock saw named the probe honestly;
// - the run resolved no name and connected to nothing but the mock, and
//   loaded none of the CLI's telemetry, update-check or sign-in code.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli');
const preload = join(cli, 'test/support/record-network.cjs');
const version = (
  JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;
const HONEST = `Agentrail-Readiness/${version} (+https://www.agentrail.co/docs/guides/agent-readiness)`;

// npm run as `node npm-cli.js`: on Windows `npm` is npm.cmd, which
// execFileSync can neither find nor spawn without a shell. npm sits beside
// node on Windows and under lib/ elsewhere.
const nodeDir = dirname(process.execPath);
const npmCandidates = [
  join(nodeDir, 'node_modules/npm/bin/npm-cli.js'),
  join(nodeDir, '../lib/node_modules/npm/bin/npm-cli.js'),
];
const npmCli = npmCandidates.find((candidate) => existsSync(candidate));
if (npmCli === undefined) {
  throw new Error(
    `npm-cli.js is not beside ${process.execPath}; looked in ${npmCandidates.join(' and ')}`,
  );
}

const failures: string[] = [];
function expect(condition: boolean, message: string): void {
  if (condition) console.log(`  ok    ${message}`);
  else {
    console.log(`  FAIL  ${message}`);
    failures.push(message);
  }
}

// 1. Pack.
const work = await mkdtemp(join(tmpdir(), 'agentrail-e2e-'));
const [packed] = JSON.parse(
  execFileSync(
    process.execPath,
    [npmCli, 'pack', '--json', '--pack-destination', work],
    {
      cwd: cli,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  ),
) as [{ filename: string; files: { path: string }[] }];
const tarball = join(work, packed.filename);
const files = packed.files.map((file) => file.path);
console.log(`Packed ${packed.filename}: ${String(files.length)} files`);
for (const required of [
  'package.json',
  'README.md',
  'LICENSE',
  'NOTICE',
  'dist/cli.js',
  'skills/agentrail/SKILL.md',
  'LICENSES/Apache-2.0.txt',
  'LICENSES/MIT.txt',
  'LICENSES/CC-BY-4.0.txt',
  'LICENSES/CC0-1.0.txt',
  'LICENSES/W3C-20230101.txt',
  'LICENSES/LicenseRef-IETF-Trust.txt',
])
  expect(files.includes(required), `tarball holds ${required}`);
const stray = files.filter((path) =>
  /\.upstream$|(^|\/)fixtures\/|(^|\/)cloud\/|(^|\/)src\/|(^|\/)test\//u.test(
    path,
  ),
);
expect(
  stray.length === 0,
  `tarball holds no upstream copy, fixture, source or test (${stray.join(', ') || 'none'})`,
);

// 2. What the packed package.json depends on.
// Relative to cwd: GNU tar (Git for Windows ships one) reads `C:\...` as a
// remote host:path.
execFileSync('tar', ['-xzf', basename(tarball), 'package/package.json'], {
  cwd: work,
});
const manifest = JSON.parse(
  await readFile(join(work, 'package/package.json'), 'utf8'),
) as Record<string, Record<string, string> | undefined>;
const named = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
].flatMap((field) => Object.keys(manifest[field] ?? {}));
expect(
  !named.some((name) => name.startsWith('@agentrail/')),
  'packed package.json names no @agentrail/* package',
);
expect(
  !JSON.stringify(manifest).includes('workspace:'),
  'packed package.json has no workspace: specifier',
);

// 3. Install into an empty directory, without Playwright.
const install = join(work, 'install');
await mkdir(install, { recursive: true });
await writeFile(
  join(install, 'package.json'),
  JSON.stringify({ name: 'e2e', private: true }),
);
execFileSync(
  process.execPath,
  [npmCli, 'install', '--no-audit', '--no-fund', '--ignore-scripts', tarball],
  { cwd: install, stdio: ['ignore', 'ignore', 'inherit'] },
);
const bin = join(install, 'node_modules/agentrail-cli/dist/cli.js');
expect(existsSync(bin), 'installed agentrail-cli has dist/cli.js');
expect(
  !existsSync(join(install, 'node_modules/playwright-core')),
  'playwright-core is not installed',
);
expect(
  !existsSync(join(install, 'node_modules/@agentrail')),
  'no @agentrail/* package is installed',
);

// 4. A mock site on 127.0.0.1.
const userAgents: string[] = [];
const server = createServer((request, response) => {
  userAgents.push(request.headers['user-agent'] ?? '');
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  if (path === '/') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html lang="en"><head><title>Example</title></head><body><main><h1>Example</h1><p>${'Example words. '.repeat(40)}</p></main></body></html>`,
    );
  } else {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  }
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address() as AddressInfo;
const target = `http://127.0.0.1:${String(port)}/`;
const closed = await new Promise<number>((resolve) => {
  const other = createServer();
  other.listen(0, '127.0.0.1', () => {
    const free = (other.address() as AddressInfo).port;
    other.close(() => {
      resolve(free);
    });
  });
});

interface Logged {
  type: string;
  host?: string;
  port?: number;
  url?: string;
}

// A near-empty environment, so nothing inherited (a token, an AGENTRAIL_*
// setting) shapes the run. Windows needs SystemRoot to start Winsock, and
// its temp and profile directories for os.tmpdir() and os.homedir().
const childEnv: Record<string, string> = { PATH: process.env.PATH ?? '' };
if (process.platform === 'win32') {
  for (const name of ['SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']) {
    const value = process.env[name];
    if (value !== undefined) childEnv[name] = value;
  }
}

async function run(
  args: readonly string[],
): Promise<{ code: number | null; stdout: string; log: Logged[] }> {
  const log = join(await mkdtemp(join(work, 'log-')), 'log');
  const child = spawn(process.execPath, ['--require', preload, bin, ...args], {
    cwd: install,
    env: { ...childEnv, AGENTRAIL_NETWORK_LOG: log },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on('close', resolve);
  });
  const text = existsSync(log) ? await readFile(log, 'utf8') : '';
  return {
    code,
    stdout,
    log: text
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Logged),
  };
}

// 5. The runs.
try {
  const pass = await run(['check', target, '--format', 'json']);
  expect(pass.code === 0, `check ${target} exits 0 (got ${String(pass.code)})`);
  const report = JSON.parse(pass.stdout) as {
    score: number;
    profile: { userAgent: string };
    coverage: { catalog: number; counted: number };
  };
  expect(
    report.profile.userAgent === HONEST && report.coverage.catalog > 0,
    'the JSON carries the honest profile and coverage',
  );
  expect(
    userAgents.length > 0 && userAgents.every((agent) => agent === HONEST),
    `every request the mock saw said ${HONEST} (${String(userAgents.length)} requests)`,
  );
  const network = pass.log.filter((entry) => entry.type !== 'module');
  const elsewhere = network.filter(
    (entry) =>
      entry.type !== 'connect' ||
      entry.host !== '127.0.0.1' ||
      entry.port !== port,
  );
  expect(
    network.length > 0 && elsewhere.length === 0,
    `no DNS lookup and no connection but to the mock (${String(network.length)} connects; others: ${JSON.stringify(elsewhere)})`,
  );
  const loaded = pass.log
    .filter((entry) => entry.type === 'module')
    .map((entry) => entry.url ?? '');
  const signedIn = loaded.filter((url) =>
    /\/(agentrail-cli-sdk|commander|@napi-rs\/keyring|@modelcontextprotocol)\/|\/dist\/(program|runtime)-[A-Z0-9]+\.js$/u.test(
      url,
    ),
  );
  expect(
    signedIn.length === 0,
    `loads no telemetry, update-check or sign-in code (${signedIn.join(', ') || 'none'})`,
  );

  const below = await run(['check', target, '--fail-below', '99']);
  expect(
    below.code === 1,
    `--fail-below 99 exits 1 (got ${String(below.code)})`,
  );

  const usage = await run(['check', 'not-a-url']);
  expect(
    usage.code === 2,
    `a URL that is not one exits 2 (got ${String(usage.code)})`,
  );

  const unreachable = await run([
    'check',
    `http://127.0.0.1:${String(closed)}/`,
  ]);
  expect(
    unreachable.code === 4,
    `a closed port exits 4 (got ${String(unreachable.code)})`,
  );
} finally {
  server.close();
}

if (failures.length > 0) {
  console.error(`${String(failures.length)} end-to-end checks failed.`);
  process.exitCode = 1;
} else {
  console.log('The packed CLI passed every end-to-end check.');
}
