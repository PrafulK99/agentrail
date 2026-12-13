import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline, type Readable } from 'node:stream';

import {
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import {
  SDK_SETUP_COMMITS_FILE,
  SDK_SETUP_COMMITS_MAX_BYTES,
  SDK_SETUP_FILE_MAX_BYTES,
  SDK_SETUP_FILES_FOLDER,
  SDK_SETUP_REPORT_MAX_BYTES,
  sdkSetupCommitsSchema,
  type SdkSetupCommit,
} from '@agentrail/contracts';
import { markSecrets } from '@agentrail/simulation-tokens';

/**
 * The trusted half of what an SDK setup leaves: read on this host once every
 * container of the attempt has gone, so nothing can change a file between
 * the check and the read, and stored under the attempt's `setup-records/`
 * prefix for the API's publish. Everything here was written by the agent or by a container
 * running the agent's repository, so a file is read only where it is a
 * regular file, never through a link, and within its bound.
 *
 * Every stored byte is masked first (`markSecrets`), with the run token and
 * every value in a known secret's shape found in any stored file
 * (`found-secrets.ts`), so `setup-records/` holds no secret. The marker that
 * stands where one was is what the publish refuses (`secret_found`), so a
 * masked secret is never committed to a customer's pull request. Never by
 * entropy: a guess that takes a commit's id for a key would break the commits.
 */

/** A file one of the attempt's containers wrote, or why it is not used. */
type Found =
  | { readonly kind: 'file'; readonly size: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'not_a_file' };

async function found(path: string): Promise<Found> {
  try {
    const stats = await lstat(path);
    return stats.isFile()
      ? { kind: 'file', size: stats.size }
      : { kind: 'not_a_file' };
  } catch (error: unknown) {
    if (isMissing(error)) return { kind: 'absent' };
    throw error;
  }
}

function words(file: Exclude<Found, { kind: 'file' }>): string {
  return file.kind === 'absent' ? 'absent' : 'not a regular file';
}

/** Opened only as itself: a link swapped in at the last moment is refused. */
const NO_FOLLOW = constants.O_RDONLY | constants.O_NOFOLLOW;

/**
 * The agent's `report.json` as text, for the report route, which scans it
 * for secrets before it parses it. Null when there is none to send: absent,
 * not a regular file, or past the route's bound, each of which the API ends
 * `no_result` as it ends a missing one. `why` says which, for the log.
 */
export async function readAgentReport(
  path: string,
): Promise<{ readonly text: string | null; readonly why?: string }> {
  const report = await found(path);
  if (report.kind === 'absent') return { text: null, why: 'absent' };
  if (report.kind === 'not_a_file')
    return { text: null, why: 'not a regular file' };
  if (report.size > SDK_SETUP_REPORT_MAX_BYTES)
    return { text: null, why: `${String(report.size)} bytes, past its bound` };
  const bytes = await readFile(path, { flag: NO_FOLLOW });
  return { text: bytes.toString('utf8') };
}

/** The commits the collector wrote, checked, or why they cannot be used. */
export type CollectedOutput =
  | {
      readonly kind: 'collected';
      readonly commits: readonly SdkSetupCommit[];
      /** Each written file's blob id, and where its bytes are on this host. */
      readonly files: ReadonlyMap<string, string>;
    }
  | { readonly kind: 'unusable'; readonly why: string };

/**
 * `commits.json` and `files/<blob>` from the collector's folder, in the
 * contract's shape and bounds, with every file a change names. Unusable
 * output is stored as nothing, which the publish ends `no_result`: a
 * container running the agent's repository wrote it.
 */
export async function readCollected(folder: string): Promise<CollectedOutput> {
  const commitsPath = join(folder, SDK_SETUP_COMMITS_FILE);
  const commitsFile = await found(commitsPath);
  if (commitsFile.kind !== 'file')
    return { kind: 'unusable', why: `commits.json is ${words(commitsFile)}` };
  if (commitsFile.size > SDK_SETUP_COMMITS_MAX_BYTES)
    return { kind: 'unusable', why: 'commits.json is past its bound' };
  let value: unknown;
  try {
    value = JSON.parse(
      await readFile(commitsPath, { encoding: 'utf8', flag: NO_FOLLOW }),
    );
  } catch (error: unknown) {
    if (error instanceof SyntaxError)
      return { kind: 'unusable', why: 'commits.json is not JSON' };
    throw error;
  }
  const parsed = sdkSetupCommitsSchema.safeParse(value);
  if (!parsed.success)
    return { kind: 'unusable', why: 'commits.json is not in its shape' };

  // The folder the blobs are in, itself: a link there would lead each read
  // below somewhere else on this host.
  const filesFolder = join(folder, SDK_SETUP_FILES_FOLDER);
  const blobs = new Set(
    parsed.data.flatMap(({ changes }) =>
      changes
        // Publish refuses links and submodules without reading a file.
        .filter(
          ({ mode }) => mode !== null && mode !== '120000' && mode !== '160000',
        )
        .map(({ blob }) => blob)
        .filter((blob) => blob !== null),
    ),
  );
  const files = new Map<string, string>();
  if (blobs.size > 0) {
    const stats = await lstat(filesFolder).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (stats === undefined || !stats.isDirectory())
      return { kind: 'unusable', why: 'files/ is not a folder' };
  }
  for (const blob of blobs) {
    const path = join(filesFolder, blob);
    // One at a time: a commit can name thousands, and each is a stat.
    const file = await found(path);
    if (file.kind !== 'file')
      return { kind: 'unusable', why: `files/${blob} is ${words(file)}` };
    if (file.size > SDK_SETUP_FILE_MAX_BYTES + 1)
      return { kind: 'unusable', why: `files/${blob} is past its bound` };
    files.set(blob, path);
  }
  return { kind: 'collected', commits: parsed.data, files };
}

/** One file to store: where it is on this host, and its name under the prefix. */
export interface SetupRecordFile {
  readonly path: string;
  readonly name: string;
  readonly mediaType: string;
}

/**
 * Stores `files` under `prefix`, masked, in the order given, stopping between
 * two files once `stopWhen` says the attempt is no longer this host's. Each
 * file's failure is a problem of its own and the rest are still stored,
 * except that `last` is stored only when everything before it was: the
 * publish reads it first, so its presence promises the rest is there.
 */
export async function storeSetupRecord(input: {
  readonly store: BlobStore;
  readonly prefix: string;
  readonly files: readonly SetupRecordFile[];
  readonly last?: SetupRecordFile;
  /**
   * Every value no stored byte may hold: the run token, and each secret in a
   * known shape found in any file the attempt stores (`secretsIn`).
   */
  readonly secretValues: readonly string[];
  readonly stopWhen: () => boolean;
}): Promise<{ readonly stored: number; readonly problems: readonly string[] }> {
  const all =
    input.last === undefined ? input.files : [...input.files, input.last];
  const problems: string[] = [];
  let stored = 0;
  for (const file of all) {
    if (input.stopWhen()) break;
    if (file === input.last && problems.length > 0) break;
    try {
      // One at a time, in order: `last` must follow everything before it.
      await storeOne(input.store, input.prefix, file, input.secretValues);
      stored += 1;
    } catch (error: unknown) {
      problems.push(`${file.name}: ${describe(error)}`);
    }
  }
  return { stored, problems };
}

async function storeOne(
  store: BlobStore,
  prefix: string,
  file: SetupRecordFile,
  values: readonly string[],
): Promise<void> {
  const { size } = await lstat(file.path);
  // The marker keeps every byte where it was, so the size is the stored one.
  const read = async (): Promise<Readable> => {
    const handle = await open(file.path, NO_FOLLOW);
    const marked = markSecrets(values);
    pipeline(handle.createReadStream(), marked, () => undefined);
    return marked;
  };
  const digest = createHash('sha256');
  for await (const chunk of await read()) digest.update(chunk as Buffer);
  await store.create({
    blobKey: blobKey(`${prefix}${file.name}`),
    body: await read(),
    integrity: blobIntegrity({
      sha256: digest.digest('hex'),
      byteCount: BigInt(size),
    }),
    mediaType: file.mediaType,
  });
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
