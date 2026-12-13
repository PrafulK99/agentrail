import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { promisify } from 'node:util';

import { blobKey } from '@agentrail/blob-storage';
import {
  createBlobStore,
  storageProfileId,
} from '@agentrail/blob-storage/construction';
import {
  sdkSetupCommitsSchema,
  type SdkSetupAssignment,
  type SdkSetupRunnerReport,
} from '@agentrail/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { setupAttempt } from '../src/claim/setup-attempt.js';
import type { SetupControlClient } from '../src/claim/setup-control-client.js';
import {
  createContainerRuntime,
  createSetupContainers,
  type ContainerRuntime,
} from '../src/container/agent-container.js';
import { removeRunFolder } from './support/run-folders.js';
import { prebuiltImage } from './support/prebuilt-image.js';

/**
 * One SDK setup attempt on a real Docker daemon, from its assignment to its
 * report, through `setupAttempt` and the real runtime: the clone in its own
 * container on the attempt's named outside network, the run proxy in setup
 * mode, an agent stand-in, the collector, and what is stored for the
 * publish, in a filesystem record store. The repository is a stand-in
 * `git daemon` on the outside network, the only place the clone can reach
 * it from; the control plane and the token's revoke are fakes that keep
 * what they were sent.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

const run = promisify(execFile);
const OWNED = 'argus-test-runner';
const BASE = `${OWNED}/run-base:test`;
const AGENT = `${OWNED}/sdk-setup-agent:test`;
const PID = String(process.pid);
const GIT = `${OWNED}-sdk-setup-git-${PID}`;
/** Not in GitHub's shape, so no masking could hide it had it leaked. */
const CLONE_TOKEN = `clone-token-for-test-${PID}`;
const RUN_TOKEN = `sk-argus-run-token-for-test-${PID}`;

/**
 * The agent stand-in. As the base's library has it, then by `SCENARIO`:
 * `work` commits one file, leaves a deletion and a file holding its run
 * token uncommitted, prints what it was given and writes its report;
 * `sleep` outlives its time.
 */
