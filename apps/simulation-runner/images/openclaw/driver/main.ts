import { spawnAgent } from '../../base/driver/agent-process.ts';
import { runDriver } from '../../base/driver/driver.ts';
import { handedProvider } from '../../base/driver/handed-provider.ts';
import { note } from '../../base/driver/notes.ts';
import { OpenClawAdapter } from './adapter.ts';

// argv: OpenClaw's `acp` command line, as the entrypoint builds it.
const agent = spawnAgent(process.argv.slice(2));

// The persona is asked at the address the run was handed.
const { baseUrl: personaBase } = handedProvider();

runDriver({
  agent,
  adapter: new OpenClawAdapter(agent, note),
  personaBase,
});
