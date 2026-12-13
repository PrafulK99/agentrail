import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * `agentrail.js`, the browser script's one file, as the published
 * `agentrail-browser` package ships it; read once, when the API starts.
 */
export function readBrowserScript(): Promise<string> {
  return readFile(
    fileURLToPath(import.meta.resolve('agentrail-browser/agentrail.js')),
    'utf8',
  );
}