const AGENT_SCRIPT = `#!/bin/bash
set -u
source /usr/local/lib/argus-entrypoint-lib.sh
trust_run_ca 2>>/output/trust.log || exit 1
cd /workspace
case "$SCENARIO" in
  work)
    printf '{"environment":%s}\\n' "$(env | jq -R . | jq -s -c .)"
    printf '{"gitConfig":%s}\\n' "$(jq -R -s -c . < .git/config)"
    mkdir -p apps/web
    printf 'export const agentrail = true;\\n' > apps/web/agentrail.js
    git add apps/web/agentrail.js
    git commit --quiet --message 'Set up Agentrail in apps/web'
    git rm --quiet old.txt
    printf 'key=%s\\n' "$ANTHROPIC_API_KEY" > apps/web/leaked.txt
    printf '{"services":[],"checks":[],"variables":[],"followUps":[]}' > /output/report.json
    chmod u-w .git .git/info .git/hooks
    chmod 000 "$HOME/.pki/nssdb"
    ;;
  sleep)
    sleep 600
    ;;
esac
touch /output/session-collected
exit 0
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

async function must(argv: readonly string[]): Promise<string> {
  const ran = await docker(argv);
  if (ran.code !== 0) {
    throw new Error(`docker ${argv.join(' ')} failed:\n${ran.stderr}`);
  }
  return ran.stdout.trim();
}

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
const roots: string[] = [];
let repository: string;
let baseCommit: string;

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true') {
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  }
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

beforeAll(async () => {
  if (unavailable !== undefined) return;
  await prebuiltImage('base', BASE);
  const context = await mkdtemp(join(tmpdir(), 'argus-sdk-setup-agent-'));
  roots.push(context);
  await writeFile(join(context, 'agent'), AGENT_SCRIPT);
  await writeFile(
    join(context, 'Dockerfile'),
    [
      `FROM ${BASE}`,
      'COPY --chmod=0755 agent /usr/local/bin/agent',
      'USER 10001:10001',
      'ENTRYPOINT ["/usr/local/bin/agent"]',
      '',
    ].join('\n'),
  );
  await must(['build', '--tag', AGENT, context]);

  // The customer's repository: one commit on `main`, served by git daemon.
  const served = await mkdtemp(join(tmpdir(), 'argus-sdk-setup-git-'));
  roots.push(served);
  const work = join(served, 'work');
  repository = join(served, 'repo.git');
  const git = (cwd: string, ...args: string[]) =>
    run('git', [
      '-C',
      cwd,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      ...args,
    ]);
  await run('git', ['init', '--quiet', '--initial-branch=main', work]);
  await writeFile(join(work, 'old.txt'), 'old\n');
  await writeFile(join(work, 'package.json'), '{"name":"web"}\n');
  await git(work, 'add', '.');
  await git(work, 'commit', '--quiet', '--message', 'First');
  await run('git', ['clone', '--quiet', '--bare', work, repository]);
  baseCommit = (await git(repository, 'rev-parse', 'HEAD')).stdout.trim();
  await docker(['rm', '--force', GIT]);
  await must([
    'run',
    '--detach',
    '--name',
    GIT,
    '--mount',
    `type=bind,source=${repository},target=/fixture/repo.git,readonly`,
    '--entrypoint',
    'bash',
    BASE,
    '-c',
    [
      'set -eu',
      // Linux bind mounts retain the host UID. Serve a copy owned by the
      // daemon so Git accepts the fixture without relaxing safe.directory.
      'mkdir -p /srv',
      'cp -R /fixture/repo.git /srv/repo.git',
      'exec git daemon --export-all --base-path=/srv --reuseaddr --listen=0.0.0.0',
    ].join('\n'),
  ]);
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await docker(['rm', '--force', GIT]);
  await docker(['image', 'rm', AGENT]);
  await Promise.all(roots.map((root) => removeRunFolder(root, BASE)));
});

interface Attempt {
  readonly reports: SdkSetupRunnerReport[];
  readonly revoked: string[];
  /** Each network the attempt made, with the bridge name Docker gave it. */
  readonly bridges: Map<string, string>;
  readonly stored: (name: string) => Promise<Buffer | undefined>;
  readonly folder: string;
}

async function attempt(input: {
  readonly attemptId: string;
  readonly scenario: 'work' | 'sleep';
  readonly url: string;
  readonly timeBudgetSeconds: number;
}): Promise<Attempt> {
  const root = await mkdtemp(join(tmpdir(), 'argus-sdk-setup-'));
  roots.push(root);
  const store = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('simulation-records'),
    rootDirectory: join(root, 'blobs'),
  });
  const reports: SdkSetupRunnerReport[] = [];
  const revoked: string[] = [];
  const bridges = new Map<string, string>();
  const observe = { command: () => undefined, problem: () => undefined };
  const real = createContainerRuntime(
    'docker',
    observe,
    'test-runner@http://127.0.0.1:3001',
    [],
    '10.255.255.254/32',
  );
  const container: ContainerRuntime = {
    ...real,
    createRunNetworks: async (request) => {
      const created = await real.createRunNetworks(request);
      if (created.kind === 'created') {
        for (const network of [
          created.networks.run,
          created.networks.outside,
        ]) {
          bridges.set(
            network.name,
            await must([
              'network',
              'inspect',
              '--format',
              '{{index .Options "com.docker.network.bridge.name"}}',
              network.name,
            ]),
          );
        }
        // The repository, where only the outside network reaches it.
        await must([
          'network',
          'connect',
          '--alias',
          'git.test',
          created.networks.outside.name,
          GIT,
        ]);
      }
      return created;
    },
    removeNetworks: async (names) => {
      for (const name of names) {
        await docker(['network', 'disconnect', '--force', name, GIT]);
      }
      await real.removeNetworks(names);
    },
  };
  const control: SetupControlClient = {
    claim: () => Promise.reject(new Error('this file claims nothing')),
    heartbeat: () => Promise.reject(new Error('this file beats nothing')),
    report: (report) => {
      reports.push(report);
      return Promise.resolve({ kind: 'recorded' });
    },
  };
  const now = new Date();
  const assignment: SdkSetupAssignment = {
    attemptId: input.attemptId,
    clone: {
      url: input.url,
      ref: 'main',
      token: CLONE_TOKEN,
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
      revokeUrl: 'https://api.github.example.com/installation/token',
    },
    snapshot: {} as SdkSetupAssignment['snapshot'],
    instructionPackVersion: '1',
    instructions: 'Set up the SDK.',
    allowedHosts: ['registry.npmjs.org'],
    image: AGENT,
    model: 'claude-sonnet-5-5',
    timeBudgetSeconds: input.timeBudgetSeconds,
    environment: {
      SCENARIO: input.scenario,
      ANTHROPIC_API_KEY: RUN_TOKEN,
      ANTHROPIC_BASE_URL: `http://credential-gateway.test:3002/r/${RUN_TOKEN}`,
      GIT_AUTHOR_NAME: 'Agentrail',
      GIT_AUTHOR_EMAIL: 'setup@example.com',
      GIT_COMMITTER_NAME: 'Agentrail',
      GIT_COMMITTER_EMAIL: 'setup@example.com',
    },
    gateway: { host: 'credential-gateway.test', port: 3002 },
    credentialExpiresAt: new Date(now.getTime() + 1_200_000).toISOString(),
    recordPrefix: `setup-records/${input.attemptId}/`,
    leaseExpiresAt: new Date(now.getTime() + 90_000).toISOString(),
  };
  const setupRoot = join(root, 'setups');
  const running = setupAttempt(
    {
      runnerId: 'test-runner',
      control,
      setup: {
        setupRoot,
        container,
        setupContainers: createSetupContainers(
          'docker',
          observe,
          'test-runner@http://127.0.0.1:3001',
        ),
        store,
        revokeCloneToken: (clone) => {
          revoked.push(clone.token);
          return Promise.resolve();
        },
        noNewPrivileges: true,
        stopGraceSeconds: 2,
        now: () => new Date(),
      },
      observe: {
        event: () => undefined,
        problem: (problem, error) => {
          process.stderr.write(`${problem.message}: ${String(error)}\n`);
        },
        retrying: () => undefined,
      },
      reportBackoffMs: 10,
      wait: () => Promise.resolve(),
      now: () => new Date(),
    },
    assignment,
  );
  await running.finished;
  return {
    reports,
    revoked,
    bridges,
    folder: join(setupRoot, input.attemptId),
    stored: async (name) => {
      const locator = {
        storageProfileId: store.profileId,
        blobKey: blobKey(`setup-records/${input.attemptId}/${name}`),
      };
      if ((await store.inspect(locator)).state === 'absent') return undefined;
      return buffer(await store.read(locator));
    },
  };
}

