import { readFileSync } from 'node:fs';

import { spawnAgent } from '../../base/driver/agent-process.ts';
import { requiredEnvironment, runDriver } from '../../base/driver/driver.ts';
import { note } from '../../base/driver/notes.ts';
import {
  AntigravityAdapter,
  lastExecutorError,
  withModelChosen,
} from './adapter.ts';

const argv = process.argv.slice(2);
const gatewayUrl = requiredEnvironment('GOOGLE_GEMINI_BASE_URL');
// agy's log, named on its command line by the entrypoint, is the one place
// the provider's words for a failed turn are written (adapter.ts).
const logFile = argv[argv.indexOf('--log-file') + 1];
if (!argv.includes('--log-file') || logFile === undefined) {
  throw new TypeError('the antigravity command line names no --log-file');
}

// argv: Antigravity's `acp` command line, as the entrypoint builds it. The
// model is not on it -- `agy acp` takes none -- so it is chosen in the
// session (adapter.ts).
const agent = withModelChosen(
  spawnAgent(argv),
  readFileSync('/input/model', 'utf8').trim(),
);
runDriver({
  agent,
  adapter: new AntigravityAdapter(agent, note, () =>
    lastExecutorError(readFileSync(logFile, 'utf8'), gatewayUrl),
  ),
  personaBase: gatewayUrl,
});
