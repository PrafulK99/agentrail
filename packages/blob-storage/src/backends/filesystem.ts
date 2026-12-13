import { consumeBlobBody, storedIntegrity } from '../internal/integrity.js';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import {
  chmod,
  lstat,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import {
  blobIntegrity,
  blobKey,
  type BlobBody,
  type BlobReadOptions,
  type BlobInspection,
  type BlobIntegrity,
  type BlobKey,
  type BlobLocator,
  type BlobStore,
  type StorageProfileId,
} from '../domain.js';
import {
  BlobConflictError,
  BlobIntegrityError,
  BlobInvalidInputError,
  BlobNotFoundError,
  BlobStoreConfigurationError,
} from '../errors.js';

// eslint-disable-next-line argus/no-version-suffix -- stored format: metadata files written today are read back by later versions of this code
interface StoredMetadataV1 {
  readonly schemaVersion: 1;
  readonly sha256: string;
  readonly byteCount: string;
  readonly mediaType: string;
}

export interface FilesystemBlobStoreConfiguration {
  readonly profileId: StorageProfileId;
  readonly rootDirectory: string;
  readonly publicationPermissions?: {
    readonly directoryMode: number;
    readonly fileMode: number;
  };
  /** Narrow fault-injection seam for backend read-back verification tests. */
  readonly verificationHooks?: {
    readonly beforeReadBack?: (locator: BlobLocator) => void | Promise<void>;
    readonly afterReadBack?: (locator: BlobLocator) => void | Promise<void>;
  };
}

export function filesystemObjectDirectory(root: string, key: BlobKey): string {
  const directory = resolve(root, 'objects', ...key.split('/'));
  const objectRoot = resolve(root, 'objects');
  if (directory === objectRoot || !directory.startsWith(`${objectRoot}${sep}`))
    throw new BlobInvalidInputError('blobKey', 'Invalid blob key');
  return directory;
}

function locator(profileId: StorageProfileId, key: BlobKey): BlobLocator {
  return { storageProfileId: profileId, blobKey: key };
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

function isExistingTarget(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'EEXIST' || error.code === 'ENOTEMPTY')
  );
}

async function ensureRealDirectory(path: string, mode: number): Promise<void> {
  let created = false;
  try {
    await mkdir(path, { mode });
    created = true;
  } catch (error) {
    if (!isExistingTarget(error)) throw error;
  }
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new BlobConflictError();
  }
  if (created) await chmod(path, mode);
}

async function ensureRealDirectoryTree(
  root: string,
  destination: string,
  mode: number,
): Promise<void> {
  const relativeDestination = relative(root, destination);
  if (
    relativeDestination === '..' ||
    relativeDestination.startsWith(`..${sep}`) ||
    isAbsolute(relativeDestination)
  ) {
    throw new BlobConflictError();
  }
  let current = root;
  for (const segment of relativeDestination.split(sep).filter(Boolean)) {
    current = join(current, segment);
    await ensureRealDirectory(current, mode);
  }
}

async function createLink(source: string, destination: string): Promise<void> {
  try {
    await link(source, destination);
  } catch (error) {
    if (!isExistingTarget(error)) throw error;
  }
}

async function hashFile(
  path: string,
  options?: BlobReadOptions,
): Promise<BlobIntegrity> {
  const hash = createHash('sha256');
  let byteCount = 0n;
  for await (const value of createReadStream(
    path,
    options,
  ) as AsyncIterable<unknown>) {
    if (!(value instanceof Uint8Array)) throw new BlobIntegrityError();
    const chunk = value;
    hash.update(chunk);
    byteCount += BigInt(chunk.length);
  }
  return blobIntegrity({ sha256: hash.digest('hex'), byteCount });
}

/** Stored metadata that is not JSON was not written by this package. */
function parseStoredJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new BlobIntegrityError({ cause: error });
    throw error;
  }
}

function parseMetadata(value: string): StoredMetadataV1 {
  const parsed = parseStoredJson(value);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('schemaVersion' in parsed) ||
    parsed.schemaVersion !== 1 ||
    !('sha256' in parsed) ||
    typeof parsed.sha256 !== 'string' ||
    !('byteCount' in parsed) ||
    typeof parsed.byteCount !== 'string' ||
    !/^(0|[1-9][0-9]*)$/.test(parsed.byteCount) ||
    !('mediaType' in parsed) ||
    typeof parsed.mediaType !== 'string' ||
    parsed.mediaType.length < 1 ||
    parsed.mediaType.length > 255
  ) {
    throw new BlobIntegrityError();
  }
  storedIntegrity({
    sha256: parsed.sha256,
    byteCount: BigInt(parsed.byteCount),
  });
  return parsed as StoredMetadataV1;
}

