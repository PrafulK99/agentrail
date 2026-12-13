import { spawn } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsonLines } from '@agentrail/contracts/json-lines';
import { setTimeout as delay } from 'node:timers/promises';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createContainerRuntime,
  type RunNetworks,
} from '../src/container/agent-container.js';
import {
  createRunWorkspace,
  type RunWorkspace,
} from '../src/execution/run-workspace.js';
import {
  runnerDockerCli,
  type RunnerDockerCli,
} from './support/runner-docker-cli.js';
import { removeRunFolder } from './support/run-folders.js';
import { testNetworks } from './support/test-networks.js';
import { prebuiltImage } from './support/prebuilt-image.js';

/**
 * The browser image against a real Docker daemon, started as a run starts
 * it (`startBrowser`), driven over its CDP proxy from a second container on
 * the run network, as the agent's Playwright MCP and `argus-setup` reach it.
 * This is the runtime LLD's check M7 (`navigator.webdriver` false) and
 * the check that what the browser records is there once it is stopped.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

const OWNED = 'argus-test-runner';
const BASE = `${OWNED}/run-base:test`;
const BROWSER = `${OWNED}/run-browser:test`;
const PID = String(process.pid);
const NAME = `${OWNED}-browser-${PID}`;

/** This suite's own `10.233.0.0/16`, apart from every other suite's. */
const networks = testNetworks(233);

/**
 * The client: the shared CDP client the driver and `argus-setup` use, from
 * the base image, opening a tab, typing into it and reading
 * `navigator.webdriver`. One JSON line on stdout.
 */
const CLIENT_SCRIPT = `
import { connectCdp } from '/usr/local/lib/argus/base/driver/cdp.ts';
const cdp = await connectCdp(process.env.CDP);
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await cdp.send('Runtime.enable', {}, sessionId);
const { result } = await cdp.send('Runtime.evaluate', { expression: 'navigator.webdriver', returnByValue: true }, sessionId);
await cdp.send('Input.insertText', { text: 'hunter2-secret' }, sessionId);
const policies = await cdp.send('Runtime.evaluate', { expression: 'navigator.userAgent', returnByValue: true }, sessionId);
console.log(JSON.stringify({ webdriver: result.value, userAgent: policies.result.value }));
cdp.close();
`;

function docker(
  argv: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn('docker', [...argv], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', fail);
    child.on('close', (code) => {
      done({ code, stdout, stderr });
    });
  });
}

