import { readFileSync } from 'node:fs';

import { spawnAgent } from '../../base/driver/agent-process.ts';
import { runDriver } from '../../base/driver/driver.ts';
import { handedProvider } from '../../base/driver/handed-provider.ts';
import { note } from '../../base/driver/notes.ts';
import { OpenCodeAdapter, openCodeServerAt } from './adapter.ts';

// argv: the `opencode serve` command line, as the entrypoint builds it. The
// port the adapter talks to is the one it names.
const argv = process.argv.slice(2);
const port = argv[argv.indexOf('--port') + 1];
if (!argv.includes('--port') || port === undefined) {
  throw new TypeError('the opencode server was not given a --port');
}

const { provider, baseUrl: personaBase } = handedProvider();

// Its stdout is a banner, not events: the adapter waits on it, and keeps it
// with the notes. The events come from its stream.
const agent = spawnAgent(argv);
runDriver({
  agent,
  adapter: new OpenCodeAdapter(
    agent,
    openCodeServerAt(`http://127.0.0.1:${port}`),
    `${provider}/${readFileSync('/input/model', 'utf8').trim()}`,
    note,
  ),
  personaBase,
});