async function fsyncPath(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeStagedBody(input: {
  readonly stage: string;
  readonly body: BlobBody;
  readonly integrity: BlobIntegrity;
  readonly mediaType: string;
  readonly fileMode: number;
  readonly options?: BlobReadOptions;
}): Promise<void> {
  const bodyPath = join(input.stage, 'body');
  const handle = await open(bodyPath, 'wx', 0o600);
  const hash = createHash('sha256');
  let byteCount = 0n;
  try {
    for await (const chunk of consumeBlobBody(input.body, input.options)) {
      hash.update(chunk);
      byteCount += BigInt(chunk.length);
      if (byteCount > input.integrity.byteCount) throw new BlobIntegrityError();
      await handle.write(chunk);
    }
    await handle.chmod(input.fileMode);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (
    byteCount !== input.integrity.byteCount ||
    hash.digest('hex') !== input.integrity.sha256
  ) {
    throw new BlobIntegrityError();
  }
  const metadata: StoredMetadataV1 = {
    schemaVersion: 1,
    sha256: input.integrity.sha256,
    byteCount: input.integrity.byteCount.toString(),
    mediaType: input.mediaType,
  };
  const metadataPath = join(input.stage, 'metadata.json');
  await writeFile(metadataPath, JSON.stringify(metadata), {
    encoding: 'utf8',
    flag: 'wx',
    mode: input.fileMode,
  });
  await fsyncPath(metadataPath);
  await fsyncPath(input.stage);
}

/** Where a body is written before it is linked into place. */
const UPLOADS = '.uploads';

async function ensureSafeRoot(rootDirectory: string): Promise<string> {
  if (!isAbsolute(rootDirectory)) {
    throw new BlobStoreConfigurationError(
      'rootDirectory',
      'Filesystem blob root must be absolute',
    );
  }
  await mkdir(rootDirectory, { recursive: true, mode: 0o700 });
  const requestedRootStat = await lstat(rootDirectory);
  if (!requestedRootStat.isDirectory() || requestedRootStat.isSymbolicLink()) {
    throw new BlobStoreConfigurationError(
      'rootDirectory',
      'Filesystem blob root must be a real directory',
    );
  }
  const root = await realpath(rootDirectory);
  const rootStat = await lstat(root);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (rootStat.mode & 0o777) !== 0o700 ||
    (process.getuid && rootStat.uid !== process.getuid())
  ) {
    throw new BlobStoreConfigurationError(
      'rootDirectory',
      'Filesystem blob root has unsafe ownership or permissions',
    );
  }
  await mkdir(join(root, 'objects'), { recursive: true, mode: 0o700 });
  await mkdir(join(root, UPLOADS), { recursive: true, mode: 0o700 });
  return root;
}

/**
 * Every published object under `directory`, at any depth. An object is a
 * directory holding its `metadata.json`, which is linked last, so one still
 * being written is not listed.
 */
async function objectsUnder(directory: string, key: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const nested = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const child = join(directory, entry.name);
        const childKey = `${key}/${entry.name}`;
        const [published, below] = await Promise.all([
          isPublished(child),
          objectsUnder(child, childKey),
        ]);
        return published ? [childKey, ...below] : below;
      }),
  );
  return nested.flat();
}