async function must(command: string, argv: readonly string[]): Promise<string> {
  const ran = await new Promise<{
    code: number | null;
    stderr: string;
    stdout: string;
  }>((done, fail) => {
    const child = spawn(command, [...argv], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on(
      'data',
      (chunk: Buffer) => (stdout += chunk.toString('utf8')),
    );
    child.stderr.on(
      'data',
      (chunk: Buffer) => (stderr += chunk.toString('utf8')),
    );
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
  if (ran.code !== 0)
    throw new Error(`${command} ${argv.join(' ')} failed:\n${ran.stderr}`);
  return ran.stdout.trim();
}

/** The one probe whose failure may skip: a daemon that is not there. */
async function dockerUnavailable(): Promise<string | undefined> {
  try {
    const daemon = await docker(['version', '--format', '{{.Server.Version}}']);
    if (daemon.code === 0) return undefined;
    return (
      daemon.stderr.trim() || `docker version exited ${String(daemon.code)}`
    );
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

const unavailable = await dockerUnavailable();
let client: RunnerDockerCli;
const roots: string[] = [];

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true')
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

beforeAll(async () => {
  if (unavailable !== undefined) return;
  client = await runnerDockerCli();
  await prebuiltImage('base', BASE);
  await prebuiltImage('browser', BROWSER);
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await client.dispose();
  // The browser writes its files as uid 10001, which this test's own user
  // may not delete on Linux.
  await Promise.all(roots.map((root) => removeRunFolder(root, BASE)));
});

/** A run's `ca/` as the proxy leaves it: a CA's public half. */
async function runCa(workspace: RunWorkspace): Promise<void> {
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
    join(workspace.root, 'run-ca.key'),
    '-out',
    join(workspace.ca, 'run-ca.pem'),
  ]);
  await chmod(join(workspace.ca, 'run-ca.pem'), 0o644);
}

/**
 * A run's browser, started as the runner starts it, on networks of its own,
 * up to its listening line. `end` stops it, reads its exit and removes it and
 * its networks.
 */
async function startRunBrowser(
  label: string,
  before: (workspace: RunWorkspace) => Promise<void> = () => Promise.resolve(),
) {
  const name = `${NAME}-${label}`;
  const root = await mkdtemp(join(tmpdir(), 'argus-browser-test-'));
  roots.push(root);
  const workspace = await createRunWorkspace(root, 'browser', {
    promptText: 'p',
    model: 'm',
    mcpConfig: undefined,
  });
  await runCa(workspace);
  await before(workspace);
  const runtime = createContainerRuntime(
    client.binary,
    {
      command: () => undefined,
      problem: () => undefined,
    },
    'test-runner@http://127.0.0.1:3001',
  );
  const made: RunNetworks = await networks.create({
    run: `${name}-network`,
    outside: `${name}-outside`,
  });
  const containers = [name];
  const browser = runtime.startBrowser({
    name,
    image: BROWSER,
    network: made.run.name,
    dns: made.run.gateway,
    caDir: workspace.ca,
    browserDir: workspace.browser,
  });
  browser.errors.pipe(browser.errorTail).resume();
  const lines = jsonLines(browser.events.iterator({ destroyOnReturn: false }));
  const firstLine = await Promise.race([
    (async () => {
      for await (const line of lines) return line;
      return undefined;
    })(),
    browser.finished.then(() => undefined),
  ]);
  if (firstLine === undefined) {
    throw new Error(`the browser ended: ${browser.recentErrors()}`);
  }
  const address = await runtime.addressOn(name, made.run.name);
  if (address.kind !== 'found') throw new Error(address.dockerError);
  return {
    name,
    workspace,
    runtime,
    browser,
    network: made.run.name,
    firstLine,
    endpoint: `http://${address.address}:9222`,
    /** Another container of this test on the run network, removed by `end`. */
    owns: (container: string) => containers.push(container),
    async end() {
      await runtime.stop(name, 10);
      await browser.finished;
      const exit = await runtime.readExit(name);
      await docker(['rm', '--force', ...containers]);
      await networks.remove([made.run.name, made.outside.name]);
      return exit;
    },
  };
}

describe('the browser container, as a run starts it', () => {
  let workspace: RunWorkspace;
  let answer: { webdriver: unknown; userAgent: string };
  let stopped: Awaited<
    ReturnType<ReturnType<typeof createContainerRuntime>['readExit']>
  >;
  let firstLine: string;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    const run = await startRunBrowser('m7');
    workspace = run.workspace;
    firstLine = run.firstLine;
    run.owns(`${run.name}-client`);
    try {
      const out = await must('docker', [
        'run',
        '--rm',
        '--name',
        `${run.name}-client`,
        '--user',
        '10001:10001',
        '--network',
        run.network,
        '--env',
        `CDP=${run.endpoint}`,
        '--entrypoint',
        'node',
        BASE,
        '--input-type=module',
        '-e',
        CLIENT_SCRIPT,
      ]);
      answer = JSON.parse(out.split('\n').at(-1) ?? '{}') as typeof answer;
    } finally {
      stopped = await run.end();
    }
  }, 600_000);

  // Fails if someone drops the CDP proxy's listening line, or prints anything
  // on stdout before it: the runner starts the setup and the agent on it.
  it('says on its first line that CDP is up', () => {
    expect(JSON.parse(firstLine)).toMatchObject({
      type: 'listening',
      port: 9222,
    });
  });

  // M7. Fails if someone drops --disable-blink-features=AutomationControlled:
  // Chromium on --remote-debugging-pipe then sets navigator.webdriver, which
  // a product can read to treat the agent as a bot (runtime LLD section 25).
  it('keeps navigator.webdriver false over the pipe', () => {
    expect(answer.webdriver).toBe(false);
    expect(answer.userAgent).not.toContain('HeadlessChrome');
  });

  // Fails if someone stops logging a control command, or logs typed text
  // instead of its length.
  it('logs each control command, typed text as its length', async () => {
    const log = (
      await readFile(join(workspace.browser, 'cdp-commands.jsonl'), 'utf8')
    )
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            method: string;
            params: Record<string, unknown>;
          },
      );
    expect(log.map(({ method }) => method)).toEqual([
      'Target.createTarget',
      'Input.insertText',
    ]);
    expect(log[1]?.params).toEqual({ textLength: 14 });
    expect(JSON.stringify(log)).not.toContain('hunter2');
  });

  // Fails if someone stops ffmpeg with a kill rather than `q`, or the
  // recorder stops writing the page log: the record then has no video, or
  // no tab the agent opened.
  it('leaves a finished video and the page log, and exits 0 on a stop', async () => {
    expect(stopped).toMatchObject({ kind: 'exited', exitCode: 0 });
    expect(
      (await stat(join(workspace.browser, 'video.mp4'))).size,
    ).toBeGreaterThan(0);
    const pages = (
      await readFile(join(workspace.browser, 'pages.jsonl'), 'utf8')
    )
      .trim()
      .split('\n')
      .map(
        (line) => JSON.parse(line) as { event: string; screenshot?: number },
      );
    expect(pages.map(({ event }) => event)).toContain(
      'Target.attachedToTarget',
    );
  });
});

