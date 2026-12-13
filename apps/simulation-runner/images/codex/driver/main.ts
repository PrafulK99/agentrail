import { readFileSync } from 'node:fs';

import { spawnAgent } from '../../base/driver/agent-process.ts';
import { requiredEnvironment, runDriver } from '../../base/driver/driver.ts';
import { note } from '../../base/driver/notes.ts';
import { CodexAdapter } from './adapter.ts';

// argv: the app-server command line, as the entrypoint builds it.
const agent = spawnAgent(process.argv.slice(2));
runDriver({
  agent,
  adapter: new CodexAdapter(
    agent,
    readFileSync('/input/model', 'utf8').trim(),
    note,
  ),
  // The gateway takes the persona's question under the `/v1` OpenAI's
  // clients append, as it takes theirs.
  personaBase: requiredEnvironment('OPENAI_BASE_URL'),
});
