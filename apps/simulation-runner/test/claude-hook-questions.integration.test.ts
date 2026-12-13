import { mkdtempSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ClaudeCodeAdapter } from '../images/claude-code/driver/adapter.ts';
import { listenForHookQuestions } from '../images/claude-code/driver/hook-questions.ts';
import { replayedAgent } from './support/replayed-agent.ts';

/**
 * Claude Code's ask tool reaches the driver through its hook, over a Unix
 * socket the driver listens on: a real socket here, because what is checked
 * is what the hook's side of it reads.
 */

const ignore = () => undefined;

describe('the Claude Code hook socket', () => {
  it('lets a waiting hook go with no answer when the agent is ended', async () => {
    const agent = replayedAgent('claude-code-ask-tool.jsonl');
    const adapter = new ClaudeCodeAdapter(agent.process, ignore);
    const socket = join(
      mkdtempSync(join(tmpdir(), 'argus-hook-')),
      'driver.sock',
    );
    await listenForHookQuestions(socket, (question) => {
      adapter.hookAsked(question);
    });
    adapter.start('the prompt');
    // The hook's side of the socket: it asks, then reads until it is closed.
    const hook = connect(socket);
    hook.setEncoding('utf8');
    hook.write(`${JSON.stringify({ input: { questions: [] } })}\n`);
    let read = '';
    const closed = new Promise<string>((resolve) => {
      hook.on('data', (chunk: string) => {
        read += chunk;
      });
      hook.on('end', () => {
        resolve(read);
      });
    });

    // The persona could not answer, so the driver ends the agent.
    for await (const signal of adapter.events()) {
      if (signal.kind === 'asked') break;
    }
    await adapter.end();

    // Nothing to read: the hook blocks the call, and Claude ends its turn.
    expect(await closed).toBe('');
  });
});