/**
 * Ledgerline's login page and the persona, stood in for by one small server
 * on the run network (labelled synthetic: it proves the sign-in's own steps
 * over CDP, not a product's page). The persona names the fields by their
 * accessible names, as the API's page call does from the same tree, and says
 * whether the page after the submit is the signed-in one. Every purpose it
 * was asked is printed on its stdout.
 */
const LOGIN_SERVER_SCRIPT = `
import { createServer } from 'node:http';
const page = (body) => '<!doctype html><html><head><title>Ledgerline</title></head><body>' + body + '</body></html>';
createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    if (request.url === '/hang') {
      // Never answered: a page that waits on it never fires its load event.
      return;
    }
    if (request.url === '/consent') {
      response.end(page('<p>Allow Agent to send email for you?</p><button onclick="location.href = \\'/approved\\'">Approve</button><button>Deny</button>'));
    } else if (request.url === '/approved') {
      response.end(page('<h1>Approved</h1>'));
    } else if (request.url === '/login-never-loads') {
      response.end(page('<img src="/hang">'));
    } else if (request.url === '/login-in-place') {
      response.end(page('<form onsubmit="event.preventDefault(); document.getElementById(\\'failed\\').textContent = \\'Incorrect password\\'"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button type="submit">Sign in</button></form><p id="failed" role="alert"></p>'));
    } else if (request.url === '/login' && request.method === 'GET') {
      response.end(page('<form method="post" action="/login"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button type="submit">Sign in</button></form>'));
    } else if (request.url === '/login') {
      const form = new URLSearchParams(body);
      const right = form.get('email') === 'priya@ledgerline.example.com' && form.get('password') === 'hunter2-ledgerline';
      response.writeHead(303, { location: right ? '/home' : '/login?failed' });
      response.end();
    } else if (request.url === '/dashboard') {
      // The saved signed-in page redirects: to the app with the session, to
      // the sign-in page without it.
      const signedIn = (request.headers.cookie ?? '').includes('session=s3ss10n-made-up');
      response.writeHead(302, { location: signedIn ? '/app' : '/login' });
      response.end();
    } else if (request.url === '/app') {
      // A single-page app: it loads empty and draws the account only once
      // its own API says who is signed in, a second later.
      response.end(page('<main id="app"></main><script>fetch("/whoami").then((r) => r.text()).then((who) => { document.getElementById("app").innerHTML = who === "priya" ? "<h1>Welcome back, Priya</h1>" : "<h1>Sign in</h1><label>Password <input type=password></label>"; });</script>'));
    } else if (request.url === '/dashboard-polling') {
      // The same dashboard, asking the server for news every 200 ms forever:
      // its network never goes quiet.
      response.end(page('<main id="app"></main><script>setInterval(() => fetch("/news"), 200); fetch("/whoami").then((r) => r.text()).then((who) => { document.getElementById("app").innerHTML = who === "priya" ? "<h1>Welcome back, Priya</h1>" : "<h1>Sign in</h1>"; });</script>'));
    } else if (request.url === '/dashboard-script') {
      // The saved page sends the browser on by script, as an app that
      // routes itself or hops to a sign-in provider does.
      response.end(page('<script>location.replace("/app")</script>'));
    } else if (request.url === '/news') {
      response.end('nothing new');
    } else if (request.url === '/whoami') {
      // Signed in only by the restored session cookie.
      const signedIn = (request.headers.cookie ?? '').includes('session=s3ss10n-made-up');
      setTimeout(() => response.end(signedIn ? 'priya' : 'nobody'), 1000);
    } else if (request.url === '/token-check') {
      console.log('token-check ' + (request.headers.authorization ?? 'none'));
      response.writeHead(request.headers.authorization === 'Bearer t0ken-still-good' ? 200 : request.headers.authorization === 'Bearer t0ken-down' ? 503 : 401);
      response.end();
    } else if (request.url === '/home') {
      response.end(page('<h1>Welcome back, Priya</h1>'));
    } else if (request.url === '/r/run-token/persona') {
      const asked = JSON.parse(body);
      console.log(asked.purpose);
      const named = (name) => asked.page.nodes.find((node) => node.name === name && node.role !== 'StaticText' && node.role !== 'LabelText')?.n;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(asked.purpose === 'login_fields'
        ? { login: named('Email'), password: named('Password'), submit: named('Sign in') }
        : asked.purpose === 'consent_button'
          ? { node: named('Approve') }
          : {
              state: asked.page.nodes.some((node) => String(node.name).includes('Welcome back'))
                ? 'signed_in'
                : new URL(asked.page.url).pathname === '/login' && new URL(asked.page.url).search === ''
                  ? 'signed_out'
                  : 'error',
            }));
    } else {
      response.writeHead(404);
      response.end();
    }
  });
}).listen(8080);
`;

