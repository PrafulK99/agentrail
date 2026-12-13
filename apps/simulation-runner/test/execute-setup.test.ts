import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { blobKey } from '@agentrail/blob-storage';
import {
  createBlobStore,
  storageProfileId,
} from '@agentrail/blob-storage/construction';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createContainerRuntime,
  type ContainerRuntime,
  type SetupContainers,
  type StartedContainer,
} from '../src/container/agent-container.js';
import { UNUSABLE_CHECKOUT } from '../src/setup/collect-commits.js';
import {
  executeSetup,
  type SetupDependencies,
  type SetupRequest,
} from '../src/setup/execute-setup.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const now = new Date('2036-01-01T00:00:00.000Z');
const request: SetupRequest = {
  attemptId: '0196f9a0-0000-7000-8000-00000000a1b2',
  clone: {
    url: 'https://example.com/repo.git',
    ref: 'main',
    token: 'clone-token',
    revokeUrl: 'https://example.com/installation/token',
  },
  instructions: 'Set up the SDK.',
  allowedHosts: [],
  image: 'setup-image',
  model: 'test-model',
  environment: {},
  gateway: { host: 'gateway.example.com', port: 3002 },
  timeBudgetSeconds: 900,
  credentialExpiresAt: new Date(now.getTime() + 900_000),
  recordPrefix: 'setup-records/attempt/',
  secretValues: [],
};
const config = '[core]\n\trepositoryformatversion = 0\n';

function fakeContainer() {
  const events = new PassThrough();
  const errors = new PassThrough();
  const output = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let produced = false;
  const container: StartedContainer = {
    events,
    errors,
    errorTail: new PassThrough(),
    finished: finished.promise,
    firstOutput: output.promise,
    producedOutput: () => produced,
    recentErrors: () => '',
  };
  return {
    container,
    say: (text: string) => {
      produced = true;
      events.write(text);
      output.resolve();
    },
    end: () => {
      events.end();
      errors.end();
      finished.resolve();
    },
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'argus-execute-setup-'));
  roots.push(root);
  const stopping = new AbortController();
  const proxy = fakeContainer();
  const agent = fakeContainer();
  const store = await createBlobStore({
    backend: 'filesystem',
    rootDirectory: join(root, 'blobs'),
    profileId: storageProfileId('simulation-records'),
  });
  const defaults = createContainerRuntime(
    'unused',
    { command: () => undefined, problem: () => undefined },
    'test',
    [],
  );
  const start = vi.fn<ContainerRuntime['start']>(() => {
    agent.end();
    return agent.container;
  });
  const stop = vi.fn<ContainerRuntime['stop']>((name) => {
    if (name.endsWith('-proxy')) proxy.end();
    return Promise.resolve();
  });
  const clone = vi.fn<SetupContainers['clone']>(async ({ workspaceDir }) => {
    await mkdir(join(workspaceDir, '.git'));
    await writeFile(join(workspaceDir, '.git', 'config'), config);
    return { kind: 'cloned', commit: 'a'.repeat(40) };
  });
  const collect = vi.fn<SetupContainers['collect']>(() =>
    Promise.resolve({
      kind: 'refused',
      exitCode: 3,
      words: 'the cloned commit is not an ancestor of HEAD',
    }),
  );
  const deps = {
    setupRoot: join(root, 'setups'),
    container: {
      ...defaults,
      ensureImage: vi.fn<ContainerRuntime['ensureImage']>(() =>
        Promise.resolve({ kind: 'present' }),
      ),
      createRunNetworks: () =>
        Promise.resolve({
          kind: 'created' as const,
          networks: {
            run: { name: 'run', subnet: '10.0.0.0/24', gateway: '10.0.0.1' },
            outside: {
              name: 'outside',
              subnet: '10.0.1.0/24',
              gateway: '10.0.1.1',
            },
          },
        }),
      startProxy: () => {
        proxy.say('{"type":"listening"}\n');
        return proxy.container;
      },
      addressOn: () =>
        Promise.resolve({ kind: 'found' as const, address: '10.0.0.1' }),
      start,
      stop,
      readExit: vi.fn<ContainerRuntime['readExit']>(() =>
        Promise.resolve({
          kind: 'exited' as const,
          exitCode: 0,
          outOfMemory: false,
        }),
      ),
      remove: () => Promise.resolve(),
      removeNetworks: () => Promise.resolve(),
    },
    setupContainers: { clone, collect, emptyFolder: () => Promise.resolve() },
    store,
    revokeCloneToken: vi.fn<SetupDependencies['revokeCloneToken']>(() =>
      Promise.resolve(),
    ),
    noNewPrivileges: true,
    stopGraceSeconds: 2,
    now: () => now,
    abandoned: new AbortController().signal,
    stopping: stopping.signal,
  } satisfies SetupDependencies;
  return { deps, agent, proxy, stopping };
}

