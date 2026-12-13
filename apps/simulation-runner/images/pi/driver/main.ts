import { spawnAgent } from '../../base/driver/agent-process.ts';
import { runDriver } from '../../base/driver/driver.ts';
import { handedProvider } from '../../base/driver/handed-provider.ts';
import { note } from '../../base/driver/notes.ts';
import { PiAdapter } from './adapter.ts';

// The persona is asked at the address the run was handed.
const { baseUrl: personaBase } = handedProvider();

// argv: the `pi --mode rpc` command line, as the entrypoint builds it.
const agent = spawnAgent(process.argv.slice(2));
runDriver({
  agent,
  adapter: new PiAdapter(agent, note, personaBase),
  personaBase,
});