/**
 * Playwright MCP, as an agent starts it, on the browser's endpoint: one MCP
 * session over stdio that navigates and prints the page snapshot it returns.
 */
const PLAYWRIGHT_MCP_SCRIPT = `
import { spawn } from 'node:child_process';
const mcp = spawn('playwright-mcp', ['--cdp-endpoint', process.env.CDP], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let buffer = '';
mcp.stdout.on('data', (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf('\\n'); end !== -1; end = buffer.indexOf('\\n')) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    waiting.get(message.id)?.(message);
  }
});
let id = 0;
const call = (method, params) => new Promise((answered) => {
  id += 1;
  waiting.set(id, answered);
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
});
await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'argus-test', version: '0' } });
mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\\n');
const answer = await call('tools/call', { name: 'browser_navigate', arguments: { url: process.env.URL } });
console.log(JSON.stringify(answer));
mcp.kill();
`;

/**
 * `chrome://policy`, read through the CDP proxy: each named policy's row as
 * the page shows it, its shadow roots included. One JSON object on stdout.
 */
const POLICY_SCRIPT = `
import { connectCdp } from '/usr/local/lib/argus/base/driver/cdp.ts';
const cdp = await connectCdp(process.env.CDP);
const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://policy' });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await new Promise((done) => setTimeout(done, 3000));
const text = \`(() => { const out = []; const walk = (n) => { if (n.shadowRoot) walk(n.shadowRoot); for (const c of n.childNodes) { if (c.nodeType === 3 && c.textContent.trim()) out.push(c.textContent.trim()); else walk(c); } }; walk(document.body); return out.join(' | '); })()\`;
const { result } = await cdp.send('Runtime.evaluate', { expression: text, returnByValue: true }, sessionId);
const rows = {};
for (const name of ['PasswordManagerEnabled', 'TranslateEnabled']) {
  const at = result.value.indexOf(name + ' | ');
  rows[name] = result.value.slice(at + name.length + 3).split(' | ')[0];
}
console.log(JSON.stringify(rows));
cdp.close();
`;

/**
 * The simulated user's two actions, as the driver does them, each followed
 * by the tab in use as the CDP proxy lists it; then an action on a browser
 * that cannot be reached. One JSON line per step on stdout.
 */
const ACTIONS_SCRIPT = `
import { performAction } from '/usr/local/lib/argus/base/driver/simulated-user.ts';
const inUse = async () => (await (await fetch(process.env.CDP + '/json/list')).json())[0].url;
const act = (action, cdpEndpoint) => performAction({ action, message: 'Done.', cdpEndpoint, personaBase: process.env.PERSONA });
console.log(await act({ kind: 'open_link', url: process.env.SITE + '/consent' }, process.env.CDP));
await new Promise((done) => setTimeout(done, 3000));
console.log(JSON.stringify({ inUse: await inUse() }));
console.log(await act({ kind: 'approve_consent' }, process.env.CDP));
await new Promise((done) => setTimeout(done, 3000));
console.log(JSON.stringify({ inUse: await inUse() }));
console.log(await act({ kind: 'open_link', url: process.env.SITE + '/consent' }, 'http://127.0.0.1:1'));
`;

/**
 * A page that changes its route six times at once, as a single-page app can:
 * six screenshots asked for faster than ffmpeg takes them, still waiting
 * when the stop arrives right after.
 */
const ROUTE_BURST_SCRIPT = `
import { connectCdp, nextEvent } from '/usr/local/lib/argus/base/driver/cdp.ts';
const cdp = await connectCdp(process.env.CDP);
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await cdp.send('Page.enable', {}, sessionId);
const loaded = nextEvent(cdp, ['Page.loadEventFired'], sessionId, { withinMs: 10000 });
await cdp.send('Page.navigate', { url: process.env.URL }, sessionId);
await loaded;
await cdp.send('Runtime.evaluate', { expression: 'for (let i = 1; i <= 6; i += 1) history.pushState({}, "", "#step-" + i)' }, sessionId);
cdp.close();
`;

type TestBrowser = Awaited<ReturnType<typeof startRunBrowser>>;

