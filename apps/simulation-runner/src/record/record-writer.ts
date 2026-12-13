import { createHash } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { pipeline, type Readable } from 'node:stream';

import {
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import type { SimulationArtifactKind } from '@agentrail/contracts';
import { markSecrets } from '@agentrail/simulation-tokens';

import {
  seenSecretsFile,
  type RunWorkspace,
} from '../execution/run-workspace.js';

import {
  placeholderForms,
  readSeenSecrets,
  secretsIn,
} from './found-secrets.js';

/**
 * Puts the six things a run leaves behind into storage, one object per file,
 * and reports what it stored.
 *
 * One row per file rather than one per kind, because the agent's session
 * output is a directory and may hold several: a row per kind would need a
 * prefix and a count for that one kind and a key and a hash for the other
 * three, and every reader downstream would carry the special case.
 *
 * Nothing is stored twice, and the one derived file is the image's patch: git
 * may only run inside the container, so the API cannot derive it later.
 */
export interface StoredArtifact {
  readonly kind: SimulationArtifactKind;
  readonly storageKey: string;
  readonly byteCount: bigint;
  readonly sha256: string;
}

export interface StoredRecord {
  readonly artifacts: readonly StoredArtifact[];
  readonly problems: readonly string[];
}

export interface RecordRequest {
  /** `records/<run>/<execution>/`, decided by whoever launched the run. */
  readonly prefix: string;
  readonly workspace: RunWorkspace;
  /** Absent when the archive could not be produced; that is a problem, not a
   * reason to store nothing else. */
  readonly archivePath: string | undefined;
  /**
   * False when setup failed before the agent started: only what setup, the
   * network and the browser wrote is there to store, and no stream, stderr,
   * session or patch is missing from it.
   */
  readonly agentRan: boolean;
  /**
   * Asked between objects, and honoured by stopping. The caller uses it when
   * the run has stopped being this host's: every object written past that
   * moment sits under a prefix no database row will ever point at, so it can
   * be neither read through the API nor deleted with the run it belonged to.
   *
   * Between objects, never inside one: `create` is accepted only against the
   * digest and byte count of what is being written, so a stopped upload leaves
   * whole files or none, never half of one.
   */
  readonly stopWhen: () => boolean;
  /**
   * Every exact value the stored record must not hold -- the run token, the
   * key, the password -- as the API gave them. Each file goes through the
   * same-length marker on its way to storage (runtime LLD 9.3), on the pass
   * that hashes it and the pass that uploads it, so the digest and byte count
   * are those of what is stored. The video and screenshots are images and
   * are stored as they are. What the run picked up is added here
   * (`found-secrets.ts`).
   */
  readonly secretValues: readonly string[];
  /** The test key's placeholder, never masked; absent when the run has none. */
  readonly placeholder: string | undefined;
}

export function createRecordWriter(
  store: BlobStore,
): (request: RecordRequest) => Promise<StoredRecord> {
  return async (request) => {
    const problems: string[] = [];
    const planned = await planRecord(request, problems);
    // What the run picked up, beside what it was given: every value the
    // proxy saw sent, and every secret a text part holds by its shape, masked
    // in every file. Found in the parts a person reads, never the archive:
    // a repository's own fixtures are not the run's, and its history is
    // compressed past finding. The archive is masked with what was found.
    // A part that cannot be read for finding is not stored: it would go
    // unmasked. Its reason is a problem, as a failed store's is.
    const found = new Set(
      await readSeenSecrets(seenSecretsFile(request.workspace)),
    );
    const unread = new Set<PlannedFile>();
    for (const file of planned) {
      if (request.stopWhen()) break;
      if (isImage(file) || file.kind === 'workspace') continue;
      try {
        for (const value of await secretsIn(file.path)) found.add(value);
      } catch (error: unknown) {
        problems.push(`${file.key}: ${describe(error)}`);
        unread.add(file);
      }
    }
    const kept = new Set(placeholderForms(request.placeholder));
    const values = [
      ...request.secretValues,
      ...[...found].filter((value) => !kept.has(value)),
    ];

    // Bounded rather than all at once: a run places no ceiling on what it may
    // produce, and one long run's offloaded tool results are one file each, so
    // the set this walks over has no size anyone has promised.
    const stored = await mapWithLimit(
      planned.filter((file) => !unread.has(file)),
      CONCURRENT_STORES,
      request.stopWhen,
      async (file) => {
        try {
          return await storeOne(store, file, values);
        } catch (error: unknown) {
          problems.push(`${file.key}: ${describe(error)}`);
          return undefined;
        }
      },
    );

    return {
      artifacts: stored.filter((one) => one !== undefined),
      problems,
    };
  };
}

/** Enough to keep storage busy without holding a file handle per artifact. */
const CONCURRENT_STORES = 4;

async function mapWithLimit<In, Out>(
  items: readonly In[],
  limit: number,
  stopWhen: () => boolean,
  run: (item: In) => Promise<Out>,
): Promise<Array<Out | undefined>> {
  const results: Array<Out | undefined> = new Array<Out | undefined>(
    items.length,
  );
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (let index = next++; index < items.length; index = next++) {
        // Asked before each object rather than once before the loop, because
        // a record can be thousands of files and the whole of the upload is
        // the window. Every worker sees it, so they all drain together.
        if (stopWhen()) return;
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- index is bounded by items.length
        results[index] = await run(items[index]!);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

interface PlannedFile {
  readonly kind: SimulationArtifactKind;
  readonly path: string;
  readonly key: string;
}

async function planRecord(
  request: RecordRequest,
  problems: string[],
): Promise<PlannedFile[]> {
  const prefix = request.prefix.endsWith('/')
    ? request.prefix
    : `${request.prefix}/`;
  const root = request.workspace.root;

  const planned: PlannedFile[] = [
    ...(request.agentRan
      ? ([
          {
            kind: 'stream',
            path: join(root, 'stream.jsonl'),
            key: `${prefix}stream.jsonl`,
          },
          {
            kind: 'stderr',
            path: join(root, 'stderr.log'),
            key: `${prefix}stderr.log`,
          },
        ] as const)
      : []),
    {
      kind: 'network',
      path: join(root, 'network.jsonl'),
      key: `${prefix}network.jsonl`,
    },
  ];
  if (request.archivePath !== undefined) {
    planned.push({
      kind: 'workspace',
      path: request.archivePath,
      key: `${prefix}workspace.tar`,
    });
  }

  // What `argus-setup` printed, written by this process into the run's root,
  // where no container can reach. Each is there only when its step ran.
  for (const [kind, name] of [
    ['setup', 'setup.jsonl'],
    ['state_read', 'state-read.json'],
  ] as const) {
    const path = join(root, name);
    if (await isPresent(path, problems)) {
      planned.push({ kind, path, key: `${prefix}${name}` });
    }
  }

  // What the browser container recorded, and the image digest this process
  // wrote beside it once the browser had stopped. The browser container
  // writes this folder, so it is read as `session/` is: only a real
  // directory, each entry by its own type.
  const browserRoot = request.workspace.browser;
  const browser = await lstat(browserRoot).catch((error: unknown) => {
    problems.push(`${browserRoot}: ${describe(error)}`);
    return undefined;
  });
  if (browser !== undefined && !browser.isDirectory()) {
    problems.push(
      `${browserRoot}: not a directory, so nothing in it was stored`,
    );
  } else if (browser !== undefined) {
    for (const path of await listFiles(browserRoot, problems)) {
      planned.push({
        kind: 'browser',
        path,
        key: `${prefix}browser/${relative(browserRoot, path).split(sep).join(posix.sep)}`,
      });
    }
  }

  if (!request.agentRan) return planned;

  // The agent's changes as one patch, which the image computed with git inside
  // the container. Never on this host: git in a repository the agent could
  // rewrite would run the agent's own git configuration here. It is derived,
  // so an image that wrote none leaves the record complete; and like every
  // file under `/output` it is taken only when it is a regular file.
  const diffPath = join(root, 'output', 'changes.diff');
  const diff = await lstat(diffPath).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    problems.push(`${diffPath}: ${describe(error)}`);
    return undefined;
  });
  if (diff?.isFile()) {
    planned.push({
      kind: 'diff',
      path: diffPath,
      key: `${prefix}changes.diff`,
    });
  } else if (diff) {
    problems.push(`${diffPath}: not a regular file, so it was not stored`);
  }

  // Whatever the image chose to put in `/output/session/`, at the paths it
  // chose. What is worth keeping differs per agent and the runner does not
  // know which agent it ran, so it collects the directory blindly and
  // preserves the shape it was given.
  // Both images create this directory as their entrypoint starts, so an EMPTY
  // one means the agent wrote nothing about its session -- which is not a
  // fault -- while an ABSENT one means the entrypoint never ran at all. A
  // container ended part-way still has the directory: whether the image
  // finished copying into it is its `session-collected` mark, which
  // `executeRun` weighs. The difference is the whole point: a record
  // that is short has to say so. This function runs only after a container
  // has run.
  //
  // Looked at, never through. The agent writes `/output` as freely as the
  // image does and can swap this directory for a link, which a listing
  // follows on this host: pointed at the directory every run here is kept in,
  // it stores all of them as this run's record. So only a real directory is
  // listed, and inside it each entry is taken by its own type.
  const sessionRoot = join(root, 'output', 'session');
  let session: Stats;
  try {
    session = await lstat(sessionRoot);
  } catch (error: unknown) {
    // Only a directory that is not there is absent. Any other error -- one we
    // cannot read, a failing disk -- is no evidence that the container never
    // copied its session out, so it is reported as itself.
    problems.push(
      isMissing(error)
        ? 'the container never copied its session files out, so the agent transcript and any offloaded tool results are not here'
        : `${sessionRoot}: ${describe(error)}`,
    );
    return planned;
  }
  if (!session.isDirectory()) {
    problems.push(
      `${sessionRoot}: not a directory, so nothing in it was stored`,
    );
    return planned;
  }
  for (const path of await listFiles(sessionRoot, problems)) {
    planned.push({
      kind: 'session',
      path,
      key: `${prefix}session/${relative(sessionRoot, path).split(sep).join(posix.sep)}`,
    });
  }
  return planned;
}

async function listFiles(
  directory: string,
  problems: string[],
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error: unknown) {
    // An agent that writes nothing about its own session simply produced
    // nothing, and absence is not an error. Anything else -- a directory we
    // cannot read, a failing disk -- is, and swallowing it would drop session
    // files while still calling the record complete.
    if (isMissing(error)) return [];
    problems.push(`${directory}: ${describe(error)}`);
    return [];
  }

  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return listFiles(path, problems);
      if (entry.isFile()) return [path];
      // Not a directory and not a regular file: a socket, a fifo, a dangling
      // link. We cannot store it, so the record is short by one thing and
      // says which.
      problems.push(`${path}: not a regular file, so it was not stored`);
      return [];
    }),
  );
  return found.flat();
}