// Fails if the runner treats missing publish output after a collector refusal as a failed upload.
it('finishes when the collector refuses rewritten history', async () => {
  const { deps } = await setup();
  const result = await executeSetup(deps, request);
  expect(result.ending?.ending).toBe('finished');
  expect(result.notes.join(' ')).toContain('not an ancestor');
  const stored = await deps.store.inspect({
    storageProfileId: deps.store.profileId,
    blobKey: blobKey(request.recordPrefix + 'commits.json'),
  });
  expect(stored.state).toBe('absent');
});

// Fails if token revocation only happens inside cloneRepository.
it.each(['image unavailable', 'host stopping'] as const)(
  'revokes the clone token once before cloning when %s',
  async (reason) => {
    const { deps, stopping } = await setup();
    if (reason === 'image unavailable') {
      deps.container.ensureImage.mockResolvedValue({
        kind: 'unavailable',
        dockerError: 'test image unavailable',
      });
    } else {
      stopping.abort();
    }
    await executeSetup(deps, request);
    expect(deps.setupContainers.clone).not.toHaveBeenCalled();
    expect(deps.revokeCloneToken).toHaveBeenCalledExactlyOnceWith(
      request.clone,
    );
  },
);

// Fails if a zero effective budget still creates an agent.
it('does not create an agent with an expired credential', async () => {
  const { deps } = await setup();
  const result = await executeSetup(deps, {
    ...request,
    credentialExpiresAt: now,
  });
  expect(deps.container.start).not.toHaveBeenCalled();
  expect(result.ending?.ending).toBe('agent_ended');
});

// Fails if the runner keeps the first stop as its only attempt before Docker creates the agent.
it('retries an early stop when the agent first produces output', async () => {
  const { deps, agent, stopping } = await setup();
  const starting = Promise.withResolvers<void>();
  deps.container.start.mockImplementation(() => {
    starting.resolve();
    return agent.container;
  });
  const running = executeSetup(deps, request);
  await starting.promise;
  stopping.abort();
  agent.say('{}\n');
  await new Promise<void>((resolve) => setImmediate(resolve));
  agent.end();
  await running;
  const name = `argus-run-setup-${request.attemptId}`;
  expect(
    deps.container.stop.mock.calls.filter(([target]) => target === name),
  ).toEqual([
    [name, 2],
    [name, 2],
  ]);
});

// Fails if the host rewrites agent-owned metadata or gives the collector
// the agent's config in place of the saved clone config.
it('passes the saved clone config to the collector without editing Git metadata on the host', async () => {
  const { deps, agent } = await setup();
  let collectedConfig: string | undefined;
  let savedConfig: string | undefined;
  let metadata: string[] | undefined;
  let info: string[] | undefined;
  const changeMetadata = async (code: string): Promise<void> => {
    const git = join(code, '.git');
    await mkdir(join(git, 'info'));
    await mkdir(join(git, 'hooks'));
    await Promise.all([
      writeFile(join(git, 'config'), '[core]\n\tfilemode = false\n'),
      writeFile(join(git, 'config.worktree'), '[core]\n\tfilemode = false\n'),
      writeFile(join(git, 'info', 'attributes'), '*.txt text'),
      writeFile(join(git, 'hooks', 'pre-commit'), 'test data'),
    ]);
  };
  deps.container.start.mockImplementation(({ workspace }) => {
    void changeMetadata(workspace.code).then(agent.end);
    return agent.container;
  });
  deps.setupContainers.collect.mockImplementation(
    async ({ workspaceDir, config: path }) => {
      savedConfig = await readFile(path, 'utf8');
      expect(path).toBe(join(workspaceDir, '..', 'cloned-git-config'));
      const git = join(workspaceDir, '.git');
      collectedConfig = await readFile(join(git, 'config'), 'utf8');
      metadata = await readdir(git);
      info = await readdir(join(git, 'info'));
      return { kind: 'collected' };
    },
  );
  await executeSetup(deps, request);
  expect(savedConfig).toBe(config);
  expect(collectedConfig).toBe('[core]\n\tfilemode = false\n');
  expect(metadata?.sort()).toEqual([
    'config',
    'config.worktree',
    'hooks',
    'info',
  ]);
  expect(info).toEqual(['attributes']);
});

