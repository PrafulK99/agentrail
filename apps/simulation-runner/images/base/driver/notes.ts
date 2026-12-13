import { appendFileSync } from 'node:fs';

/**
 * The image's own narration. Never stdout, which holds one agent event per
 * line, and never stderr, which is evidence of what the agent wrote: the same
 * file `entrypoint-lib.sh`'s `say` writes to.
 */
const NOTES = '/output/entrypoint.log';

export function note(text: string): void {
  appendFileSync(NOTES, `${text}\n`);
}
