import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  INSPECTION_REDIRECT_URI,
  type SimulationPersonaPage,
  type SimulationPersonaPageAnswer,
} from '@agentrail/contracts';

import {
  createContainerRuntime,
  type ContainerRuntime,
} from '../src/container/agent-container.js';
import { createBrowserSignIn } from '../src/inspect/browser-sign-in.js';
import {
  runnerDockerCli,
  type RunnerDockerCli,
} from './support/runner-docker-cli.js';
import { prebuiltImage } from './support/prebuilt-image.js';

/**
 * A connector inspection's browser sign-in (runtime LLD 26) against a real
 * Docker daemon: the browser image started as the inspection starts it, on
 * the outside network it makes, trusting the inert CA it writes, driven over
 * CDP from this process through a local OAuth server's login and consent
 * pages, until the authorization server's redirect to the loopback callback
 * is caught. Only the persona is a stand-in: it reads the real pages the
 * browser shows and names their nodes, as the API's persona would.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

const OWNED = 'argus-test-runner';
const BASE = `${OWNED}/run-base:test`;
const BROWSER = `${OWNED}/run-browser:test`;
const SUFFIX = `${String(process.pid)}-${randomUUID().slice(0, 8)}`;
const AUTH = `${OWNED}-inspect-auth-${SUFFIX}`;
const RELAY = `${OWNED}-inspect-relay-${SUFFIX}`;
/** The authorization server's name on the inspection's outside network. */
const AUTH_HOST = 'auth.fixture.test';

const LOGIN = 'tester@example.test';
const PASSWORD = 'correct horse battery';
const STATE = 'state-7f3a';
const CODE = 'code-91bd';

/**
 * The authorization server: a login form, then a consent page, then the
 * redirect to the client's callback with a code. Each request is one JSON
 * line on stdout, read back with `docker logs`.
 */
const AUTH_SERVER = `
const http = require('node:http');
const page = (body) => '<!doctype html><html><head><title>Fixture sign-in</title></head><body>' + body + '</body></html>';
const hidden = (q) => '<input type="hidden" name="state" value="' + q.get('state') + '"><input type="hidden" name="redirect_uri" value="' + q.get('redirect_uri') + '">';
http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://${AUTH_HOST}');
    const form = new URLSearchParams(raw);
    console.log(JSON.stringify({ method: req.method, path: url.pathname, form: Object.fromEntries(form) }));
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/authorize') {
      res.end(page('<h1>Sign in</h1><form method="post" action="/login">' + hidden(url.searchParams) +
        '<label for="email">Email</label><input id="email" name="username" type="email">' +
        '<label for="password">Password</label><input id="password" name="password" type="password">' +
        '<button type="submit">Sign in</button></form>'));
    } else if (req.method === 'POST' && url.pathname === '/login') {
      if (form.get('username') !== ${JSON.stringify(LOGIN)} || form.get('password') !== ${JSON.stringify(PASSWORD)}) {
        res.end(page('<h1>Wrong email or password</h1>'));
        return;
      }
      res.end(page('<h1>Allow access</h1><p>Signed in as ' + form.get('username') + '.</p><form method="post" action="/consent">' + hidden(form) +
        '<button type="submit" name="decision" value="deny">Deny</button>' +
        '<button type="submit" name="decision" value="allow">Allow</button></form>'));
    } else if (req.method === 'POST' && url.pathname === '/consent' && form.get('decision') === 'allow') {
      res.statusCode = 302;
      res.setHeader('location', form.get('redirect_uri') + '?code=${CODE}&state=' + encodeURIComponent(form.get('state')));
      res.end();
    } else {
      res.statusCode = 404;
      res.end(page('<h1>Not found</h1>'));
    }
  });
}).listen(8080, '0.0.0.0', () => console.log(JSON.stringify({ listening: true })));
`;

/**
 * A Mac cannot route to a container's own address, which the runner, on
 * Linux, connects to directly. There, and only there, this relay on the
 * inspection's network publishes the browser's CDP port on the loopback
 * address. CI is Linux and connects as the runner does.
 */