async function storeOne(
  store: BlobStore,
  file: PlannedFile,
  secretValues: readonly string[],
): Promise<StoredArtifact> {
  // The marker never changes a file's length, so its size on disk is the
  // stored object's.
  const { size } = await stat(file.path);
  const read = (): Readable => {
    if (isImage(file)) return createReadStream(file.path);
    const marked = markSecrets(secretValues);
    // A failed read destroys the marker with the same error, which whoever is
    // reading it then sees: the callback has nothing left to do.
    pipeline(createReadStream(file.path), marked, () => undefined);
    return marked;
  };
  // Hashed in its own pass rather than buffered, because a run may produce a
  // workspace of any size and nothing places a ceiling on it. Storage wants
  // the digest before the first byte, so there is no way to do this in one.
  const sha256 = await hashStream(read());
  const key = blobKey(file.key);

  await store.create({
    blobKey: key,
    body: read(),
    integrity: blobIntegrity({ sha256, byteCount: BigInt(size) }),
    mediaType: mediaTypeFor(file),
  });

  return {
    kind: file.kind,
    storageKey: key,
    byteCount: BigInt(size),
    sha256,
  };
}

async function hashStream(bytes: Readable): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of bytes) {
    digest.update(chunk as Buffer);
  }
  return digest.digest('hex');
}

