import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { prebuiltImage } from './support/prebuilt-image.js';

/**
 * A saved signed-in state put back into the run's browser
 * (`images/base/setup/restore-state.ts`, runtime-and-capture LLD A-D2 and
 * A9), in the browser image against a small site started in the same
 * container. The site signs a visitor in only by a session cookie and shows
 * a local-storage item on its "who am I" page; it logs every request it
 * gets. Nothing in the test signs in.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

const OWNED = 'argus-test-runner';
const BASE = `${OWNED}/run-base:test`;
const BROWSER = `${OWNED}/run-browser:test`;

const SITE = `
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
createServer((req, res) => {
  appendFileSync('/tmp/site.log', req.method + ' ' + req.url + '\\n');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  const signedIn = (req.headers.cookie ?? '').includes('session=s3ss10n-made-up');
  if (req.url === '/gone') {
    res.statusCode = 401;
    res.end();
  } else if (req.url === '/down') {
    res.statusCode = 502;
    res.end('<!doctype html><title>Bad gateway</title><p>Bad gateway</p>');
  } else if (req.url === '/whoami')
    res.end('<!doctype html><title>Who am I</title><p id="who">' +
      (signedIn ? 'signed in as tester' : 'signed out') +
      '</p><p id="workspace"></p><script>document.getElementById("workspace").textContent = localStorage.getItem("workspace") ?? "no workspace";</script>');
  else res.end('<!doctype html><title>Site</title><form method="post" action="/login"><button>Sign in</button></form>');
}).listen(8090, '127.0.0.1');
`;

const RESTORE = `
import { readState, restoreState } from '/usr/local/lib/argus/base/setup/restore-state.ts';
import { connectCdp } from '/usr/local/lib/argus/base/driver/cdp.ts';
const restored = await restoreState({
  cdpEndpoint: 'http://127.0.0.1:9222',
  state: {
    signedInUrl: 'http://site.test:8090/whoami',
    cookies: [{ name: 'session', value: 's3ss10n-made-up', domain: 'site.test', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
    origins: [
      { origin: 'http://site.test:8090', localStorage: [{ name: 'workspace', value: 'Mailer Inc' }] },
      { origin: 'http://other.test:8090', localStorage: [{ name: 'plan', value: 'pro' }] },
    ],
  },
});
const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = targets.find((t) => t.url.endsWith('/whoami'));
const cdp = await connectCdp('http://127.0.0.1:9222');
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.id, flatten: true });
const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }, sessionId);
cdp.close();
const shown = await readState({ cdpEndpoint: 'http://127.0.0.1:9222' });
const read = await readState({
  cdpEndpoint: 'http://127.0.0.1:9222',
  origins: ['http://site.test:8090', 'http://other.test:8090'],
});
console.log(JSON.stringify({ restored, text: result.value, shown, read }));
`;

// The site answering 502, then a port nothing listens on: neither may read
// as a page that loaded. A bare 401 still does, to be judged signed out.
const RESTORE_FAILING = `
import { restoreState } from '/usr/local/lib/argus/base/setup/restore-state.ts';
const state = (signedInUrl) => ({
  signedInUrl,
  cookies: [{ name: 'session', value: 's3ss10n-made-up', domain: 'site.test', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
  origins: [],
});
const down = await restoreState({ cdpEndpoint: 'http://127.0.0.1:9222', state: state('http://site.test:8090/down') });
const refused = await restoreState({ cdpEndpoint: 'http://127.0.0.1:9222', state: state('http://site.test:8091/whoami') });
const gone = await restoreState({ cdpEndpoint: 'http://127.0.0.1:9222', state: state('http://site.test:8090/gone') });
console.log(JSON.stringify({ down, refused, gone }));
`;

const SCRIPT_FAILING = `
set -e
node /t/site.mjs &
argus-browser > /tmp/browser.out 2>/tmp/browser.err &
for i in $(seq 1 600); do [ -s /tmp/browser.out ] && break; sleep 0.1; done
node /t/restore-failing.mjs
`;

const SCRIPT = `
set -e
node /t/site.mjs &
argus-browser > /tmp/browser.out 2>/tmp/browser.err &
for i in $(seq 1 600); do [ -s /tmp/browser.out ] && break; sleep 0.1; done
node /t/restore.mjs
echo '--- site'
cat /tmp/site.log
`;

function run(
  command: string,
  argv: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, [...argv], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

async function must(command: string, argv: readonly string[]): Promise<string> {
  const ran = await run(command, argv);
  if (ran.code !== 0)
    throw new Error(`${command} ${argv.join(' ')} failed:\n${ran.stderr}`);
  return ran.stdout;
}

/** The one probe whose failure may skip: a daemon that is not there. */
async function dockerUnavailable(): Promise<string | undefined> {
  try {
    const daemon = await run('docker', [
      'version',
      '--format',
      '{{.Server.Version}}',
    ]);
    if (daemon.code === 0) return undefined;
    return (
      daemon.stderr.trim() || `docker version exited ${String(daemon.code)}`
    );
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

const unavailable = await dockerUnavailable();
let work: string;

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true')
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

beforeAll(async () => {
  if (unavailable !== undefined) return;
  await prebuiltImage('base', BASE);
  await prebuiltImage('browser', BROWSER);
  work = await mkdtemp(join(tmpdir(), 'argus-restore-state-'));
  await writeFile(join(work, 'site.mjs'), SITE);
  await writeFile(join(work, 'restore.mjs'), RESTORE);
  await writeFile(join(work, 'restore-failing.mjs'), RESTORE_FAILING);
  await must('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=argus-test-run-ca',
    '-days',
    '1',
    '-keyout',
    join(work, 'run-ca.key'),
    '-out',
    join(work, 'run-ca.pem'),
  ]);
  await chmod(work, 0o755);
  await chmod(join(work, 'run-ca.pem'), 0o644);
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await rm(work, { recursive: true, force: true });
});

describe('a saved signed-in state, restored into the browser', () => {
  // Fails if someone sets cookies but not storage, submits the form, lets a
  // blank origin page reach the site, or reads back only the origins an
  // open tab shows (the save would drop the rest).
  it("signs the site's page in with cookies and local storage alone, requests nothing else, and reads back the same state", async () => {
    const out = await must('docker', [
      'run',
      '--rm',
      // The image's entrypoint is argus-browser; the script starts it itself.
      '--entrypoint',
      'bash',
      '--add-host',
      'site.test:127.0.0.1',
      '--add-host',
      'other.test:127.0.0.1',
      // The run's browser folder, which the runner mounts.
      '--tmpfs',
      '/browser:uid=10001,gid=10001',
      '-v',
      `${work}:/t:ro`,
      '-v',
      `${join(work, 'run-ca.pem')}:/ca/run-ca.pem:ro`,
      BROWSER,
      '-c',
      SCRIPT,
    ]);
    const [result = '', site = ''] = out.split('--- site\n');
    const restored = JSON.parse(result.trim().split('\n').at(-1) ?? '') as {
      restored: { cookies: number; origins: number; page: string };
      text: string;
      shown: { origins: unknown[] };
      read: unknown;
    };
    expect(restored.restored).toMatchObject({
      cookies: 1,
      origins: 2,
      page: 'http://site.test:8090/whoami',
    });
    // Without the restored origins, only the shown tab's origin is read:
    // a save from it would drop the other origin's local storage.
    expect(restored.shown.origins).toHaveLength(1);
    expect(restored.text).toContain('signed in as tester');
    expect(restored.text).toContain('Mailer Inc');
    // Read back, it is the state that was put in, in the same shape.
    expect(restored.read).toEqual({
      signedInUrl: 'http://site.test:8090/whoami',
      cookies: [
        {
          name: 'session',
          value: 's3ss10n-made-up',
          domain: 'site.test',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [
        {
          origin: 'http://site.test:8090',
          localStorage: [{ name: 'workspace', value: 'Mailer Inc' }],
        },
        // No tab shows it: read from a page answered in the browser.
        {
          origin: 'http://other.test:8090',
          localStorage: [{ name: 'plan', value: 'pro' }],
        },
      ],
    });
    // The origin's page was answered in the browser; the site saw only the
    // signed-in page (and the icon Chromium may ask for beside it), and no
    // sign-in form was submitted.
    expect(
      site
        .trim()
        .split('\n')
        .filter((line) => line !== 'GET /favicon.ico'),
    ).toEqual(['GET /whoami']);
  }, 180_000);

  // Fails if someone reads the product's 5xx, or a page Chromium could not
  // reach, as a page that loaded: the persona then calls it not signed in,
  // and the API clears a working saved sign-in over a short outage.
  it('reads a page the product failed to serve, or never answered, as not loaded', async () => {
    const out = await must('docker', [
      'run',
      '--rm',
      '--entrypoint',
      'bash',
      '--add-host',
      'site.test:127.0.0.1',
      '--tmpfs',
      '/browser:uid=10001,gid=10001',
      '-v',
      `${work}:/t:ro`,
      '-v',
      `${join(work, 'run-ca.pem')}:/ca/run-ca.pem:ro`,
      BROWSER,
      '-c',
      SCRIPT_FAILING,
    ]);
    const result = JSON.parse(out.trim().split('\n').at(-1) ?? '') as {
      down: { page?: string; notLoaded?: string };
      refused: { page?: string; notLoaded?: string };
      gone: { page?: string; notLoaded?: string };
    };
    expect(result.down.page).toBeUndefined();
    expect(result.down.notLoaded).toBe('the page answered 502');
    expect(result.refused.page).toBeUndefined();
    expect(result.refused.notLoaded).toMatch(/^net::ERR_/u);
    // A bare 401 is the product saying signed out: it is judged, so a stale
    // sign-in is still cleared.
    expect(result.gone.page).toBeDefined();
    expect(result.gone.notLoaded).toBeUndefined();
  }, 180_000);
});