describe('an SDK setup attempt that finishes', () => {
  let done: Attempt;
  const attemptId = '0196f9a0-0000-7000-8000-00000000a1b2';

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    done = await attempt({
      attemptId,
      scenario: 'work',
      url: 'git://git.test/repo.git',
      timeBudgetSeconds: 120,
    });
  }, 600_000);

  // Fails if someone drops the clone's commit or the agent's raw report from
  // the report, or ends a finished agent any other way.
  it('reports it finished, with the commit it cloned and the report as the agent wrote it', () => {
    expect(done.reports).toEqual([
      expect.objectContaining({
        attemptId,
        ending: 'finished',
        baseCommit,
        report: '{"services":[],"checks":[],"variables":[],"followUps":[]}',
      }),
    ]);
  });

  // Fails if someone passes the clone token to the agent's environment, puts
  // it in the clone's URL (git then writes it into .git/config), or stops
  // revoking it.
  it('never lets the clone token reach the agent, and revokes it', async () => {
    const stream = (await done.stored('transcript/stream.jsonl'))?.toString(
      'utf8',
    );
    expect(stream).toContain('"environment"');
    expect(stream).toContain('"gitConfig"');
    expect(stream).not.toContain(CLONE_TOKEN);
    expect(stream).not.toContain(
      Buffer.from(`x-access-token:${CLONE_TOKEN}`).toString('base64'),
    );
    expect(done.revoked).toEqual([CLONE_TOKEN]);
  });

  // Fails if someone leaves a network on Docker's own bridge names, which
  // the setup host's firewall lets send nothing.
  it('names every bridge it makes for the setup host’s firewall', () => {
    const tail = attemptId.replaceAll('-', '').slice(-5);
    expect([...done.bridges.values()].sort()).toEqual([
      `argus-sout${tail}`,
      `argus-srun${tail}`,
    ]);
  });

  // Fails if someone drops the uncommitted work, collects in the wrong order,
  // follows a merge's second parent, or names a file by its path.
  it('stores the agent’s commits oldest first, what it left as one more, and each file by its blob', async () => {
    const commits = sdkSetupCommitsSchema.parse(
      JSON.parse(
        (await done.stored('commits.json'))?.toString('utf8') ?? 'null',
      ),
    );
    expect(commits.map(({ message }) => message)).toEqual([
      'Set up Agentrail in apps/web',
      'Add the rest of the Agentrail setup',
    ]);
    expect(commits[0]?.changes).toEqual([
      expect.objectContaining({
        path: 'apps/web/agentrail.js',
        mode: '100644',
      }),
    ]);
    expect(commits[1]?.changes).toEqual(
      expect.arrayContaining([
        { path: 'old.txt', mode: null, blob: null },
        expect.objectContaining({ path: 'apps/web/leaked.txt' }),
      ]),
    );
    const written = commits[0]?.changes[0]?.blob ?? '';
    expect((await done.stored(`files/${written}`))?.toString('utf8')).toBe(
      'export const agentrail = true;\n',
    );
  });

  // Fails if someone stores a file, or the transcript, unmasked: the run
  // token would then sit in setup-records/ for 14 days.
  it('stores nothing that holds the run token, whose marker stands in its place', async () => {
    const commits = sdkSetupCommitsSchema.parse(
      JSON.parse(
        (await done.stored('commits.json'))?.toString('utf8') ?? 'null',
      ),
    );
    const leaked =
      commits[1]?.changes.find(({ path }) => path === 'apps/web/leaked.txt')
        ?.blob ?? '';
    const file = (await done.stored(`files/${leaked}`))?.toString('utf8');
    expect(file).toMatch(/^key=\[argus-secret-+\]\n$/);
    const stream = (await done.stored('transcript/stream.jsonl'))?.toString(
      'utf8',
    );
    expect(stream).not.toContain(RUN_TOKEN);
  });

  // Fails if someone keeps a company's code on the host after its attempt.
  it('deletes the attempt’s folder once it has reported', () => {
    expect(existsSync(done.folder)).toBe(false);
  });
});

