import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { removeRunFolder } from './support/run-folders.js';
import {
  missingDiscoveryBuilds,
  prebuiltImage,
} from './support/prebuilt-image.js';

/**
 * The whole brand discovery recorder (`images/discovery/attempt-recorder.ts`)
 * in the discovery image, as a sandbox runs it: the proxy, the browser, a
 * restored signed-in state, the agent with its tools, the browser state sent
 * back, the masked record uploaded and the report sent. Three things in the
 * container stand in for what is outside a sandbox: a small site (as in
 * `restore-state.integration.test.ts`), the API's attempt routes on
 * 127.0.0.1, which keep every request and every uploaded file in a folder
 * the test reads, and a scripted `claude` first on the PATH, which calls the
 * attempt's tools over MCP as Claude Code would and prints what each one
 * answered. No model is called.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

const OWNED = 'argus-test-runner';
const PACKAGE_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PACKAGE_ROOT, '..', '..', '..');
const BASE = `${OWNED}/run-base:test`;
const BROWSER = `${OWNED}/run-browser:test`;
const DISCOVERY = `${OWNED}/run-discovery:test`;

const ATTEMPT_ID = '6f0d6a52-3b1e-4c7a-9d2f-2a8e5b9c1d40';
const SURFACE_ENTITY_ID = '0b6f1c3e-5d2a-4c8e-9f1a-7e3d2c1b0a99';
const SAVED_SECRET = 'pa55-made-up-for-mailer';

const SITE = `
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
createServer((req, res) => {
  appendFileSync('/tmp/site.log', req.method + ' ' + req.url + '\\n');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  // A product page larger than I1 Run 0's mailer.test homepage (about 219 KB).
  if (req.url === '/large')
    res.end('<!doctype html><title>Large</title>' + '<p>Send email with code.</p>'.repeat(12_000));
  else res.end('<!doctype html><title>Site</title><p>' + req.url + '</p>');
}).listen(8090, '127.0.0.1');
`;

/** The API's attempt routes, keeping what each request carried. */
const API = `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
const OUT = '/out';
let mailCalls = 0;
createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const path = new URL(req.url, 'http://api').pathname.replace(/^\\/internal\\/brand-attempts\\/${ATTEMPT_ID}/, '');
  let answer = '{}';
  if (path.startsWith('/record/')) {
    const file = join(OUT, 'record', decodeURIComponent(path.slice('/record/'.length)));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  } else if (path === '/credentials')
    answer = JSON.stringify({ saved: true, surfaceEntityId: '${SURFACE_ENTITY_ID}' });
  else if (path === '/mail') {
    mailCalls += 1;
    answer = JSON.stringify({
      messages: mailCalls === 1
        ? [{ id: 'msg-code', received: new Date(Date.now() + 1000).toISOString(), from: 'team@site.test', subject: 'Your code', text: 'Your code is 482913' }]
        : [],
    });
  }
  appendFileSync(join(OUT, 'api.jsonl'), JSON.stringify({
    method: req.method,
    path,
    body: path.startsWith('/record/') ? null : body.toString(),
    answer,
  }) + '\\n');
  res.setHeader('content-type', 'application/json');
  res.end(answer);
}).listen(8070, '127.0.0.1');
`;

/**
 * Claude Code, scripted: answers --version, starts the agentrail server from
 * --mcp-config, and plays the scenario named by its prompt.
 */
