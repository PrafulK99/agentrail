/**
 * The one upload at the end of a brand discovery attempt: every file of the
 * record, each with every secret replaced first, then the report. A long
 * secret is replaced wherever its bytes are; a short one only in the fields
 * of a JSON lines file that hold it (attempt-masking.ts).
 *
 * Nothing leaves the machine before this runs, so a secret the recorder
 * learned late -- a key shown in a page one step before the agent saved it
 * -- is replaced in what was written earlier too. Text files pass through
 * the runner's same-length marker; the video and screenshots are images and
 * go as they are, as a run's do.
 *
 * The attempt's token is not here: the sandbox's network puts it on calls to
 * the attempt's own routes.
 */

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, relative, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { ATTEMPT_RECORD_PARTS } from '@agentrail/contracts';
import { markSecrets } from '@agentrail/simulation-tokens';

import { maskJsonLines, maskLine } from './attempt-masking.ts';

export type AttemptPart = (typeof ATTEMPT_RECORD_PARTS)[number];

export interface RecordFile {
  /** Its name under the attempt's prefix: `stream.jsonl`, `browser/video.mp4`. */
  readonly name: string;
  readonly path: string;
  readonly part: AttemptPart;
}

/** As the journeys recorder waits between tries to reach the API. */
export const RETRY_MS = 2_000;

/** What the record is masked by: `recordSecrets`, and the mail answers given. */
export interface RecordMask {
  /** 14 bytes or more: replaced wherever they appear. */
  readonly global: readonly string[];
  /** Shorter: masked in place in a JSON line's fields only. */
  readonly short: readonly string[];
  /** Each `read_mail` answer's text, as the agent was given it. */
  readonly mailAnswers: ReadonlySet<string>;
}
/** Images: stored as they are. Every other file is text and is masked. */
const BINARY = /\.(?:mp4|png)$/u;

async function filesUnder(root: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(root, { withFileTypes: true }).catch(
    (error: unknown) => {
      // A part that was never written has no folder.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return [];
      throw error;
    },
  );
  for (const entry of entries) {
    const path = join(root, entry.name);
    // Each entry by its own type: a link is never followed.
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else if (entry.isFile()) found.push(path);
  }
  return found.sort();
}

/**
 * The files to upload: the record folder's own files, the browser's folder
 * under `browser/`, and the agent's session files under `session/`.
 */
export async function planRecord(folders: {
  readonly record: string;
  readonly browser: string | undefined;
  readonly session: string;
}): Promise<RecordFile[]> {
  const planned: RecordFile[] = [];
  for (const [name, part] of [
    ['stream.jsonl', 'stream'],
    ['stderr.log', 'stderr'],
    ['network.jsonl', 'network'],
    ['setup.jsonl', 'setup'],
  ] as const) {
    const path = join(folders.record, name);
    const found = await lstat(path).catch((error: unknown) => {
      // A file the attempt never wrote (no setup step, an agent that never
      // started) is simply not part of this record.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return undefined;
      throw error;
    });
    if (found?.isFile() === true) planned.push({ name, path, part });
  }
  const under = async (root: string, prefix: string, part: AttemptPart) => {
    for (const path of await filesUnder(root))
      planned.push({
        name: `${prefix}/${relative(root, path).split(sep).join(posix.sep)}`,
        path,
        part,
      });
  };
  if (folders.browser !== undefined)
    await under(folders.browser, 'browser', 'browser');
  await under(folders.session, 'session', 'session');
  return planned;
}

/** Counts and hashes what passes through it. */
function measured(): Transform & { sha256(): string; bytes(): number } {
  const hash = createHash('sha256');
  let bytes = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  });
  return Object.assign(stream, {
    sha256: () => hash.digest('hex'),
    bytes: () => bytes,
  });
}

type Sent = 'stored' | 'refused' | { readonly said: string };

/**
 * Sends until the API answers: an unreachable API or a 5xx (a deploy, say)
 * is tried again; 401 and 409 mean the attempt takes nothing more; any other
 * answer is the API's refusal of this one request.
 */
async function send(request: () => Promise<Response>): Promise<Sent> {
  for (;;) {
    let response: Response;
    try {
      response = await request();
    } catch (error) {
      // `fetch` fails with a TypeError when the API is unreachable.
      if (!(error instanceof TypeError)) throw error;
      await delay(RETRY_MS);
      continue;
    }
    if (response.ok) return 'stored';
    if (response.status === 401 || response.status === 409) return 'refused';
    if (response.status >= 500) {
      await delay(RETRY_MS);
      continue;
    }
    return { said: `the API answered ${String(response.status)}` };
  }
}

export interface UploadOutcome {
  /** The parts with a file the API would not take, and why. */
  readonly problems: ReadonlyMap<AttemptPart, string>;
  /** The API takes nothing more from this attempt: stop. */
  readonly refused: boolean;
}

export async function uploadRecord(input: {
  readonly files: readonly RecordFile[];
  readonly mask: RecordMask;
  /** `<api origin>/internal/brand-attempts/<attempt id>` */
  readonly attemptUrl: string;
}): Promise<UploadOutcome> {
  const problems = new Map<AttemptPart, string>();
  const staging = await mkdtemp(join(tmpdir(), 'attempt-record-'));
  try {
    for (const [index, file] of input.files.entries()) {
      // Masked into a file of its own first, so the digest and the size
      // sent with it are those of what is stored.
      const staged = join(staging, String(index));
      const measure = measured();
      // No secret to look for in an image: it goes through as it is. A JSON
      // lines file has its short values masked in place first.
      const binary = BINARY.test(file.name);
      const source =
        !binary && file.name.endsWith('.jsonl') && input.mask.short.length > 0
          ? Readable.from([
              maskJsonLines(
                await readFile(file.path, 'utf8'),
                input.mask.short,
                input.mask.mailAnswers,
              ),
            ])
          : createReadStream(file.path);
      await pipeline(
        source,
        markSecrets(binary ? [] : input.mask.global),
        measure,
        createWriteStream(staged),
      );
      const sha256 = measure.sha256();
      const body = await openAsBlob(staged);
      const sent = await send(() =>
        fetch(
          `${input.attemptUrl}/record/${file.name.split('/').map(encodeURIComponent).join('/')}`,
          {
            method: 'PUT',
            headers: {
              'content-type': 'application/octet-stream',
              'x-argus-sha256': sha256,
            },
            body,
          },
        ),
      );
      await rm(staged);
      if (sent === 'refused') return { problems, refused: true };
      if (sent !== 'stored' && !problems.has(file.part))
        problems.set(file.part, `${file.name}: ${sent.said}`);
    }
    return { problems, refused: false };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** The report, with every secret replaced, as the files were. */
export async function sendReport(input: {
  readonly report: unknown;
  readonly mask: RecordMask;
  /** The report's closed values, never masked: a closed value is no secret. */
  readonly closed: ReadonlySet<string>;
  readonly attemptUrl: string;
}): Promise<Sent> {
  const chunks: Buffer[] = [];
  await pipeline(
    Readable.from([
      Buffer.from(
        maskLine(
          JSON.stringify(input.report),
          input.mask.short.filter((value) => !input.closed.has(value)),
          input.mask.mailAnswers,
        ),
      ),
    ]),
    markSecrets(input.mask.global),
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        chunks.push(chunk);
        done();
      },
    }),
  );
  const body = Buffer.concat(chunks);
  return send(() =>
    fetch(`${input.attemptUrl}/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }),
  );
}
