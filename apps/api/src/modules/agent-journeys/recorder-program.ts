import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What a journey's sandbox is given to run: the recorder and its one package. */
export interface RecorderProgram {
  readonly fileName: string;
  readonly source: Buffer;
  readonly dependencies: Readonly<Record<string, string>>;
}

/**
 * The recorder's one package, installed in the sandbox at exactly this
 * version. The API never loads it: it is the API's development dependency
 * only so the recorder type-checks, at the same version (a test holds the
 * two together).
 */
export const RECORDER_DEPENDENCIES: Readonly<Record<string, string>> = {
  'http-mitm-proxy': '1.1.0',
};

/**
 * The recorder as this API holds it: `recorder.js` compiled beside this file
 * when deployed, `recorder.ts` in development, which the sandbox's Node runs
 * by stripping its types. Read once, at start-up.
 */
export async function loadRecorderProgram(): Promise<RecorderProgram> {
  const extension = extname(fileURLToPath(import.meta.url));
  return {
    fileName: `recorder${extension}`,
    source: await readFile(
      new URL(`./sandbox/recorder${extension}`, import.meta.url),
    ),
    dependencies: RECORDER_DEPENDENCIES,
  };
}
