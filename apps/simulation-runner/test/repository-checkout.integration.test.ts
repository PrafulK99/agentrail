import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFile,
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createGitCommand,
  resolveRevision,
} from '../src/source/repository-checkout.js';

/**
 * Fetching a repository against real git, over HTTP from a server this file
 * starts.
 *
 * Every git process here -- the runner's and this file's own -- reads the
 * configuration this file writes and never this machine's, whether or not the
 * code under test is right: a stand-in credential must never reach the macOS
 * keychain, and a developer's own settings must not decide a result.
 */

const roots: string[] = [];
const servers: Server[] = [];
let hostConfig = '';

beforeEach(async () => {
  hostConfig = join(await scratch(), 'gitconfig');
  // An empty helper clears every helper configured before this file is read,
  // which on macOS is the keychain.
  await writeFile(hostConfig, '[credential]\n\thelper =\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', hostConfig);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_ASKPASS', undefined);
  vi.stubEnv('SSH_ASKPASS', undefined);
  vi.stubEnv('GIT_TERMINAL_PROMPT', '0');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const runnerGit = createGitCommand('git', { command: () => undefined });

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-checkout-'));
  roots.push(root);
  return root;
}

function git(
  argv: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...argv], {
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
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

async function succeed(argv: readonly string[]): Promise<void> {
  const result = await git(argv);
  if (result.code !== 0) {
    throw new Error(`git ${argv.join(' ')}: ${result.stderr}`);
  }
}

/** One ordinary file and one executable, on `main`, as a bare repository. */
async function repository(): Promise<string> {
  const root = await scratch();
  const work = join(root, 'work');
  await succeed(['init', '--quiet', '--initial-branch=main', work]);
  await writeFile(join(work, 'README'), 'hello\n');
  await writeFile(join(work, './run.sh'), '#!/bin/sh\necho ran\n');
  await chmod(join(work, './run.sh'), 0o755);
  await succeed(['-C', work, 'add', '--all']);
  await succeed([
    '-C',
    work,
    '-c',
    'user.name=Argus',
    '-c',
    'user.email=argus@example.test',
    'commit',
    '--quiet',
    '--message',
    'start',
  ]);
  const bare = join(root, 'repo.git');
  await succeed(['clone', '--quiet', '--bare', work, bare]);
  // What git's dumb HTTP protocol reads in place of a server that speaks git.
  await succeed(['-C', bare, 'update-server-info']);
  return bare;
}

/**
 * Serves a bare repository's files as they are. Given a `user:password`, it
 * answers 401 to every request that does not carry exactly that, as a
 * private repository's host does.
 */
async function serve(
  bare: string,
  credential?: string,
): Promise<{ url: string; credentialed: () => number }> {
  let credentialed = 0;
  const server = createServer((request, response) => {
    const authorization = request.headers.authorization;
    if (authorization !== undefined) credentialed += 1;
    if (
      credential !== undefined &&
      authorization !== `Basic ${Buffer.from(credential).toString('base64')}`
    ) {
      response
        .writeHead(401, { 'WWW-Authenticate': 'Basic realm="private"' })
        .end();
      return;
    }
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    void readFile(join(bare, path.replace(/^\/repo\.git/, ''))).then(
      (body) => response.writeHead(200).end(body),
      () => response.writeHead(404).end(),
    );
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/repo.git`,
    credentialed: () => credentialed,
  };
}

/**
 * Public repositories only, on a host that holds git credentials. Each row is
 * one way a host offers one; every stand-in answers with the only pair the
 * server accepts.
 */
const HOST_CREDENTIALS: ReadonlyArray<
  readonly [
    string,
    (stubs: { helper: string; askpass: string }) => {
      config?: string;
      environment?: Record<string, string>;
    },
  ]
> = [
  [
    'a credential helper in its git configuration',
    ({ helper }) => ({ config: `[credential]\n\thelper = "${helper}"\n` }),
  ],
  [
    'an askpass program in its git configuration',
    ({ askpass }) => ({ config: `[core]\n\taskPass = "${askpass}"\n` }),
  ],
  [
    'an askpass program in its environment',
    ({ askpass }) => ({
      environment: { GIT_ASKPASS: askpass, SSH_ASKPASS: askpass },
    }),
  ],
];

describe('a private repository', () => {
  it.each(HOST_CREDENTIALS)(
    'fails without offering %s',
    async (_name, offer) => {
      const root = await scratch();
      const helper = join(root, 'helper');
      const askpass = join(root, 'askpass');
      await writeFile(
        helper,
        '#!/bin/sh\ncat > /dev/null\nif [ "$1" = get ]; then printf \'username=u\\npassword=p\\n\'; fi\n',
      );
      await writeFile(
        askpass,
        '#!/bin/sh\ncase "$1" in Username*) echo u ;; *) echo p ;; esac\n',
      );
      await chmod(helper, 0o755);
      await chmod(askpass, 0o755);
      const { config = '', environment = {} } = offer({ helper, askpass });
      await appendFile(hostConfig, config);
      for (const [name, value] of Object.entries(environment)) {
        vi.stubEnv(name, value);
      }
      const server = await serve(await repository(), 'u:p');

      // The host's credential works: plain git, asked the same thing, gets in.
      expect((await git(['ls-remote', server.url])).code).toBe(0);
      const offered = server.credentialed();

      const result = await resolveRevision(runnerGit, {
        url: server.url,
        revision: 'main',
      });

      if (result.kind !== 'failed') {
        throw new Error(`read the private repository: ${result.kind}`);
      }
      expect(result.reason).toContain('could not read Username');
      expect(server.credentialed()).toBe(offered);
    },
  );
});
