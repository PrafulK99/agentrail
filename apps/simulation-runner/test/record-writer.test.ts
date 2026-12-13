import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { afterEach, describe, expect, it } from 'vitest';

import { blobKey } from '@agentrail/blob-storage';
import {
  createBlobStore,
  storageProfileId,
} from '@agentrail/blob-storage/construction';

import { createRunWorkspace } from '../src/execution/run-workspace.js';
import { createRecordWriter } from '../src/record/record-writer.js';

/**
 * Putting a run's five things into storage, against a real store rather than
 * a stand-in: the filesystem backend is what a developer machine runs, and it
 * is the same construction `composition.ts` performs.
 *
 * What is proved here is the one thing the record writer decides on its own:
 * when to stop. Everything else about it -- which files, which keys, which
 * media types -- is exercised by every real run.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
  roots.length = 0;
});

async function newRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-record-writer-'));
  roots.push(root);
  return root;
}

/**
 * A run that left a stream, an error log, its network lines and four session
 * files behind.
 */
async function aFinishedRun(runRoot: string) {
  const workspace = await createRunWorkspace(runRoot, 'execution', {
    promptText: 'do the thing',
    model: 'some-model',
    mcpConfig: undefined,
  });
  await writeFile(join(workspace.root, 'stream.jsonl'), '{"seq":1}\n');
  await writeFile(join(workspace.root, 'stderr.log'), 'a warning\n');
  await writeFile(
    join(workspace.root, 'network.jsonl'),
    '{"seq":1,"t":"2026-10-05T00:00:00.000Z","event":{"type":"started"}}\n',
  );
  const session = join(workspace.output, 'session');
  await mkdir(session, { recursive: true });
  await Promise.all(
    ['a', 'b', 'c', 'd'].map((name) =>
      writeFile(join(session, `${name}.jsonl`), `{"file":"${name}"}\n`),
    ),
  );
  return workspace;
}

async function aStore(runRoot: string) {
  return createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('simulation-records'),
    rootDirectory: join(runRoot, 'blobs'),
  });
}

describe('storing a run record', () => {
  it('stores every file when nothing asks it to stop', async () => {
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    const write = createRecordWriter(await aStore(runRoot));

    const stored = await write({
      prefix: 'records/run/execution/',
      workspace,
      archivePath: undefined,
      agentRan: true,
      stopWhen: () => false,
      secretValues: [],
      placeholder: undefined,
    });

    expect(stored.problems).toEqual([]);
    // stream, stderr, the network lines, and the four session files.
    expect(stored.artifacts).toHaveLength(7);
    expect(
      stored.artifacts.find((artifact) => artifact.kind === 'network')
        ?.storageKey,
    ).toBe('records/run/execution/network.jsonl');
  });

  /**
   * The image's patch is stored as its own kind. The agent can rewrite
   * `/output` as freely as the image, and a link there resolves on this host,
   * so only a regular file is taken.
   */
  it('stores the image patch as a diff, and never through a link', async () => {
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    const write = createRecordWriter(await aStore(runRoot));
    const request = {
      prefix: 'records/run/execution/',
      workspace,
      archivePath: undefined,
      agentRan: true,
      stopWhen: () => false,
      secretValues: [],
      placeholder: undefined,
    };

    await writeFile(join(workspace.output, 'changes.diff'), 'diff --git\n');
    const stored = await write(request);
    expect(stored.problems).toEqual([]);
    expect(
      stored.artifacts.filter((artifact) => artifact.kind === 'diff'),
    ).toMatchObject([{ storageKey: 'records/run/execution/changes.diff' }]);

    await rm(join(workspace.output, 'changes.diff'));
    const secret = join(runRoot, 'secret');
    await writeFile(secret, "not the agent's\n");
    await symlink(secret, join(workspace.output, 'changes.diff'));
    const linked = await write({ ...request, prefix: 'records/run/linked/' });
    expect(linked.artifacts.map((artifact) => artifact.kind)).not.toContain(
      'diff',
    );
    expect(linked.problems).toEqual([
      `${join(workspace.output, 'changes.diff')}: not a regular file, so it was not stored`,
    ]);
  });

  /**
   * The lease can move on while a record is going out, and a record has no
   * ceiling on how many files it holds: one long run's offloaded tool results
   * are one file each. Every object written after that moment sits under a
   * prefix no database row will ever name -- unreadable through the API and
   * undeletable with the run it belonged to.
   *
   * So the question is asked between objects rather than once before the
   * loop. Between, and never inside one: a create is accepted only against
   * the digest and byte count of what is being written, so a stopped upload
   * leaves whole files behind, never half of one.
   */
  it('stops between objects once the attempt is no longer ours', async () => {
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    const write = createRecordWriter(await aStore(runRoot));

    let seen = 0;
    const stored = await write({
      prefix: 'records/run/execution/',
      workspace,
      archivePath: undefined,
      agentRan: true,
      // Aborts after the first pass through the loop.
      stopWhen: () => seen++ > 0,
      secretValues: [],
      placeholder: undefined,
    });

    expect(stored.problems).toEqual([]);
    expect(stored.artifacts.length).toBeLessThan(6);
    // Whatever it did write, it wrote whole: each artifact carries the digest
    // and byte count the store accepted it against.
    for (const artifact of stored.artifacts) {
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(artifact.byteCount).toBeGreaterThan(0n);
    }
  });
});

