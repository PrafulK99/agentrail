import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { blobKey, type BlobStore } from '@agentrail/blob-storage';
import {
  createBlobStore,
  storageProfileId,
} from '@agentrail/blob-storage/construction';
import { afterEach, describe, expect, it } from 'vitest';

import {
  readAgentReport,
  readCollected,
  storeSetupRecord,
} from '../src/setup/setup-output.js';

/**
 * The trusted step after an SDK setup's agent: what its containers left is
 * read on this host only as regular files within their bounds, and stored so
 * that the publish never reads `commits.json` without every file it names.
 */

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-setup-output-'));
  roots.push(root);
  return root;
}

const BLOB = 'a'.repeat(40);
const COMMITS = JSON.stringify([
  {
    message: 'Set up Agentrail',
    changes: [{ path: 'apps/web/agentrail.js', mode: '100644', blob: BLOB }],
  },
]);

describe('reading what an SDK setup left', () => {
  // Fails if someone reads the agent's report through a link: it is resolved
  // on this host, so it could name any file the runner can read.
  it('sends no report that is a link or past its bound', async () => {
    const root = await folder();
    await writeFile(join(root, 'secret'), 'the runner’s own file');
    await symlink(join(root, 'secret'), join(root, 'report.json'));
    expect(await readAgentReport(join(root, 'report.json'))).toEqual({
      text: null,
      why: 'not a regular file',
    });
    await rm(join(root, 'report.json'));
    await writeFile(join(root, 'report.json'), 'x'.repeat(4 * 1024 * 1024 + 1));
    expect((await readAgentReport(join(root, 'report.json'))).text).toBeNull();
  });

  // Fails if someone reads a written file, or the folder holding them,
  // through a link the collector's container left.
  it('uses no commits whose files are links', async () => {
    const root = await folder();
    await writeFile(join(root, 'commits.json'), COMMITS);
    await mkdir(join(root, 'files'));
    await writeFile(join(root, 'elsewhere'), 'the runner’s own file');
    await symlink(join(root, 'elsewhere'), join(root, 'files', BLOB));
    expect(await readCollected(root)).toEqual({
      kind: 'unusable',
      why: `files/${BLOB} is not a regular file`,
    });

    const linked = await folder();
    await writeFile(join(linked, 'commits.json'), COMMITS);
    await symlink(root, join(linked, 'files'));
    expect(await readCollected(linked)).toEqual({
      kind: 'unusable',
      why: 'files/ is not a folder',
    });
  });
});

describe('storing what an SDK setup left', () => {
  // Fails if someone stores `commits.json` before, or whatever happened to,
  // the files it names: the publish would read commits whose bytes are gone.
  it('stores the last file only once every file before it is stored', async () => {
    const root = await folder();
    const real = await createBlobStore({
      backend: 'filesystem',
      profileId: storageProfileId('simulation-records'),
      rootDirectory: join(root, 'blobs'),
    });
    const store: BlobStore = {
      ...real,
      profileId: real.profileId,
      create: (request, options) =>
        request.blobKey.endsWith('/broken')
          ? Promise.reject(new Error('S3 refused the write'))
          : real.create(request, options),
    };
    for (const name of ['good', 'broken', 'commits.json']) {
      await writeFile(join(root, name), name);
    }
    const stored = await storeSetupRecord({
      store,
      prefix: 'setup-records/attempt/',
      files: [
        {
          path: join(root, 'good'),
          name: 'files/good',
          mediaType: 'text/plain',
        },
        {
          path: join(root, 'broken'),
          name: 'files/broken',
          mediaType: 'text/plain',
        },
      ],
      last: {
        path: join(root, 'commits.json'),
        name: 'commits.json',
        mediaType: 'application/json',
      },
      secretValues: [],
      stopWhen: () => false,
    });
    expect(stored.problems).toEqual(['files/broken: S3 refused the write']);
    const state = async (name: string) =>
      (
        await real.inspect({
          storageProfileId: real.profileId,
          blobKey: blobKey(`setup-records/attempt/${name}`),
        })
      ).state;
    expect(await state('files/good')).toBe('available');
    expect(await state('commits.json')).toBe('absent');
  });
});