async function startLoginSite(run: TestBrowser) {
  const server = `${run.name}-ledgerline`;
  run.owns(server);
  await must('docker', [
    'run',
    '--detach',
    '--name',
    server,
    '--network',
    run.network,
    '--entrypoint',
    'node',
    BASE,
    '--input-type=module',
    '-e',
    LOGIN_SERVER_SCRIPT,
  ]);
  const found = await run.runtime.addressOn(server, run.network);
  if (found.kind !== 'found') throw new Error(found.dockerError);
  return `http://${found.address}:8080`;
}

function prepare(run: TestBrowser, proxyInput: string) {
  return docker([
    'run',
    '--rm',
    '--network',
    run.network,
    '--env',
    `ARGUS_PROXY=${proxyInput}`,
    '--entrypoint',
    'argus-setup',
    BASE,
    'prepare',
    run.endpoint,
  ]);
}

function signIn(
  run: TestBrowser,
  site: string,
  path: string,
  password: string,
) {
  const proxyInput = JSON.stringify({
    personaBaseUrl: `${site}/r/run-token`,
    productHosts: [],
    rules: [],
    seedRequests: [],
    stateReads: [],
    signIn: {
      url: `${site}${path}`,
      login: 'priya@ledgerline.example.com',
      password,
    },
  });
  return prepare(run, proxyInput);
}

async function restore(
  run: TestBrowser,
  site: string,
  session: string | undefined,
  tokenCheck: string | undefined,
  path: string,
) {
  const host = new URL(site).hostname;
  const proxyInput = JSON.stringify({
    personaBaseUrl: `${site}/r/run-token`,
    productHosts: [],
    rules: [],
    seedRequests: [],
    stateReads: [],
    ...(session === undefined
      ? {}
      : {
          browserState: {
            login: 'priya@ledgerline.example.com',
            signedInUrl: `${site}${path}`,
            cookies: [
              {
                name: 'session',
                value: session,
                domain: host,
                path: '/',
                expires: -1,
                httpOnly: true,
                secure: false,
                sameSite: 'Lax',
              },
            ],
            origins: [
              {
                origin: site,
                localStorage: [{ name: 'team', value: 'Ledgerline' }],
              },
            ],
          },
        }),
    ...(tokenCheck === undefined
      ? {}
      : {
          tokenCheck: {
            method: 'GET',
            url: `${site}/token-check`,
            headers: { authorization: `Bearer ${tokenCheck}` },
          },
        }),
  });
  const started = Date.now();
  const ran = await prepare(run, proxyInput);
  return { ...ran, ms: Date.now() - started };
}

async function isolatedPrepare<T>(
  label: string,
  scenario: (run: TestBrowser, site: string) => Promise<T>,
) {
  const run = await startRunBrowser(label);
  try {
    const site = await startLoginSite(run);
    const result = await scenario(run, site);
    const requests = await must('docker', ['logs', `${run.name}-ledgerline`]);
    return { result, requests, browserFolder: run.workspace.browser };
  } finally {
    await run.end();
  }
}