describe('an SDK setup attempt that cannot clone', () => {
  let done: Attempt;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    done = await attempt({
      attemptId: '0196f9a0-0000-7000-8000-00000000c3d4',
      scenario: 'work',
      url: 'git://git.test/missing.git',
      timeBudgetSeconds: 120,
    });
  }, 600_000);

  // Fails if someone reads git's refusal as ours, or revokes the token only
  // after a clone that worked.
  it('reports clone_failed, and still revokes the token', async () => {
    expect(done.reports).toEqual([
      expect.objectContaining({ ending: 'clone_failed' }),
    ]);
    expect(done.revoked).toEqual([CLONE_TOKEN]);
    expect(await done.stored('commits.json')).toBeUndefined();
  });
});

describe('an SDK setup attempt that outlives its time', () => {
  let done: Attempt;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    done = await attempt({
      attemptId: '0196f9a0-0000-7000-8000-00000000e5f6',
      scenario: 'sleep',
      url: 'git://git.test/repo.git',
      timeBudgetSeconds: 5,
    });
  }, 600_000);

  // Fails if someone reads an agent stopped at its time as one that finished,
  // which would publish whatever it had left half done.
  it('reports agent_ended, and stores nothing for the publish', async () => {
    expect(done.reports).toEqual([
      expect.objectContaining({ ending: 'agent_ended' }),
    ]);
    expect(await done.stored('commits.json')).toBeUndefined();
    expect(await done.stored('transcript/stream.jsonl')).toBeDefined();
  });
});
