import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';

import {
  BlobConflictError,
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import { pack } from 'tar-stream';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { StarterChoice } from '../../prompts/setup-generation/workflows.js';
import type { StarterRow } from './repository.js';
import { isRepositoryPath } from './workflow-validator.js';

/**
 * A workflow version's starting repository: the starter the
 * draft names, and the model's overlay files as one tar in the record bucket
 * under the version's key. The claim puts the key in the assignment, and the
 * runner unpacks it over the starter before the agent starts.
 */

/**
 * The starters as the workflow call reads them: what each app is, its
 * frameworks, and its languages (the registry's tags).
 */
export function starterChoices(
  starters: readonly StarterRow[],
): StarterChoice[] {
  return starters.map(({ name, displayName, frameworks, tags }) => ({
    name,
    description: displayName,
    frameworks,
    languages: tags,
  }));
}

/**
 * The starter the draft names. The validator refused a name not among the
 * starters the call was given; undefined only when that starter was retired
 * between the call and the store.
 */
export function starterNamed(
  starters: readonly StarterRow[],
  name: string,
): StarterRow | undefined {
  return starters.find((starter) => starter.name === name);
}

export function overlayKey(input: {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly workflowVersionId: string;
}): string {
  return `workflows/${input.orgId}/${input.workspaceId}/${input.workflowVersionId}/overlay.tar`;
}

/**
 * The overlay files as one tar, written once under the version's own key.
 * Every entry is a regular file at a path inside the repository: the
 * validator refused any other path, and nothing is written if one still
 * arrives here.
 */
export async function writeOverlay(
  store: Pick<BlobStore, 'create'>,
  key: string,
  files: readonly { readonly path: string; readonly content: string }[],
): Promise<void> {
  if (!files.every(({ path }) => isRepositoryPath(path)))
    throw new InvariantViolationError(
      'An overlay file reached storage with a path outside the repository.',
    );
  const body = await tarOf(files);
  await store.create({
    blobKey: blobKey(key),
    body: Readable.from([body]),
    integrity: blobIntegrity({
      sha256: createHash('sha256').update(body).digest('hex'),
      byteCount: BigInt(body.byteLength),
    }),
    mediaType: 'application/x-tar',
  });
}

/** Forced requests reserve their version id in the event, so a retried write uses the same bytes and key. */
export async function writeOverlayOnce(
  store: BlobStore,
  key: string,
  files: readonly { readonly path: string; readonly content: string }[],
) {
  if (!files.every(({ path }) => isRepositoryPath(path)))
    throw new InvariantViolationError(
      'An overlay file reached storage with a path outside the repository.',
    );
  const body = await tarOf(files);
  const integrity = blobIntegrity({
    sha256: createHash('sha256').update(body).digest('hex'),
    byteCount: BigInt(body.byteLength),
  });
  try {
    await store.create({
      blobKey: blobKey(key),
      body: Readable.from([body]),
      integrity,
      mediaType: 'application/x-tar',
    });
  } catch (error) {
    if (!(error instanceof BlobConflictError)) throw error;
    const existing = await store.inspect({
      storageProfileId: store.profileId,
      blobKey: blobKey(key),
    });
    if (
      existing.state === 'available' &&
      existing.integrity.sha256 === integrity.sha256
    )
      return;
    throw error;
  }
}

async function tarOf(
  files: readonly { readonly path: string; readonly content: string }[],
): Promise<Buffer> {
  const archive = pack();
  for (const file of files)
    archive.entry(
      { name: file.path, type: 'file', mode: 0o644, mtime: new Date(0) },
      file.content,
    );
  archive.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of archive) chunks.push(chunk);
  return Buffer.concat(chunks);
}
