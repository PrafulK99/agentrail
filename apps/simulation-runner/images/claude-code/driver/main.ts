import { spawnAgent } from '../../base/driver/agent-process.ts';
import { requiredEnvironment, runDriver } from '../../base/driver/driver.ts';
import { note } from '../../base/driver/notes.ts';
import { ClaudeCodeAdapter } from './adapter.ts';
import { listenForHookQuestions, SOCKET_VARIABLE } from './hook-questions.ts';

// The hook's way back to this process. Listening before Claude Code starts,
// so its first call to the ask tool finds the driver there.
const socket = `/tmp/argus-driver-${String(process.pid)}.sock`;
// Claude Code, and so its hook, starts only below, once `adapter` exists.
await listenForHookQuestions(socket, (question) => {
  adapter.hookAsked(question);
});

// argv: Claude Code's command line, as the entrypoint builds it.
const agent = spawnAgent(process.argv.slice(2), {
  extraEnvironment: { [SOCKET_VARIABLE]: socket },
});
const adapter = new ClaudeCodeAdapter(agent, note);
runDriver({
  agent,
  adapter,
  personaBase: requiredEnvironment('ANTHROPIC_BASE_URL'),
});