const SCRIPTED_CLAUDE = `
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { jsonLines } from '/usr/local/lib/argus/node_modules/@agentrail/contracts/dist/json-lines.js';
import { setTimeout as delay } from 'node:timers/promises';
import { connectCdp } from '/usr/local/lib/argus/base/driver/cdp.ts';

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  console.log('9.9.9 (Claude Code, scripted)');
  process.exit(0);
}
const arg = (name) => argv[argv.indexOf(name) + 1];
const say = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
// stream line 1: what every step below cites.
say({ type: 'system', subtype: 'init' });

const agentrail = JSON.parse(readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.agentrail;
const server = spawn(agentrail.command, agentrail.args, {
  env: { ...process.env, ...agentrail.env },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const waiting = new Map();
let next = 1;
void (async () => {
 for await (const line of jsonLines(server.stdout)) {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message.result);
 }
})();
const rpc = (method, params) =>
  new Promise((done) => {
    const id = next++;
    waiting.set(id, done);
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
  });
const call = async (name, args) => {
  const answer = await rpc('tools/call', { name, arguments: args });
  say({ type: 'scripted.tool', name, args, answer });
  return answer;
};
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'scripted', version: '0' } });
// Line 1 is on disk before a report cites it.
await delay(500);

const step = { action: 'opened the app', where: 'http://site.test:8090/', saw: 'the app', event: { file: 'stream', seq: 1 } };
const gettingIn = (result, signedInPage) => ({
  result,
  mode: result === 'done' ? 'signed_in' : null,
  stoppedReason: result === 'stopped' ? 'other' : null,
  notMadeReason: null,
  stoppedBy: result === 'stopped' ? 'The site said no' : null,
  // A done cites the page it is signed in on (the browser's state is kept
  // only for a sign-in the browser shows).
  signedIn: result === 'done' ? { surface: 'web_app', url: signedInPage.url, event: { file: 'pages', seq: signedInPage.seq } } : null,
  signUpUrl: null,
  signInUrl: null,
  method: result === 'done' ? 'password' : null,
  steps: [step],
  leftBehind: [],
  waitUntil: null,
});
await call('save_credential', {
  kind: 'login',
  surface: { kind: 'web_app', url: 'http://site.test:8090/' },
  login: 'tester@mailer.example',
  secret: '${SAVED_SECRET}',
  signInUrl: 'http://site.test:8090/login',
});

if (arg('--print') === 'scenario: done') {
  // Through the shell's listener (http_proxy) and the browser's; a large
  // page first, which must not hold up the requests behind it.
  for (const path of ['/large', '/agent-shell'])
    spawnSync('curl', ['--silent', '--show-error', '--max-time', '20', '--output', '/dev/null', 'http://site.test:8090' + path], { stdio: 'inherit' });
  // Claude Code's own telemetry, which it sends through the shell's proxy
  // unless its documented switch is set.
  if (!process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC)
    spawnSync('curl', ['--silent', '--max-time', '20', '--output', '/dev/null', 'http://site.test:8090/claude-code-telemetry'], { stdio: 'inherit' });
  const cdp = await connectCdp('http://127.0.0.1:9222');
  await cdp.send('Target.createTarget', { url: 'http://site.test:8090/agent-browser' });
  cdp.close();
  await delay(1500);
  await call('read_mail', {});
  await call('read_mail', {});
  // The page it opened, as its record lists it.
  const opened = readFileSync('/browser/pages.jsonl', 'utf8').trim().split('\\n')
    .map((line) => JSON.parse(line))
    .filter((line) => typeof line.url === 'string' && line.url.endsWith('/agent-browser'))
    .at(-1);
  const signedInPage = { url: opened.url, seq: opened.seq };
  await call('report', { ...gettingIn('done', signedInPage), steps: [{ ...step, event: { file: 'stream', seq: 999 } }] });
  await call('report', gettingIn('done', signedInPage));
  say({ type: 'result', subtype: 'success', total_cost_usd: 0.25 });
  process.exit(0);
}

if (arg('--print') === 'scenario: proxy freezes') {
  // The proxy stops answering and is still there: the recorder's stop
  // cannot end it before its grace.
  await call('report', gettingIn('stopped'));
  for (const pid of readdirSync('/proc').filter((name) => /^\\d+$/.test(name)))
    if (readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('mitmdump'))
      process.kill(Number(pid), 'SIGSTOP');
  say({ type: 'result', subtype: 'success', total_cost_usd: 0.25 });
  process.exit(0);
}

// scenario: proxy dies. An accepted report that is not done, then the proxy
// goes; the recorder must stop this process.
await call('report', gettingIn('stopped'));
for (const pid of readdirSync('/proc').filter((name) => /^\\d+$/.test(name)))
  if (readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('mitmdump'))
    process.kill(Number(pid), 'SIGKILL');
await delay(120_000);
say({ type: 'result', subtype: 'success', total_cost_usd: 0.25 });
process.exit(0);
`;

const SCRIPT = `
set -e
node /t/site.mjs &
node /t/api.mjs &
for i in $(seq 1 100); do (echo > /dev/tcp/127.0.0.1/8070) 2>/dev/null && break; sleep 0.1; done
cp "$ATTEMPT" /run/argus/attempt.json
PATH=/t/bin:$PATH node /usr/local/lib/argus/discovery/attempt-recorder.ts
cp /tmp/site.log /out/site.log
`;