// Fails if a collector refusal for damaged metadata is treated as an
// interruption or produces a publish record.
it.each(['missing .git', 'symlinked .git', 'index.lock'] as const)(
  'finishes without a publish record when the collector refuses %s',
  async (problem) => {
    const { deps, agent } = await setup();
    const damageCheckout = async (code: string): Promise<void> => {
      const git = join(code, '.git');
      if (problem === 'index.lock') {
        await writeFile(join(git, 'index.lock'), '');
        return;
      }
      await rm(git, { recursive: true });
      if (problem === 'symlinked .git') await symlink('elsewhere', git);
    };
    deps.container.start.mockImplementation(({ workspace }) => {
      void damageCheckout(workspace.code).then(agent.end);
      return agent.container;
    });
    deps.setupContainers.collect.mockImplementation(
      async ({ workspaceDir }) => {
        const git = join(workspaceDir, '.git');
        if (problem === 'missing .git') {
          await expect(lstat(git)).rejects.toMatchObject({ code: 'ENOENT' });
        } else if (problem === 'symlinked .git') {
          expect((await lstat(git)).isSymbolicLink()).toBe(true);
        } else {
          expect((await lstat(join(git, 'index.lock'))).isFile()).toBe(true);
        }
        return { kind: 'refused', exitCode: UNUSABLE_CHECKOUT, words: problem };
      },
    );
    const result = await executeSetup(deps, request);
    expect(deps.setupContainers.collect).toHaveBeenCalledOnce();
    expect(result.ending?.ending).toBe('finished');
    expect(result.notes.join(' ')).toContain(problem);
    expect(
      (
        await deps.store.inspect({
          storageProfileId: deps.store.profileId,
          blobKey: blobKey(request.recordPrefix + 'commits.json'),
        })
      ).state,
    ).toBe('absent');
  },
);

// Fails if the collector ignores host shutdown, or collection stopped by the
// runner is treated as the agent's output.
it('cancels a running collector when the host stops', async () => {
  const { deps, stopping } = await setup();
  deps.setupContainers.collect.mockImplementation(({ stop }) => {
    stopping.abort();
    expect(stop.aborted).toBe(true);
    return Promise.resolve({ kind: 'collected' });
  });
  const result = await executeSetup(deps, request);
  expect(result.ending?.ending).toBe('interrupted');
  expect(result.failures.map(({ message }) => message)).toEqual([
    expect.stringContaining("collecting the agent's commits stopped:"),
  ]);
});

// Fails if proxy failure is reported with the agent's exit code.
it('reports the proxy exit when it ends before the agent', async () => {
  const { deps, agent, proxy } = await setup();
  const starting = Promise.withResolvers<void>();
  deps.container.start.mockImplementation(() => {
    starting.resolve();
    return agent.container;
  });
  deps.container.stop.mockImplementation((name) => {
    if (!name.endsWith('-proxy')) agent.end();
    return Promise.resolve();
  });
  deps.container.readExit.mockImplementation((name) =>
    Promise.resolve({
      kind: 'exited',
      exitCode: name.endsWith('-proxy') ? 19 : 0,
      outOfMemory: false,
    }),
  );
  const running = executeSetup(deps, request);
  await starting.promise;
  proxy.end();
  const result = await running;
  expect(result.ending?.ending).toBe('interrupted');
  expect(result.failures.map(({ message }) => message)).toEqual([
    "keeping the setup's network proxy running failed: it exited 19",
  ]);
});