describe('the browser the setup signs in through and Playwright MCP drives', () => {
  const signIns: { code: number | null; stdout: string; stderr: string }[] = [];
  const restores: {
    code: number | null;
    stdout: string;
    stderr: string;
    /** How long the whole `prepare` took. */
    ms: number;
  }[] = [];
  let asked: string[];
  let mcpAnswer: string;
  let policies: Record<string, string>;
  let actions: Record<string, unknown>[];
  const browserFolders: string[] = [];
  let commands: string;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    const run = await startRunBrowser('sign-in');
    const server = `${run.name}-ledgerline`;
    try {
      const site = await startLoginSite(run);
      signIns.push(await signIn(run, site, '/login', 'hunter2-ledgerline'));
      signIns.push(await signIn(run, site, '/login', 'not-the-password'));

      // Each real deadline runs on its own browser and Ledgerline server.
      // Wait for every container's teardown even when one scenario fails.
      const deadlines = await Promise.allSettled([
        isolatedPrepare('in-place', (browser, url) =>
          signIn(browser, url, '/login-in-place', 'not-the-password'),
        ),
        isolatedPrepare('never-loads', (browser, url) =>
          signIn(browser, url, '/login-never-loads', 'hunter2-ledgerline'),
        ),
        isolatedPrepare('polling', (browser, url) =>
          restore(
            browser,
            url,
            's3ss10n-made-up',
            undefined,
            '/dashboard-polling',
          ),
        ),
      ] as const);
      const [inPlace, neverLoads, polling] = deadlines;
      if (inPlace.status === 'rejected') throw inPlace.reason;
      if (neverLoads.status === 'rejected') throw neverLoads.reason;
      if (polling.status === 'rejected') throw polling.reason;
      signIns.push(inPlace.value.result, neverLoads.value.result);
      const isolated = [inPlace.value, neverLoads.value, polling.value];
      browserFolders.push(...isolated.map((result) => result.browserFolder));
      for (const [session, tokenCheck] of [
        ['s3ss10n-made-up', undefined],
        ['s3ss10n-expired', undefined],
        [undefined, 't0ken-expired'],
        [undefined, 't0ken-down'],
      ] as const) {
        restores.push(
          await restore(run, site, session, tokenCheck, '/dashboard'),
        );
      }
      restores.push(
        polling.value.result,
        await restore(
          run,
          site,
          's3ss10n-made-up',
          undefined,
          '/dashboard-script',
        ),
      );
      mcpAnswer = await must('docker', [
        'run',
        '--rm',
        '--network',
        run.network,
        '--env',
        `CDP=${run.endpoint}`,
        '--env',
        `URL=${site}/home`,
        '--entrypoint',
        'node',
        BASE,
        '--input-type=module',
        '-e',
        PLAYWRIGHT_MCP_SCRIPT,
      ]);
      actions = (
        await must('docker', [
          'run',
          '--rm',
          '--network',
          run.network,
          '--env',
          `CDP=${run.endpoint}`,
          '--env',
          `SITE=${site}`,
          '--env',
          `PERSONA=${site}/r/run-token`,
          '--entrypoint',
          'node',
          BASE,
          '--input-type=module',
          '-e',
          ACTIONS_SCRIPT,
        ])
      )
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      policies = JSON.parse(
        (
          await must('docker', [
            'run',
            '--rm',
            '--network',
            run.network,
            '--env',
            `CDP=${run.endpoint}`,
            '--entrypoint',
            'node',
            BASE,
            '--input-type=module',
            '-e',
            POLICY_SCRIPT,
          ])
        )
          .split('\n')
          .at(-1) ?? '{}',
      ) as Record<string, string>;
      asked = [
        await must('docker', ['logs', server]),
        ...isolated.map((result) => result.requests),
      ].flatMap((log) => log.split('\n'));
      // Last, so its screenshots are still waiting when the stop arrives.
      await must('docker', [
        'run',
        '--rm',
        '--network',
        run.network,
        '--env',
        `CDP=${run.endpoint}`,
        '--env',
        `URL=${site}/home`,
        '--entrypoint',
        'node',
        BASE,
        '--input-type=module',
        '-e',
        ROUTE_BURST_SCRIPT,
      ]);
    } finally {
      await run.end();
    }
    browserFolders.push(run.workspace.browser);
    commands = (
      await Promise.all(
        browserFolders.map((folder) =>
          readFile(join(folder, 'cdp-commands.jsonl'), 'utf8'),
        ),
      )
    ).join('\n');
  }, 600_000);

  // Fails if someone breaks the sign-in's own steps -- the persona's numbers
  // mapped to the wrong nodes, the login typed into the password, the click
  // missing the submit -- or writes the password into setup.jsonl.
  it('signs the test account in, and never writes the password', () => {
    const [signedIn] = signIns;
    expect(signedIn?.code, signedIn?.stderr).toBe(0);
    const line = JSON.parse(signedIn?.stdout.trim() ?? '') as {
      step: string;
      state: string;
      page: string;
    };
    expect(line).toMatchObject({
      step: 'sign_in',
      login: 'priya@ledgerline.example.com',
      state: 'signed_in',
    });
    expect(new URL(line.page).pathname).toBe('/home');
    expect(signedIn?.stdout).not.toContain('hunter2');
    expect(asked.slice(0, 2)).toEqual(['login_fields', 'signed_in']);
    expect(commands).not.toContain('hunter2');
  });

  // Fails if someone exits 0, or anything but 4, when the persona says the
  // page after the submit is not signed in: the agent would start signed out.
  it('exits 4 when the account cannot sign in', () => {
    const wrong = signIns[1];
    expect(wrong?.code, wrong?.stderr).toBe(4);
    expect(JSON.parse(wrong?.stdout.trim() ?? '')).toMatchObject({
      step: 'sign_in',
      state: 'error',
    });
  });

  // Fails if someone takes away the bound on the wait for the page after the
  // submit: a login that shows its error in place would hold the run, and
  // its runner slot, in setup for good. Takes the 60 seconds of the bound.
  it('exits 4 when the login refuses the account in place', () => {
    const inPlace = signIns[2];
    expect(inPlace?.code, inPlace?.stderr).toBe(4);
    expect(JSON.parse(inPlace?.stdout.trim() ?? '')).toMatchObject({
      step: 'sign_in',
      state: 'error',
    });
  });

  // Fails if someone submits a form where a saved state is restored, skips
  // the persona's look at the signed-in page, asks it before the page has
  // drawn its account (an app that asks its API who is signed in after its
  // load event: measured on Larder Kitchen), or writes a cookie's value.
  it('starts signed in from a saved state, asking only whether the page is signed in', () => {
    const [restored] = restores;
    expect(restored?.code, restored?.stderr).toBe(0);
    const line = JSON.parse(restored?.stdout.trim() ?? '') as {
      page: string;
    };
    expect(line).toMatchObject({
      step: 'restore_state',
      login: 'priya@ledgerline.example.com',
      cookies: 1,
      origins: 1,
      state: 'signed_in',
    });
    expect(new URL(line.page).pathname).toBe('/app');
    expect(restored?.stdout).not.toContain('s3ss10n');
    // Only the three sign-ins that reached a login page asked for its
    // fields: the restores asked whether the page is signed in, nothing more.
    expect(asked.filter((each) => each === 'login_fields')).toHaveLength(3);
  });

  // Fails if someone makes a page that never goes quiet fail, or read as
  // stale: an app that polls or keeps a beacon going is asked about once
  // the page wait runs out. Takes the 60 seconds of that wait.
  it('asks about a signed-in page that never goes quiet once the page wait runs out', () => {
    const polling = restores[4];
    expect(polling?.code, polling?.stderr).toBe(0);
    expect(JSON.parse(polling?.stdout.trim() ?? '')).toMatchObject({
      step: 'restore_state',
      state: 'signed_in',
    });
  });

  // Fails if someone waits only on the navigation the restore started: a
  // saved page that moves on by script would be waited on until the page
  // wait runs out (60 seconds) instead of the page it moved to.
  it('waits on the page a saved page sends it to by script, not out the page wait', () => {
    const hop = restores[5];
    expect(hop?.code, hop?.stderr).toBe(0);
    const line = JSON.parse(hop?.stdout.trim() ?? '') as { page: string };
    expect(line).toMatchObject({ step: 'restore_state', state: 'signed_in' });
    expect(new URL(line.page).pathname).toBe('/app');
    expect(hop?.ms).toBeLessThan(30_000);
  });

  // Fails if someone exits 0 (the agent would start signed out and fail as
  // the product's fault) or 4 (nothing would be cleared or renewed) when the
  // saved state lands on the sign-in page.
  it('exits 5 when the saved state no longer signs in', () => {
    const stale = restores[1];
    expect(stale?.code, stale?.stderr).toBe(5);
    const line = JSON.parse(stale?.stdout.trim() ?? '') as { page: string };
    expect(line).toMatchObject({ step: 'restore_state', state: 'stale' });
    expect(new URL(line.page).pathname).toBe('/login');
  });

  // Fails if someone lets a refused token start the agent, or fails the run
  // on a product that answered the check with an outage: only a refusal
  // says the token no longer works.
  it("exits 5 on a refused token check, and goes on past a product's outage", () => {
    const [refused, down] = [restores[2], restores[3]];
    expect(refused?.code, refused?.stderr).toBe(5);
    expect(JSON.parse(refused?.stdout.trim() ?? '')).toMatchObject({
      step: 'token_check',
      method: 'GET',
      status: 401,
    });
    expect(down?.code, down?.stderr).toBe(0);
    expect(JSON.parse(down?.stdout.trim() ?? '')).toMatchObject({
      step: 'token_check',
      status: 503,
    });
    expect(refused?.stdout).not.toContain('t0ken');
  });

  // Fails if someone drops the navigation or the consent click, acts in a
  // tab other than the one Playwright MCP is driving, or lets a browser it
  // cannot reach throw instead of writing the line with why.
  it("does the simulated user's actions in the tab in use, and says when it cannot", () => {
    const [opened, afterOpen, approved, afterApprove, unreachable] = actions;
    expect(opened).toMatchObject({
      type: 'argus.simulated-user',
      action: 'open_link',
      message: 'Done.',
    });
    expect(opened).not.toHaveProperty('failed');
    expect(String(afterOpen?.inUse)).toMatch(/:8080\/consent$/);
    expect(approved).toMatchObject({
      type: 'argus.simulated-user',
      action: 'approve_consent',
      button: 'Approve',
    });
    expect(approved).not.toHaveProperty('failed');
    expect(String(afterApprove?.inUse)).toMatch(/:8080\/approved$/);
    expect(unreachable).toMatchObject({
      action: 'open_link',
      failed: expect.stringContaining('did not answer') as unknown,
    });
  });

  // Fails if someone closes Chromium before the recorder has taken the
  // screenshots still waiting at the stop: they would be named as not taken,
  // or photograph a screen without their page.
  it('takes every screenshot the pages name before the browser closes', async () => {
    for (const browserFolder of browserFolders) {
      const named = (await readFile(join(browserFolder, 'pages.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .flatMap((line) => {
          const { screenshot } = JSON.parse(line) as { screenshot?: number };
          return screenshot === undefined ? [] : [screenshot];
        });
      if (browserFolder === browserFolders.at(-1))
        expect(named.length).toBeGreaterThan(0);
      for (const n of named) {
        expect(
          (await stat(join(browserFolder, 'screenshots', `${String(n)}.png`)))
            .size,
        ).toBeGreaterThan(0);
      }
      await expect(
        stat(join(browserFolder, 'recording-errors.log')),
      ).rejects.toThrow('ENOENT');
    }
  });

  // Fails if someone moves the policy where Chrome for Testing does not read
  // it, or leaves its directory unreadable: the save-password and translate
  // prompts would then sit over the page the agent reads.
  it("applies Chromium's managed policy", () => {
    expect(policies).toEqual({
      PasswordManagerEnabled: 'false',
      TranslateEnabled: 'false',
    });
  });

  // Fails if someone takes away the bound on the wait for the login page's
  // own load: a page that never finishes loading would hold the run in
  // setup for good. Takes the 60 seconds of the bound.
  it('exits 4 when the login page never loads', () => {
    const neverLoads = signIns[3];
    expect(neverLoads?.code, neverLoads?.stderr).toBe(4);
    expect(JSON.parse(neverLoads?.stdout.trim() ?? '')).toMatchObject({
      step: 'sign_in',
      state: 'error',
      reason: 'the sign-in page did not load',
    });
  });

  // Fails if someone breaks the CDP proxy's routing for a second client:
  // Playwright attaches to every target over its own session, and an answer
  // or event sent to the wrong client leaves it waiting.
  it('lets Playwright MCP drive the browser through the CDP proxy', () => {
    // Playwright MCP 0.0.84 writes the snapshot to a file of its own and
    // answers with the page it reached.
    expect(mcpAnswer).toContain('- Page URL: http://');
    expect(mcpAnswer).toContain(':8080/home\\n- Page Title: Ledgerline');
  });
});