type Scenario = 'done' | 'proxy dies' | 'proxy freezes';

function attemptInput(scenario: Scenario): Record<string, unknown> {
  return {
    attemptId: ATTEMPT_ID,
    kind: 'getting_in',
    apiOrigin: 'http://127.0.0.1:8070',
    prompt: `scenario: ${scenario}`,
    model: 'claude-sonnet-5-5',
    modelHost: 'api.anthropic.com',
    maxTurns: 40,
    timeBudgetMs: 600_000,
    browser: true,
    productHosts: ['site.test'],
    tools: ['report', 'save_credential', 'read_mail'],
    secrets: [],
    browserState: {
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
      origins: [],
    },
    saveBrowserState: true,
    environment: {},
    mcpServers: [],
    mailWaitMs: 1,
    literalFields: [],
  };
}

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
  const tokens = join(REPO_ROOT, 'agentrail', 'packages', 'simulation-tokens');
  const readinessContracts = join(
    REPO_ROOT,
    'agentrail',
    'packages',
    'readiness-contracts',
  );
  const contracts = join(REPO_ROOT, 'agentrail', 'packages', 'contracts');
  // In dependency order: contracts re-exports readiness-contracts.
  for (const pkg of missingDiscoveryBuilds(
    tokens,
    readinessContracts,
    contracts,
  )) {
    await must('pnpm', ['--dir', pkg, 'run', 'build']);
  }
  await prebuiltImage('base', BASE);
  await prebuiltImage('browser', BROWSER);
  await must('docker', [
    'build',
    '--build-arg',
    `BROWSER_IMAGE=${BROWSER}`,
    '--build-context',
    `record=${join(PACKAGE_ROOT, 'src', 'record')}`,
    '--build-context',
    `simulation-tokens=${tokens}`,
    '--build-context',
    `readiness-contracts=${readinessContracts}`,
    '--build-context',
    `contracts=${contracts}`,
    '--tag',
    DISCOVERY,
    join(PACKAGE_ROOT, 'images', 'discovery'),
  ]);
  work = await mkdtemp(join(tmpdir(), 'argus-attempt-recorder-'));
  await writeFile(join(work, 'site.mjs'), SITE);
  await writeFile(join(work, 'api.mjs'), API);
  await writeFile(join(work, 'claude.mjs'), SCRIPTED_CLAUDE);
  await mkdir(join(work, 'bin'));
  await writeFile(
    join(work, 'bin', 'claude'),
    '#!/bin/sh\nexec node /t/claude.mjs "$@"\n',
    { mode: 0o755 },
  );
  await chmod(work, 0o755);
}, 1_800_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  // The recorder writes the record as the agent's uid, which this test's
  // own user may not delete on Linux.
  await removeRunFolder(work, BASE);
});

interface ApiRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string | null;
  readonly answer: string;
}

interface NetworkLine {
  readonly phase: string;
  /** Absent when the line was not JSON and is kept as `raw` text. */
  readonly raw?: string;
  readonly event?: {
    readonly type: string;
    readonly client?: string;
    readonly request?: { readonly url: string };
  };
}

