import { readFileSync } from 'node:fs';

import { spawnAgent } from '../../base/driver/agent-process.ts';
import { requiredEnvironment, runDriver } from '../../base/driver/driver.ts';
import { note } from '../../base/driver/notes.ts';
import { CursorAdapter } from './adapter.ts';
import { usageReporter } from './usage-report.ts';

// argv: Cursor's print-mode command line without a prompt, as the entrypoint
// builds it; each turn adds its own prompt, and `--resume` after the first.
const base = requiredEnvironment('CURSOR_API_ENDPOINT');
const adapter = new CursorAdapter({
  command: process.argv.slice(2),
  spawn: (argv) => spawnAgent(argv),
  note,
  reportUsage: usageReporter({
    base,
    model: readFileSync('/input/model', 'utf8').trim(),
    note,
  }),
});
runDriver({ agent: adapter.process, adapter, personaBase: base });