const relayScript = (browser: string) => `
const net = require('node:net');
net.createServer((client) => {
  const upstream = net.connect(9222, ${JSON.stringify(browser)});
  client.pipe(upstream).pipe(client);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
}).listen(9222, '0.0.0.0', () => console.log('listening'));
`;
const ROUTES_TO_CONTAINERS = process.platform === 'linux';

interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function docker(argv: readonly string[]): Promise<Ran> {
  return new Promise((done, fail) => {
    const child = spawn('docker', [...argv], {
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

async function must(argv: readonly string[]): Promise<string> {
  const ran = await docker(argv);
  if (ran.code !== 0)
    throw new Error(`docker ${argv.join(' ')} failed:\n${ran.stderr}`);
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

/** Waits for a container's first stdout line that `matches`. */
async function untilLogged(container: string, matches: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const logs = await docker(['logs', container]);
    if (logs.stdout.includes(matches)) return;
    await delay(100);
  }
  throw new Error(
    `${container} never printed ${matches}: ${(await docker(['logs', container])).stderr}`,
  );
}

interface AuthRequest {
  readonly method: string;
  readonly path: string;
  readonly form: Readonly<Record<string, string>>;
}

/**
 * The authorization server's requests, in order, without the favicon the
 * browser asks for by itself.
 */
async function authRequests(): Promise<readonly AuthRequest[]> {
  const logs = await must(['logs', AUTH]);
  return logs
    .split('\n')
    .map((line) => JSON.parse(line) as AuthRequest | { listening: true })
    .filter((line): line is AuthRequest => !('listening' in line))
    .filter((line) => line.path !== '/favicon.ico');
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
  await must([
    'run',
    '--detach',
    '--name',
    AUTH,
    '--entrypoint',
    'node',
    BASE,
    '-e',
    AUTH_SERVER,
  ]);
  await untilLogged(AUTH, '"listening":true');
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await docker(['rm', '--force', AUTH, RELAY]);
  await client.dispose();
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});

/**
 * The runtime the runner builds, with the test's own work around it: the
 * authorization server joins the network the inspection makes, under
 * {@link AUTH_HOST}, and leaves it before the inspection removes it.
 */
function inspectionRuntime(): ContainerRuntime {
  const real = createContainerRuntime(
    client.binary,
    { command: () => undefined, problem: () => undefined },
    'test-runner@http://127.0.0.1:3001',
  );
  return {
    ...real,
    createOutsideNetwork: async (name) => {
      const made = await real.createOutsideNetwork(name);
      if (made.kind === 'created')
        await must([
          'network',
          'connect',
          '--alias',
          AUTH_HOST,
          made.network,
          AUTH,
        ]);
      return made;
    },
    addressOn: async (name, network) => {
      const found = await real.addressOn(name, network);
      if (ROUTES_TO_CONTAINERS || found.kind === 'failed') return found;
      await must([
        'run',
        '--detach',
        '--name',
        RELAY,
        '--network',
        network,
        '--publish',
        '127.0.0.1:9222:9222',
        '--entrypoint',
        'node',
        BASE,
        '-e',
        relayScript(found.address),
      ]);
      await untilLogged(RELAY, 'listening');
      return { kind: 'found', address: '127.0.0.1' };
    },
    stop: async (name, graceSeconds) => {
      await real.stop(name, graceSeconds);
      // The browser writes its folder as uid 10001. The deployed runner is
      // root and removes it; this test's user on Linux may not, so the
      // folder is opened up as root, and the sign-in still removes it.
      await must([
        'run',
        '--rm',
        '--user',
        '0:0',
        '--entrypoint',
        'chmod',
        '--mount',
        `type=bind,source=${currentRoot},target=/run-root`,
        BASE,
        '-R',
        'a+rwX',
        '/run-root',
      ]);
    },
    removeNetworks: async (names) => {
      await docker(['rm', '--force', RELAY]);
      for (const name of names)
        await must(['network', 'disconnect', '--force', name, AUTH]);
      await real.removeNetworks(names);
    },
  };
}
let currentRoot = '';

describe('an inspection browser sign-in', () => {
  // Fails if someone breaks the inert CA the browser trusts before it starts,
  // puts the browser on a network the authorization server is not on, or
  // breaks reading, typing into or clicking a page over CDP: the browser then
  // never comes up, never reaches the login page, or never sends the
  // credentials and consent that earn the redirect.
  it('signs in and consents in the real browser, and keeps nothing', async () => {
    const runRoot = await mkdtemp(join(tmpdir(), 'argus-inspect-sign-in-'));
    roots.push(runRoot);
    const inspectionId = randomUUID();
    currentRoot = join(runRoot, `inspection-${inspectionId}`);
    const asked: SimulationPersonaPage[] = [];
    const nodeNamed = (
      page: SimulationPersonaPage,
      role: string,
      name: string,
    ): number => {
      const node = page.page.nodes.find(
        (each) => each.role === role && each.name === name,
      );
      if (node === undefined)
        throw new Error(
          `the ${page.purpose} page has no ${role} "${name}": ${JSON.stringify(page.page)}`,
        );
      return node.n;
    };
    const persona = (
      _inspection: string,
      page: SimulationPersonaPage,
    ): Promise<SimulationPersonaPageAnswer> => {
      asked.push(page);
      switch (page.purpose) {
        case 'login_fields':
          return Promise.resolve({
            login: nodeNamed(page, 'textbox', 'Email'),
            password: nodeNamed(page, 'textbox', 'Password'),
            submit: nodeNamed(page, 'button', 'Sign in'),
          });
        case 'signed_in':
          nodeNamed(page, 'heading', 'Allow access');
          return Promise.resolve({ state: 'signed_in' });
        case 'consent_button':
          return Promise.resolve({ node: nodeNamed(page, 'button', 'Allow') });
      }
    };
    const signIn = createBrowserSignIn({
      container: inspectionRuntime(),
      browserImage: BROWSER,
      runRoot,
      stopGraceSeconds: 10,
      persona,
    });
    const authorizationUrl = new URL(`http://${AUTH_HOST}:8080/authorize`);
    authorizationUrl.search = new URLSearchParams({
      response_type: 'code',
      client_id: 'argus-inspection',
      redirect_uri: INSPECTION_REDIRECT_URI,
      state: STATE,
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
    }).toString();

    const result = await signIn(
      { inspectionId, authorizationUrl, login: LOGIN, password: PASSWORD },
      AbortSignal.timeout(170_000),
    );

    // The redirect, caught before it was sent, carries the server's code.
    expect(result.kind).toBe('redirected');
    const redirected = new URL(
      result.kind === 'redirected' ? result.url : 'about:blank',
    );
    expect(`${redirected.origin}${redirected.pathname}`).toBe(
      INSPECTION_REDIRECT_URI,
    );
    expect(Object.fromEntries(redirected.searchParams)).toEqual({
      code: CODE,
      state: STATE,
    });
    // The browser read the real pages, and typed what the persona named.
    expect(asked.map((page) => page.purpose)).toEqual([
      'login_fields',
      'signed_in',
      'consent_button',
    ]);
    expect(asked[0]?.page.url).toContain(`http://${AUTH_HOST}:8080/authorize`);
    expect(
      (await authRequests()).map(({ method, path, form }) => ({
        method,
        path,
        username: form.username,
        password: form.password,
        decision: form.decision,
      })),
    ).toEqual([
      {
        method: 'GET',
        path: '/authorize',
        username: undefined,
        password: undefined,
        decision: undefined,
      },
      {
        method: 'POST',
        path: '/login',
        username: LOGIN,
        password: PASSWORD,
        decision: undefined,
      },
      {
        method: 'POST',
        path: '/consent',
        username: undefined,
        password: undefined,
        decision: 'allow',
      },
    ]);
    // Nothing kept: the browser's recording and screenshots, its container
    // and its network are gone.
    expect(await readdir(runRoot)).toEqual([]);
    expect(
      await must([
        'ps',
        '--all',
        '--quiet',
        '--filter',
        `name=argus-inspect-${inspectionId}`,
      ]),
    ).toBe('');
    expect(
      await must([
        'network',
        'ls',
        '--quiet',
        '--filter',
        `name=argus-inspect-${inspectionId}`,
      ]),
    ).toBe('');
  }, 180_000);
});