/** The browser's video and screenshots, which the marker does not scan. */
function isImage(file: PlannedFile): boolean {
  return (
    file.kind === 'browser' &&
    (file.path.endsWith('.mp4') || file.path.endsWith('.png'))
  );
}

/** A regular file there; absent is not a problem, anything else is. */
async function isPresent(path: string, problems: string[]): Promise<boolean> {
  try {
    const found = await lstat(path);
    if (found.isFile()) return true;
    problems.push(`${path}: not a regular file, so it was not stored`);
    return false;
  } catch (error: unknown) {
    if (!isMissing(error)) problems.push(`${path}: ${describe(error)}`);
    return false;
  }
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

function mediaTypeFor(file: PlannedFile): string {
  switch (file.kind) {
    case 'stream':
    case 'network':
    case 'setup':
      return 'application/x-ndjson';
    // `state-read.json`, and the API's `simulated-user/<n>.json`.
    case 'state_read':
    case 'simulated_user':
      return 'application/json';
    // `browser/`: the video, the page and command logs, the screenshots.
    case 'browser':
      if (file.path.endsWith('.mp4')) return 'video/mp4';
      if (file.path.endsWith('.png')) return 'image/png';
      if (file.path.endsWith('.jsonl')) return 'application/x-ndjson';
      return 'application/octet-stream';
    case 'stderr':
      return 'text/plain; charset=utf-8';
    case 'workspace':
      return 'application/x-tar';
    case 'diff':
      return 'text/x-diff; charset=utf-8';
    case 'session':
      // The agent chose these files and we do not read them, so the extension
      // is all we know and octet-stream is the honest fallback.
      if (file.path.endsWith('.jsonl')) return 'application/x-ndjson';
      if (file.path.endsWith('.json')) return 'application/json';
      if (file.path.endsWith('.txt') || file.path.endsWith('.log')) {
        return 'text/plain; charset=utf-8';
      }
      return 'application/octet-stream';
  }
}
