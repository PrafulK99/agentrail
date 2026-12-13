import { connect } from 'node:net';

import { field } from '../../base/driver/json.ts';
import { answeredHookOutput, SOCKET_VARIABLE } from './hook-questions.ts';

/**
 * The PreToolUse hook for `AskUserQuestion`, which Claude Code runs with the
 * tool's call on stdin. It hands the call to the driver and prints the answer
 * Claude Code reads back. See `hook-questions.ts`.
 *
 * Exit 2 is Claude Code's "block this call", with stderr as the reason Claude
 * reads: the driver closed the question with no answer -- the persona could
 * not answer, or said the agent is not waiting, and the agent is being ended
 * -- or the driver itself is gone. Either way there is no answer to give the
 * tool, and Claude ends its turn.
 */

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) stdin += String(chunk);
const input = field(JSON.parse(stdin), 'tool_input');

const socket = process.env[SOCKET_VARIABLE] ?? process.env.ARGUS_DRIVER_SOCKET;
if (socket === undefined) {
  process.stderr.write(`${SOCKET_VARIABLE} is not set\n`);
  process.exit(2);
}

const connection = connect(socket);
connection.setEncoding('utf8');
connection.write(`${JSON.stringify({ input })}\n`);
let answer = '';
for await (const chunk of connection) answer += String(chunk);

const reply = field(answer === '' ? undefined : JSON.parse(answer), 'reply');
if (typeof reply !== 'string') {
  process.stderr.write(
    'this question will not be answered: the run is ending\n',
  );
  process.exit(2);
}
process.stdout.write(JSON.stringify(answeredHookOutput(input, reply)));