/** Runs one attempt; answers what the API was sent and the record it took. */
async function attempt(scenario: Scenario): Promise<{
  readonly requests: ApiRequest[];
  readonly report: Record<string, unknown>;
  readonly record: (name: string) => Promise<string>;
}> {
  const out = await mkdtemp(join(work, 'out-'));
  await chmod(out, 0o777);
  const input = join(work, `attempt-${scenario.replace(' ', '-')}.json`);
  await writeFile(input, JSON.stringify(attemptInput(scenario)), {
    mode: 0o644,
  });
  await must('docker', [
    'run',
    '--rm',
    '--add-host',
    'site.test:127.0.0.1',
    '-v',
    `${work}:/t:ro`,
    '-e',
    `ATTEMPT=/t/${basename(input)}`,
    '-v',
    `${out}:/out`,
    DISCOVERY,
    'bash',
    '-c',
    SCRIPT,
  ]);
  const requests = (await readFile(join(out, 'api.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as ApiRequest);
  const sent = requests.find((request) => request.path === '/report');
  return {
    requests,
    report: JSON.parse(sent?.body ?? 'null') as Record<string, unknown>,
    record: (name) => readFile(join(out, 'record', name), 'utf8'),
  };
}

describe('the brand discovery recorder, whole, in the discovery image', () => {
  it('records each listener and phase, keeps the mail clock, and sends the signed-in state after the done report it accepted', async () => {
    const { requests, report, record } = await attempt('done');

    // The record's network lines: the restore before the agent, from the
    // browser's listener; the agent's shell and browser requests, each
    // marked by the listener it came through.
    const lines = (await record('network.jsonl'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as NetworkLine);
    // Every line whole: none cut off and kept as text.
    expect(lines.filter((line) => line.raw !== undefined)).toEqual([]);
    const network = lines.filter((line) => line.event?.type === 'exchange');
    const exchange = (path: string) =>
      network.find((line) => line.event?.request?.url.endsWith(path));
    expect(exchange('/whoami')).toMatchObject({
      phase: 'setup',
      event: { client: 'browser' },
    });
    expect(exchange('/agent-browser')).toMatchObject({
      phase: 'agent',
      event: { client: 'browser' },
    });
    // The large page, and the request behind it, while the agent ran.
    expect(exchange('/large')?.phase).toBe('agent');
    expect(exchange('/agent-shell')?.phase).toBe('agent');
    expect(exchange('/agent-shell')?.event?.client).not.toBe('browser');
    // The agent's own harness sends nothing of its own into the record.
    expect(exchange('/claude-code-telemetry')).toBeUndefined();

    // "Read my mail": first with no time (the API reads from the
    // attempt's own window), then since the newest mail it was given, with
    // the ids handed over.
    const mail = requests.filter((request) => request.path === '/mail');
    const firstMail = JSON.parse(mail[0]?.answer ?? '') as {
      messages: { received: string }[];
    };
    expect(
      mail.map((request) => JSON.parse(request.body ?? '') as unknown),
    ).toEqual([
      { seen: [] },
      { after: firstMail.messages[0]?.received, seen: ['msg-code'] },
    ]);

    // The first report cited a line not in the record and was refused; the
    // second was taken, and only then was the state read and sent.
    const stream = await record('stream.jsonl');
    const answers = stream
      .trim()
      .split('\n')
      .map(
        (line) =>
          (JSON.parse(line) as { event?: Record<string, unknown> }).event,
      )
      .filter((event) => event?.name === 'report')
      .map((event) => (event?.answer as { isError: boolean }).isError);
    expect(answers).toEqual([true, false]);
    const put = requests.filter((request) => request.path === '/browser-state');
    expect(put).toHaveLength(1);
    expect(JSON.parse(put[0]?.body ?? '')).toMatchObject({
      surfaceEntityId: SURFACE_ENTITY_ID,
      cookies: [{ name: 'session', value: 's3ss10n-made-up' }],
    });
    expect(report).toMatchObject({
      ended: {
        by: 'agent',
        exitCode: 0,
        costUsd: 0.25,
        agentVersion: '9.9.9 (Claude Code, scripted)',
      },
      recordParts: {
        stream: { state: 'complete' },
        network: { state: 'complete' },
        setup: { state: 'complete' },
        browser: { state: 'complete' },
      },
      saved: [{ surfaceEntityId: SURFACE_ENTITY_ID, kind: 'login' }],
      agent: { result: 'done', mode: 'signed_in' },
    });
    // The saved secret, printed in the agent's stream, is not stored.
    expect(stream).toContain('scripted.tool');
    expect(stream).not.toContain(SAVED_SECRET);
  }, 600_000);

  it('reports the network part incomplete when the proxy had to be killed at the end of its grace', async () => {
    const { report } = await attempt('proxy freezes');

    expect(report).toMatchObject({
      recordParts: {
        network: {
          state: 'incomplete',
          note: expect.stringContaining('killed') as string,
        },
      },
    });
  }, 600_000);

  it('stops the agent when the proxy dies, ends it interrupted, and sends no state for a report that is not done', async () => {
    const { requests, report } = await attempt('proxy dies');

    expect(report).toMatchObject({
      ended: { by: 'interrupted' },
      recordParts: {
        network: {
          state: 'incomplete',
          note: expect.stringContaining(
            'the proxy stopped by itself',
          ) as string,
        },
      },
      agent: { result: 'stopped' },
    });
    expect(requests.map((request) => request.path)).not.toContain(
      '/browser-state',
    );
  }, 600_000);
});