/**
 * The record's new files and the secret marker. The bytes are a captured
 * Claude Code stream (`agentrail/apps/api/test/fixtures/simulations/`, see its README);
 * the run token written over them at a chosen offset is synthetic, placed as
 * the marker's own test places it.
 */
describe('storing the setup, the state read and the browser', () => {
  const token = 'eyJhbGciOiJIUzI1NiJ9.a-run-token-for-exe_91c2';
  const captured = (): Promise<Buffer> =>
    readFile(
      join(
        import.meta.dirname,
        '..',
        '..',
        'api',
        'test',
        'fixtures',
        'simulations',
        'claude-code-stream.jsonl',
      ),
    );
  const withToken = (bytes: Buffer): Buffer => {
    const copy = Buffer.from(bytes);
    Buffer.from(token).copy(copy, 200);
    return copy;
  };

  // Fails if someone leaves a new file out of the record, files it under the
  // wrong kind, or uploads a file the marker did not pass over -- in either
  // pass, so the stored digest is the stored bytes'.
  it('stores each under its own kind, with every secret marked', async () => {
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    const bytes = withToken(await captured());
    await writeFile(join(workspace.root, 'setup.jsonl'), bytes);
    await writeFile(join(workspace.root, 'state-read.json'), bytes);
    await writeFile(join(workspace.browser, 'pages.jsonl'), bytes);
    await writeFile(join(workspace.browser, 'image-digest.txt'), 'sha256:1\n');
    const store = await aStore(runRoot);

    const stored = await createRecordWriter(store)({
      prefix: 'records/run/execution/',
      workspace,
      archivePath: undefined,
      agentRan: true,
      stopWhen: () => false,
      secretValues: [token],
      placeholder: undefined,
    });

    expect(stored.problems).toEqual([]);
    const byKey = new Map(
      stored.artifacts.map((artifact) => [artifact.storageKey, artifact]),
    );
    for (const [key, kind] of [
      ['records/run/execution/setup.jsonl', 'setup'],
      ['records/run/execution/state-read.json', 'state_read'],
      ['records/run/execution/browser/pages.jsonl', 'browser'],
      ['records/run/execution/browser/image-digest.txt', 'browser'],
    ] as const) {
      const artifact = byKey.get(key);
      expect(artifact?.kind, key).toBe(kind);
    }
    const setup = byKey.get('records/run/execution/setup.jsonl');
    const body = await buffer(
      Readable.from(
        await store.read({
          storageProfileId: store.profileId,
          blobKey: blobKey('records/run/execution/setup.jsonl'),
        }),
      ),
    );
    expect(body.includes(token)).toBe(false);
    expect(body.length).toBe(bytes.length);
    expect(setup?.sha256).toBe(createHash('sha256').update(body).digest('hex'));
  });

  // Fails if someone runs the marker over the video and screenshots, which
  // are images, or leaves the marker off the browser's text logs.
  it('stores the screenshots as they are', async () => {
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    const bytes = withToken(await captured());
    await mkdir(join(workspace.browser, 'screenshots'));
    await writeFile(join(workspace.browser, 'screenshots', '1.png'), bytes);
    const store = await aStore(runRoot);

    await createRecordWriter(store)({
      prefix: 'records/run/execution/',
      workspace,
      archivePath: undefined,
      agentRan: true,
      stopWhen: () => false,
      secretValues: [token],
      placeholder: undefined,
    });

    const body = await buffer(
      Readable.from(
        await store.read({
          storageProfileId: store.profileId,
          blobKey: blobKey('records/run/execution/browser/screenshots/1.png'),
        }),
      ),
    );
    expect(body.equals(bytes)).toBe(true);
  });
});