describe('a browser part that ends under the run', () => {
  let exit: Awaited<
    ReturnType<Awaited<ReturnType<typeof startRunBrowser>>['end']>
  >;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    const run = await startRunBrowser('recorder-ends');
    await must('docker', ['exec', run.name, 'pkill', '-f', 'recorder.ts']);
    // A browser that runs on is stopped by `end`, and then exits 0.
    await Promise.race([run.browser.finished, delay(60_000)]);
    exit = await run.end();
  }, 600_000);

  // Fails if someone stops watching the recorder: the browser would run on
  // with no page log, and a stop would call its part complete.
  it('ends the browser container when the recorder ends', () => {
    expect(exit).toMatchObject({ kind: 'exited', exitCode: 1 });
  });
});

/** One page load in a new tab: the recorder takes a screenshot after it. */
const LOAD_SCRIPT = `
import { connectCdp } from '/usr/local/lib/argus/base/driver/cdp.ts';
const cdp = await connectCdp(process.env.CDP);
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
await cdp.send('Page.navigate', { url: 'data:text/html,<h1>Mailer</h1>' }, sessionId);
await new Promise((done) => setTimeout(done, 2000));
cdp.close();
`;

describe('a screenshot the recorder cannot take', () => {
  let errors: string;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    // A file already where the first screenshot goes: ffmpeg leaves it as it
    // was and still exits 0, as no image was taken.
    const run = await startRunBrowser('screenshot-fails', async (workspace) => {
      await mkdir(join(workspace.browser, 'screenshots'), { recursive: true });
      await writeFile(join(workspace.browser, 'screenshots', '1.png'), '');
      await chmod(join(workspace.browser, 'screenshots'), 0o777);
    });
    run.owns(`${run.name}-client`);
    try {
      await must('docker', [
        'run',
        '--rm',
        '--name',
        `${run.name}-client`,
        '--network',
        run.network,
        '--env',
        `CDP=${run.endpoint}`,
        '--entrypoint',
        'node',
        BASE,
        '--input-type=module',
        '-e',
        LOAD_SCRIPT,
      ]);
      // The capture runs after the page's load, one at a time.
      await delay(3_000);
    } finally {
      await run.end();
    }
    errors = await readFile(
      join(run.workspace.browser, 'recording-errors.log'),
      'utf8',
    );
  }, 600_000);

  // Fails if someone stops writing a failed capture to recording-errors.log:
  // the runner would call the browser part complete with the image missing.
  it('names it in recording-errors.log', () => {
    expect(errors).toMatch(/^screenshot 1: no image was written/);
  });
});