async function isPublished(directory: string): Promise<boolean> {
  try {
    return (await lstat(join(directory, 'metadata.json'))).isFile();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export async function createFilesystemBlobStore(
  configuration: FilesystemBlobStoreConfiguration,
): Promise<BlobStore> {
  let root: string;
  try {
    root = await ensureSafeRoot(configuration.rootDirectory);
  } catch (error) {
    // The cause says which check failed, or which system call.
    throw new BlobStoreConfigurationError(
      'rootDirectory',
      'Filesystem blob store initialization failed',
      { cause: error },
    );
  }
  const profileId = configuration.profileId;
  const publicationPermissions = configuration.publicationPermissions ?? {
    directoryMode: 0o700,
    fileMode: 0o600,
  };
  if (
    !Number.isSafeInteger(publicationPermissions.directoryMode) ||
    publicationPermissions.directoryMode < 0 ||
    publicationPermissions.directoryMode > 0o777 ||
    (publicationPermissions.directoryMode & 0o700) !== 0o700 ||
    !Number.isSafeInteger(publicationPermissions.fileMode) ||
    publicationPermissions.fileMode < 0 ||
    publicationPermissions.fileMode > 0o777 ||
    (publicationPermissions.fileMode & 0o600) !== 0o600
  ) {
    throw new BlobStoreConfigurationError(
      'publicationPermissions',
      'Invalid filesystem publication permissions',
    );
  }

  const assertProfile = (location: BlobLocator): void => {
    if (location.storageProfileId !== profileId) {
      throw new BlobNotFoundError();
    }
  };

  const inspect = async (
    location: BlobLocator,
    options?: BlobReadOptions,
  ): Promise<BlobInspection> => {
    options?.signal?.throwIfAborted();
    assertProfile(location);
    const directory = filesystemObjectDirectory(root, location.blobKey);
    try {
      const metadata = parseMetadata(
        await readFile(join(directory, 'metadata.json'), {
          encoding: 'utf8',
          ...options,
        }),
      );
      const actual = await hashFile(join(directory, 'body'), options);
      if (
        actual.sha256 !== metadata.sha256 ||
        actual.byteCount !== BigInt(metadata.byteCount)
      ) {
        throw new BlobIntegrityError();
      }
      return {
        state: 'available',
        integrity: actual,
        mediaType: metadata.mediaType,
      };
    } catch (error) {
      if (isMissing(error)) return { state: 'absent' };
      throw error;
    }
  };

  return {
    profileId,
    inspect,
    list: async (folder, options) => {
      options?.signal?.throwIfAborted();
      const keys = await objectsUnder(
        filesystemObjectDirectory(root, folder),
        folder,
      );
      // S3's order: by the keys' bytes.
      return keys
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .map((key) => blobKey(key));
    },
    read: async (location, options) => {
      assertProfile(location);
      const inspection = await inspect(location, options);
      if (inspection.state === 'absent') throw new BlobNotFoundError();
      return createReadStream(
        join(filesystemObjectDirectory(root, location.blobKey), 'body'),
        options,
      );
    },
    create: async (input, options) => {
      const signal = options?.signal;
      try {
        signal?.throwIfAborted();
        if (input.mediaType.length < 1 || input.mediaType.length > 255) {
          throw new BlobInvalidInputError(
            'mediaType',
            'Invalid blob media type',
          );
        }
        const destination = filesystemObjectDirectory(root, input.blobKey);
        const destinationParent = resolve(destination, '..');
        await ensureRealDirectoryTree(
          join(root, 'objects'),
          destinationParent,
          publicationPermissions.directoryMode,
        );
        const stage = await mkdtemp(join(root, UPLOADS, 'upload-'));
        try {
          await writeStagedBody({
            stage,
            fileMode: publicationPermissions.fileMode,
            ...input,
            ...(options ? { options } : {}),
          });
          signal?.throwIfAborted();
          await ensureRealDirectory(
            destination,
            publicationPermissions.directoryMode,
          );
          // A link never replaces an existing inode, so of two creators of one
          // key exactly one body lands; the other is compared against it.
          await createLink(join(stage, 'body'), join(destination, 'body'));
          const existingBody = await hashFile(
            join(destination, 'body'),
            options,
          );
          if (
            existingBody.sha256 !== input.integrity.sha256 ||
            existingBody.byteCount !== input.integrity.byteCount
          ) {
            throw new BlobConflictError();
          }
          // Metadata is the publication marker and is linked only after the body
          // is durably present.
          await createLink(
            join(stage, 'metadata.json'),
            join(destination, 'metadata.json'),
          );
          const publishedLocator = locator(profileId, input.blobKey);
          await configuration.verificationHooks?.beforeReadBack?.(
            publishedLocator,
          );
          const published = await inspect(publishedLocator, options);
          if (
            published.state !== 'available' ||
            published.integrity.sha256 !== input.integrity.sha256 ||
            published.integrity.byteCount !== input.integrity.byteCount
          ) {
            throw new BlobConflictError();
          }
          await configuration.verificationHooks?.afterReadBack?.(
            publishedLocator,
          );
          signal?.throwIfAborted();
          await fsyncPath(destination);
          await fsyncPath(destinationParent);
          return {
            locator: publishedLocator,
            integrity: input.integrity,
            verification: {
              state: 'backend_read_back_verified',
              integrity: input.integrity,
            },
          };
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      } catch (error: unknown) {
        // A create aborted before consumeBlobBody took over leaves the body open.
        if (signal?.aborted && input.body instanceof Readable) {
          input.body.destroy();
          // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: closing the aborted body; the abort error is rethrown below and must not be replaced
          await finished(input.body, { cleanup: true }).catch(() => undefined);
        }
        throw error;
      }
    },
  };
}