describe('storing what the run picked up', () => {
  // A product login's JWT and a key the agent created, both made up, in
  // their real shapes.
  const productJwt =
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEiLCJvcmciOiJhY21lIn0.bWFkZS11cC1zaWduYXR1cmUtMDEyMzQ1';
  const seenKey = 'prod_live_key_made_up_7f3a9c2e1b';

  const read = async (
    store: Awaited<ReturnType<typeof aStore>>,
    key: string,
  ): Promise<string> =>
    (
      await buffer(
        Readable.from(
          await store.read({
            storageProfileId: store.profileId,
            blobKey: blobKey(`records/run/execution/${key}`),
          }),
        ),
      )
    ).toString('utf8');

  // Fails if someone stops reading the proxy's seen-secrets file, or stops
  // finding secrets by shape before storing: the API never named either
  // value, and both reached prod records whole this way.
  it('masks every credential the proxy saw and every secret found by shape, in every file and the archive', async () => {
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    await writeFile(
      join(workspace.root, 'seen-secrets.jsonl'),
      `${JSON.stringify(seenKey)}\n`,
    );
    await writeFile(
      join(workspace.root, 'stream.jsonl'),
      `${JSON.stringify({ text: `export TOKEN=${productJwt} KEY=${seenKey}` })}\n`,
    );
    await writeFile(
      join(workspace.output, 'changes.diff'),
      `+const key = "${seenKey}";\n`,
    );
    await writeFile(
      join(workspace.browser, 'pages.jsonl'),
      `{"url":"https://app.example.com/?token=${productJwt}"}\n`,
    );
    const archivePath = join(runRoot, 'workspace.tar');
    await writeFile(archivePath, `config.json\0${productJwt}\0${seenKey}\0`);
    const store = await aStore(runRoot);

    const stored = await createRecordWriter(store)({
      prefix: 'records/run/execution/',
      workspace,
      archivePath,
      agentRan: true,
      stopWhen: () => false,
      secretValues: [],
      placeholder: undefined,
    });

    expect(stored.problems).toEqual([]);
    for (const key of [
      'stream.jsonl',
      'changes.diff',
      'browser/pages.jsonl',
      'workspace.tar',
    ]) {
      const body = await read(store, key);
      expect(body, key).not.toContain(productJwt);
      expect(body, key).not.toContain(seenKey);
    }
    expect(await read(store, 'stream.jsonl')).toContain('[argus-secret');
  });

  // Fails if someone masks the test key's placeholder: it has the real
  // key's shape, so the shape rules find it, and the record says the request
  // was sent with it.
  it("keeps the test key's placeholder, which has a secret's shape", async () => {
    const placeholder = 'am_us_Q8zLk2Pw9XcV4bN7mR1tY6uJ3hG5fD0s';
    const runRoot = await newRoot();
    const workspace = await aFinishedRun(runRoot);
    await writeFile(
      join(workspace.root, 'stream.jsonl'),
      `${JSON.stringify({ text: `export AGENTMAIL_API_KEY=${placeholder}` })}\n`,
    );
    const store = await aStore(runRoot);

    await createRecordWriter(store)({
      prefix: 'records/run/execution/',
      workspace,
      archivePath: undefined,
      agentRan: true,
      stopWhen: () => false,
      secretValues: [],
      placeholder,
    });

    expect(await read(store, 'stream.jsonl')).toContain(placeholder);
  });
});
