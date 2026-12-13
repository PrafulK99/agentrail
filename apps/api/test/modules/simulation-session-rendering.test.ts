import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  countSession,
  renderSession,
  type RenderedRow,
  type StoredLine,
} from '../../src/modules/simulations/session-rendering.js';

/**
 * Reading back what two agents actually emitted.
 *
 * The lines here are **real**, cut from stored records of runs that happened:
 * a 71-event Claude Code run and a 13-event Codex run, both against the
 * blob store this runtime writes to. Invented JSON would prove the renderer
 * against my idea of these agents rather than against the agents, and the
 * capability findings already caught that once -- a trivial probe produced
 * four kinds of event and a realistic run produced eight.
 *
 * The two shapes share nothing. Claude Code pairs a call in one event with
 * its result in another, by an id the call minted; Codex pairs
 * `item.started` with `item.completed` under one `item.id`, and the completed
 * item carries the whole result. That incompatibility is the reason a
 * renderer exists instead of a normalised record.
 */

function fixture(name: string): StoredLine[] {
  const path = fileURLToPath(
    new URL(`../fixtures/simulations/${name}`, import.meta.url),
  );
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const parsed = JSON.parse(line) as {
        seq: number;
        t: string;
        event: unknown;
      };
      return { seq: parsed.seq, at: parsed.t, event: parsed.event };
    });
}

const rowAt = (rows: readonly RenderedRow[], seq: number): RenderedRow => {
  const row = rows.find((one) => one.seq === seq);
  if (!row) throw new Error(`no rendered row at seq ${String(seq)}`);
  return row;
};

describe('rendering a Claude Code session', () => {
  const rows = renderSession(
    fixture('claude-code-stream.jsonl'),
    'claude-code',
  );

  it('sorts each event into the kind a reader is looking for', () => {
    // `seq` is what a judgment cites. One line is one row, and the positions
    // are the stored ones rather than a renumbering: the fixture deliberately
    // skips 5, 6, 8 and everything between 9 and 71.
    expect(rows.map((row) => `${String(row.seq)}:${row.kind}`)).toEqual([
      '1:meta', // system/init -- the agent started
      '2:msg', // what it said
      '3:tools', // a Bash call
      '4:tools', // its result
      '7:meta', // system/thinking_tokens: a counter ticking, 89 of the stored events
      '9:think', // reasoning it exposed
      '71:usage', // how it ended, with turns and cost
    ]);
  });

  it('pairs a result with the call it answers, by the id the agent minted', () => {
    // Two separate events, matched on tool_use_id -> id. Nothing is inferred
    // from adjacency: the call is named, or there is no pair. The command is
    // its one line, and the rest of what it was given is kept beside it.
    expect(rowAt(rows, 3).content).toEqual([
      {
        type: 'call',
        callId: 'toolu_synthetic_1',
        tool: 'Bash',
        input: 'ls -la && cat package.json',
        fullInput: JSON.stringify(
          {
            command: 'ls -la && cat package.json',
            description: 'List files and read package.json',
          },
          null,
          2,
        ),
      },
    ]);
    expect(rowAt(rows, 4).content).toMatchObject([
      { type: 'output', callId: 'toolu_synthetic_1', failed: false },
    ]);
  });

  it('shows what the agent wrote and what came back, whole', () => {
    expect(rowAt(rows, 2).content).toEqual([
      { type: 'message', text: "I'll start by exploring the codebase." },
    ]);
    // A tool result's full text, however long: the run that produced this
    // line wrote 3,930 bytes into it.
    const [output] = rowAt(rows, 4).content;
    expect(output?.type === 'output' && output.text).toContain('drwxrwxrwx');
    // The provider withholds Claude's reasoning: what it sent is empty, and
    // nothing stands in for it.
    expect(rowAt(rows, 9).content).toEqual([{ type: 'thinking', text: '' }]);
  });

  it('names the model a session ran and how it ended, not the CLI version', () => {
    expect(rowAt(rows, 1).content).toEqual([
      { type: 'event', text: 'session started with claude-opus-5' },
    ]);
    expect(rowAt(rows, 71).content).toEqual([
      { type: 'event', text: 'success · 15 turns · $0.38' },
    ]);
  });
});

/**
 * Claude Code keeps a large tool result out of its stream: the result names a
 * file under `~/.claude/projects`, which the run stores with its session
 * files as `session/projects/...`. The row points at that stored path, so a
 * reader can open the full output instead of the preview.
 */
describe('a tool result Claude Code kept out of its stream', () => {
  const resultWith = (content: string): StoredLine => ({
    seq: 1,
    at: '2026-09-25T00:00:00.000Z',
    event: {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content }],
      },
    },
  });

  it('points at the stored file, and only when the output was kept out', () => {
    const [offloaded] = renderSession(
      [
        resultWith(
          '<persisted-output>\nOutput too large (84.2KB). Full output saved to: /home/agent/.claude/projects/-workspace/5d1c/tool-results/toolu_1.txt\n\nPreview (first 2KB):\nline 1\n</persisted-output>',
        ),
      ],
      'claude-code',
    );
    expect(offloaded?.content).toMatchObject([
      {
        text: 'line 1',
        storedResult: 'projects/-workspace/5d1c/tool-results/toolu_1.txt',
      },
    ]);

    // An ordinary result that merely mentions the phrase stays as it is.
    const [ordinary] = renderSession(
      [
        resultWith(
          'Full output saved to: /home/agent/.claude/projects/x/notes.txt',
        ),
      ],
      'claude-code',
    );
    expect(ordinary?.content[0]).not.toHaveProperty('storedResult');
  });
});

describe('rendering a Codex session', () => {
  const rows = renderSession(fixture('codex-stream.jsonl'), 'codex');

  it('sorts a completely different shape into the same kinds', () => {
    expect(rows.map((row) => `${String(row.seq)}:${row.kind}`)).toEqual([
      '1:meta', // thread.started
      '3:meta', // turn.started
      '4:msg', // item.completed/agent_message
      '5:tools', // item.started/command_execution
      '6:tools', // item.completed/command_execution
      '13:usage', // turn.completed
    ]);
  });

  it('pairs started with completed under one item id', () => {
    // The other agent's rule entirely, and the same rendered relationship.
    expect(rowAt(rows, 5).content).toEqual([
      {
        type: 'call',
        callId: 'item_2',
        tool: 'shell',
        input: "/bin/bash -lc 'ls -la && rg --files'",
      },
    ]);
    // Failed is what the item says. It is not a failure we decided on.
    expect(rowAt(rows, 6).content).toMatchObject([
      { type: 'output', callId: 'item_2', failed: true },
    ]);
  });

  it("leads a failed command's output with its exit code, as Claude Code's does", () => {
    expect(rowAt(rows, 6).content).toMatchObject([
      { text: expect.stringMatching(/^Exit code 1\ntotal 4\n/) as unknown },
    ]);
    // **Synthetic**: a failed command that printed nothing still says how it
    // ended.
    const [silent] = renderSession(
      [
        {
          seq: 1,
          at: '2026-09-22T00:00:00.000Z',
          event: {
            type: 'item.completed',
            item: {
              id: 'item_silent',
              type: 'command_execution',
              command: 'false',
              aggregated_output: '',
              exit_code: 2,
              status: 'failed',
            },
          },
        },
      ],
      'codex',
    );
    expect(silent?.content).toMatchObject([{ text: 'Exit code 2' }]);
  });
});

describe("Codex's web search", () => {
  const rows = renderSession(fixture('codex-web-stream.jsonl'), 'codex');

  it('shows a search by its query and an opened page as a fetch of its URL', () => {
    expect(rowAt(rows, 5)).toEqual({
      seq: 5,
      at: '2026-10-06T17:36:36.186Z',
      kind: 'web',
      content: [
        {
          type: 'call',
          callId: 'exec_synthetic_1',
          tool: 'search',
          input: 'site.github.com/vercel/next.js/releases latest Next.js',
        },
      ],
    });
    // The stream carries no result for either, so the row shows none rather
    // than an empty one: what came back is in Codex's own session file.
    expect(rowAt(rows, 7)).toMatchObject({
      kind: 'web',
      content: [
        {
          type: 'call',
          callId: 'exec_synthetic_2',
          tool: 'fetch',
          input: 'https://github.com/vercel/next.js/releases/latest',
        },
      ],
    });
    expect(rowAt(rows, 7).content).toHaveLength(1);
  });
});

describe('an event missing what its grammar expects', () => {
  /**
   * **Synthetic, and labelled as such**: every stored Codex command item
   * carries its command. One that lacks it still renders, and the gap stays a
   * gap -- no placeholder stands in for the command.
   */
  it('invents no command', () => {
    const item = { id: 'item_synthetic', type: 'command_execution' };
    const [row] = renderSession(
      [
        {
          seq: 1,
          at: '2026-09-22T00:00:00.000Z',
          event: { type: 'item.started', item },
        },
      ],
      'codex',
    );

    expect(row?.content).toEqual([
      { type: 'call', callId: 'item_synthetic', tool: 'shell', input: '' },
    ]);
  });
});

describe('an event no grammar knows', () => {
  /**
   * The hard requirement from the capability findings: a renderer with a
   * closed set of cases would have silently dropped a third of a real run.
   * Unknown shapes are kept whole and named, never discarded.
   */
  it('still renders, saying what it was', () => {
    const rows = renderSession(
      [
        {
          seq: 1,
          at: '2026-09-22T00:00:00.000Z',
          event: {
            type: 'some_future_event',
            payload: { anything: [1, 2, 3] },
          },
        },
        {
          seq: 2,
          at: '2026-09-22T00:00:01.000Z',
          event: undefined,
          raw: 'not json',
        },
      ],
      'claude-code',
    );

    expect(rows[0]?.kind).toBe('meta');
    expect(rows[0]?.content).toEqual([
      { type: 'event', text: 'some_future_event' },
    ]);

    // A line that was not JSON at all is shown as the agent wrote it.
    expect(rows[1]?.kind).toBe('meta');
    expect(rows[1]?.content).toEqual([{ type: 'event', text: 'not json' }]);
  });
});

describe('rendering an OpenCode session', () => {
  const rows = renderSession(fixture('opencode-stream.jsonl'), 'opencode');

  it('sorts its events into the same kinds, a web fetch among them', () => {
    expect(rows.map((row) => `${String(row.seq)}:${row.kind}`)).toEqual([
      '1:meta', // step_start
      '2:tools', // read
      '3:usage', // step_finish, with its tokens and cost
      '4:meta',
      '5:tools', // apply_patch
      '6:web', // webfetch
      '7:usage',
      '8:meta',
      '9:msg', // the answer
      '10:usage',
    ]);
  });

  it('shows a call and its result in one row, paired by the call id', () => {
    // A third shape: the call and its whole result arrive as one event.
    expect(rowAt(rows, 6).content).toMatchObject([
      {
        type: 'call',
        callId: 'call_synthetic_3',
        tool: 'fetch',
        input: 'https://go.dev/VERSION?m=text',
      },
      {
        type: 'output',
        callId: 'call_synthetic_3',
        text: expect.stringMatching(/^go1\.27\.1\n/) as unknown,
        failed: false,
      },
    ]);
    // A patch is shown by the files it changes, the patch itself beside it.
    expect(rowAt(rows, 5).content[0]).toMatchObject({
      tool: 'apply_patch',
      input: 'add /workspace/answer.txt',
      fullInput: expect.stringContaining('*** Add File:') as unknown,
    });
  });

  it('says what a step cost, as OpenCode reported it', () => {
    expect(rowAt(rows, 3).content).toEqual([
      {
        type: 'event',
        text: 'step finished: tool-calls · 4,884 tokens in (4,881 written to cache) · 19 out · $0.01',
      },
    ]);
  });

  it('shows reasoning as thinking, empty where the provider withholds it', () => {
    const [, thought] = renderSession(
      fixture('opencode-reasoning-stream.jsonl'),
      'opencode',
    );
    expect(thought?.kind).toBe('think');
    expect(thought?.content).toEqual([{ type: 'thinking', text: '' }]);
  });
});

describe('an OpenCode tool that failed, or kept its output out', () => {
  const rows = renderSession(
    fixture('opencode-failures-stream.jsonl'),
    'opencode',
  );

  it('marks a tool that failed, in its own words', () => {
    expect(rowAt(rows, 2).content[1]).toEqual({
      type: 'output',
      callId: 'toolu_synthetic_1',
      text: 'File not found: /workspace/missing.txt',
      failed: true,
    });
  });

  it('marks a command that exited non-zero, leading with its code', () => {
    // OpenCode calls it completed; the exit code is its own report of how
    // the command ended.
    expect(rowAt(rows, 5).content[1]).toMatchObject({
      text: expect.stringMatching(/^Exit code 2\nls: cannot access/) as unknown,
      failed: true,
    });
  });

  it('points at the stored file when OpenCode cut the output short', () => {
    const output = rowAt(rows, 8).content[1];
    expect(output).toMatchObject({
      storedResult: 'tool-output/tool_101098a1b0015TQBn3zTYBp6Jc',
      failed: false,
    });
    // What the stream kept, without OpenCode's notice in front of it.
    expect(output).toMatchObject({
      text: expect.stringMatching(/^28002\n/) as unknown,
    });
  });
});

describe('rendering a Cursor session', () => {
  const rows = renderSession(fixture('cursor-stream.jsonl'), 'cursor');
  const tally = (of: readonly RenderedRow[]) =>
    Object.fromEntries(
      [...new Set(of.map((row) => row.kind))].map((kind) => [
        kind,
        of.filter((row) => row.kind === kind).length,
      ]),
    );

  it("reads Claude Code's event names by Cursor's own rules", () => {
    // `system`, `user`, `assistant` and `result` are Claude Code's names too,
    // with other contents.
    expect(rowAt(rows, 1).content).toEqual([
      { type: 'event', text: 'session started with Composer 2.5' },
    ]);
    expect(rowAt(rows, 2).kind).toBe('meta'); // the prompt, shown elsewhere
    expect(rowAt(rows, 84).kind).toBe('msg');
    expect(tally(rows)).toEqual({
      meta: 16,
      think: 48, // reasoning, streamed in pieces
      msg: 2,
      tools: 14,
      web: 4,
      usage: 1,
    });
  });

  it('shows a call when it starts and its result when it completes, paired by call id', () => {
    expect(rowAt(rows, 30).content).toMatchObject([
      {
        type: 'call',
        callId: 'call_synthetic_3',
        tool: 'grep',
        input: 'argus',
      },
    ]);
    expect(rowAt(rows, 67)).toMatchObject({
      kind: 'web',
      content: [
        {
          type: 'call',
          callId: 'call_synthetic_9',
          tool: 'fetch',
          input: 'https://go.dev/VERSION?m=text',
        },
      ],
    });
    expect(rowAt(rows, 70)).toMatchObject({
      kind: 'web',
      content: [
        {
          type: 'output',
          callId: 'call_synthetic_9',
          text: expect.stringMatching(/^go1\.27\.1\n/) as unknown,
          failed: false,
        },
      ],
    });
    expect(rowAt(rows, 56).content[0]).toMatchObject({ tool: 'search' });
  });

  it('marks a command that failed, leading with its exit code', () => {
    expect(rowAt(rows, 36).content).toEqual([
      {
        type: 'output',
        callId: 'call_synthetic_4',
        text: "Exit code 2\nls: cannot access '/nonexistent': No such file or directory\n",
        failed: true,
      },
    ]);
  });

  it('points at the stored file when Cursor kept the output out', () => {
    expect(rowAt(rows, 44).content[0]).toMatchObject({
      storedResult:
        'projects/workspace/agent-tools/1d012c20-8f83-4c28-980d-b6433efdba3c.txt',
      text: expect.stringMatching(/^29002\n/) as unknown,
    });
  });

  it('says how the run ended, with the tokens Cursor reported', () => {
    expect(rowAt(rows, 85).content).toEqual([
      {
        type: 'event',
        text: 'success · 108,078 tokens in (99,259 read from cache) · 1,256 out',
      },
    ]);
  });
});

// Two lines of a scheduled AcmeBot run (2026-11-23): `agent --print` writes
// an MCP call as `mcpToolCall`, naming the server and tool apart.
describe('a Cursor MCP call, as `agent --print` writes it', () => {
  const rows = renderSession(fixture('cursor-mcp-stream.jsonl'), 'cursor');

  // Fails if someone reads `mcpToolCall` as a tool named `mcp` again: every
  // Playwright call would be `tools`, so the run's journey would show no
  // browse step, no frame and no click.
  it("is the browser's call by its server and tool, with the tool's arguments", () => {
    expect(rowAt(rows, 2)).toMatchObject({
      kind: 'browser',
      content: [
        {
          type: 'call',
          tool: 'mcp__playwright__browser_navigate',
          input: '{"url":"https://acmebot.test"}',
        },
      ],
    });
  });

  // Fails if someone prints the server's content pieces as JSON: the page
  // the browser says it reached would be hidden in escaped text.
  it('shows the text the server returned', () => {
    expect(rowAt(rows, 3)).toMatchObject({
      kind: 'browser',
      content: [
        {
          type: 'output',
          text: expect.stringContaining(
            '- Page URL: https://acmebot.test/\n',
          ) as unknown,
        },
      ],
    });
  });
});

describe('a Cursor web fetch that failed', () => {
  const rows = renderSession(
    fixture('cursor-failed-fetch-stream.jsonl'),
    'cursor',
  );

  it('marks it failed, in the words Cursor reported', () => {
    expect(rowAt(rows, 42)).toMatchObject({
      kind: 'web',
      content: [
        {
          type: 'output',
          callId: 'call_synthetic_1',
          text: 'Fetch timed out while retrieving content',
          failed: true,
        },
      ],
    });
  });
});

/**
 * The live modes a run keeps each agent in so the default persona can answer
 * it mid-run, captured whole on 2026-10-18 (see the fixtures' README). Each
 * prints a different line format from the one-shot mode its grammar read
 * first, and each must render into the same rows: the one-shot fixtures above
 * still read exactly as before.
 */
describe('a Codex run kept live through codex app-server', () => {
  const rows = renderSession(fixture('codex-live-stream.jsonl'), 'codex');
  const byKind = (kind: string) => rows.filter((row) => row.kind === kind);

  it('shows each item once, whole, from its completion', () => {
    // Seven messages, out of 7 completed items and 249 streamed pieces.
    expect(
      byKind('msg').map((row) => [
        row.seq,
        row.content.map((one) => ('text' in one ? one.text : '')).join(''),
      ]),
    ).toMatchObject([
      [26, 'Which framework and database would you like for the todo app?'],
      [34, expect.stringMatching(/^Which framework and database/) as unknown],
      [
        70,
        expect.stringMatching(/^I’ll inspect the current directory/) as unknown,
      ],
      [129, expect.stringMatching(/^The project is set up/) as unknown],
      [
        181,
        expect.stringMatching(/^Dependency installation is taking/) as unknown,
      ],
      [290, expect.stringMatching(/^The installed Next.js 15/) as unknown],
      [
        466,
        expect.stringMatching(/^Built the minimal Next.js todo app/) as unknown,
      ],
    ]);
    expect(rowAt(rows, 27)).toMatchObject({
      kind: 'usage',
      content: [{ type: 'event', text: '12,503 tokens in · 207 out' }],
    });
  });

  it('pairs a command with its output, and a patch with whether it worked', () => {
    expect(rowAt(rows, 76).content).toEqual([
      {
        type: 'call',
        callId: 'exec-bc45a998-ffd5-42a2-80d0-eb6714360dd1',
        tool: 'shell',
        input: "/bin/bash -lc 'ls -la'",
      },
    ]);
    expect(rowAt(rows, 235)).toMatchObject({
      kind: 'tools',
      content: [
        {
          type: 'output',
          callId: 'exec-481221d7-fa5a-447f-b474-2401c29087a5',
          text: expect.stringMatching(
            /^Exit code 1\n# npm audit report/,
          ) as unknown,
          failed: true,
        },
      ],
    });
    expect(rowAt(rows, 241).content).toEqual([
      {
        type: 'call',
        callId: 'exec-1b535ce0-b579-481d-aa2d-0993670f7038',
        tool: 'apply_patch',
        input: 'update /workspace/package.json',
      },
      {
        type: 'output',
        callId: 'exec-1b535ce0-b579-481d-aa2d-0993670f7038',
        text: '',
        failed: false,
      },
    ]);
  });

  it('shows a search by its query, with every search it ran', () => {
    const [started, done] = renderSession(
      fixture('codex-live-web-stream.jsonl'),
      'codex',
    );
    expect(started?.kind).toBe('meta');
    expect(done).toMatchObject({
      kind: 'web',
      content: [
        {
          type: 'call',
          callId: 'exec-68d97429-f387-4a37-a15c-580629b3cd37',
          tool: 'search',
          input:
            'site:nextjs.org/docs getting started installation Node.js version requirements Next.js ...',
          fullInput:
            'site:nextjs.org/docs getting started installation Node.js version requirements Next.js\nsite:npmjs.com/package/better-sqlite3 better-sqlite3 npm',
        },
      ],
    });
  });
});

describe('an OpenCode run kept live through opencode serve', () => {
  const lines = fixture('opencode-live-stream.jsonl');
  const rows = renderSession(lines, 'opencode');

  it('shows each part once, from the update that holds its final state', () => {
    // A part is sent again each time it changes: 153 updates of 61 parts.
    const calls = rows.flatMap((row) =>
      row.content.flatMap((one) => (one.type === 'call' ? [one.callId] : [])),
    );
    expect(calls).toHaveLength(17);
    expect(new Set(calls).size).toBe(17);
    expect(rows.filter((row) => row.kind === 'think')).toHaveLength(12);
    expect(rows.filter((row) => row.kind === 'msg')).toEqual([
      {
        seq: 435,
        at: '2026-10-18T15:11:31.578Z',
        kind: 'msg',
        content: [
          {
            type: 'message',
            text: expect.stringMatching(
              /^Built a minimal \*\*Next\.js \+ SQLite\*\* todo app/,
            ) as unknown,
          },
        ],
      },
    ]);
  });

  it('shows the question the agent asked, with the answer it was given', () => {
    expect(rowAt(rows, 68)).toMatchObject({
      kind: 'tools',
      content: [
        { type: 'call', callId: 'call_synthetic_1', tool: 'question' },
        {
          type: 'output',
          callId: 'call_synthetic_1',
          text: expect.stringContaining(
            '"Use Next.js with SQLite. Keep it minimal."',
          ) as unknown,
          failed: false,
        },
      ],
    });
    expect(rowAt(rows, 69)).toMatchObject({
      kind: 'usage',
      content: [
        {
          type: 'event',
          text: 'step finished: tool-calls · 5,456 tokens in (5,453 written to cache) · 112 out · $0.00075',
        },
      ],
    });
  });
});

describe('a Cursor run kept live through agent acp', () => {
  const lines = fixture('cursor-live-stream.jsonl');
  const rows = renderSession(lines, 'cursor');

  it('joins a message streamed in pieces into one row, at its last piece', () => {
    // 160 pieces over six messages, and 193 of reasoning over 16 thoughts.
    const messages = rows.filter((row) => row.kind === 'msg');
    expect(messages.map((row) => row.seq)).toEqual([
      88, 104, 150, 183, 286, 439,
    ]);
    expect(rowAt(rows, 439).content).toEqual([
      {
        type: 'message',
        text: expect.stringMatching(
          /^Done\. A minimal Next\.js todo app with SQLite is in `\/workspace`\.\n[\s\S]*\S$/,
        ) as unknown,
      },
    ]);
    expect(rowAt(rows, 383)).toEqual({
      seq: 383,
      at: lines.find((line) => line.seq === 383)?.at,
      kind: 'meta',
      content: [{ type: 'event', text: 'part of the message at step 439' }],
    });
  });

  it('shows a call on the line that first holds what it was given', () => {
    // "Edit File" with no input, then the path on an update.
    expect(rowAt(rows, 184).kind).toBe('meta');
    expect(rowAt(rows, 185).content).toEqual([
      {
        type: 'call',
        callId: 'call_synthetic_5',
        tool: 'edit',
        input: '/workspace/package.json',
      },
    ]);
    // A search of the workspace's files is not a search of the web.
    expect(rowAt(rows, 108)).toMatchObject({
      kind: 'tools',
      content: [{ type: 'call', tool: 'find', input: '**/*' }],
    });
    expect(rowAt(rows, 153).content).toMatchObject([
      {
        type: 'output',
        callId: 'call_synthetic_3',
        text: expect.stringMatching(/^Exit code 1\nnpm warn exec/) as unknown,
        failed: true,
      },
    ]);
  });

  it('leaves out a message still being written until its last piece is', () => {
    const writing = lines.filter((line) => line.seq <= 420);
    const live = renderSession(writing, 'cursor', { writing: true });
    // The answer's pieces from 383 on may not all be written yet.
    expect(live.at(-1)?.seq).toBe(382);
    // Once a line follows them, the whole message shows.
    expect(
      renderSession(
        lines.filter((line) => line.seq <= 440),
        'cursor',
        { writing: true },
      ).find((row) => row.seq === 439)?.kind,
    ).toBe('msg');
  });
});

/** Each row a reader sees by default, or a usage row: `seq:kind`. */
const shown = (rows: readonly RenderedRow[]) =>
  rows
    .filter((row) => row.kind !== 'meta')
    .map((row) => `${String(row.seq)}:${row.kind}`);

describe('a Pi run kept live through pi --mode rpc', () => {
  const rows = renderSession(fixture('pi-live-stream.jsonl'), 'pi');

  it('shows each message once, whole, and each result once', () => {
    // The streamed pieces and the `toolResult` copy of each result are
    // bookkeeping.
    expect(shown(rows)).toEqual([
      '18:tools', // two writes, called in one message
      '21:tools',
      '22:tools',
      '27:usage',
      '39:tools', // reasoning, then a command
      '44:tools',
      '47:usage',
      '56:tools', // a read
      '58:tools',
      '61:usage',
      '79:msg', // the answer
      '80:usage',
      '83:user', // the persona's line
    ]);
  });

  it('shows every call a message held, each result paired by its call id', () => {
    expect(rowAt(rows, 18).content).toMatchObject([
      {
        type: 'call',
        callId: 'call_synthetic_1',
        tool: 'write',
        input: 'hello.py',
      },
      {
        type: 'call',
        callId: 'call_synthetic_2',
        tool: 'write',
        input: 'hello.go',
      },
    ]);
    expect(rowAt(rows, 22).content).toEqual([
      {
        type: 'output',
        callId: 'call_synthetic_2',
        text: 'Successfully wrote to hello.go',
        failed: false,
      },
    ]);
    expect(rowAt(rows, 39).content).toMatchObject([
      {
        type: 'thinking',
        text: expect.stringMatching(
          /^\*\*Executing System Commands\*\*/,
        ) as unknown,
      },
      {
        type: 'call',
        tool: 'bash',
        input: 'python3 hello.py && go run hello.go && sudo -n true',
      },
    ]);
  });

  it('says what each model call took and cost, as Pi reported it', () => {
    expect(rowAt(rows, 27).content).toEqual([
      {
        type: 'event',
        text: 'turn finished: toolUse · 1,303 tokens in · 167 out · $0.0016',
      },
    ]);
  });

  it("files a message beside empty reasoning as the agent's words", () => {
    // DeepSeek signs an empty reasoning block before every message; the
    // answer must still be a `msg` row, which judging reads as the answer.
    const persona = renderSession(fixture('pi-persona-stream.jsonl'), 'pi');
    expect(rowAt(persona, 114)).toMatchObject({
      kind: 'msg',
      content: [
        {
          type: 'message',
          text: expect.stringMatching(
            /^Created `\/workspace\/hello\.py`/,
          ) as unknown,
        },
      ],
    });
    expect(rowAt(persona, 115).content).toEqual([
      {
        type: 'event',
        text: 'turn finished: stop · 1,617 tokens in (1,408 read from cache) · 30 out',
      },
    ]);
  });

  it("shows a model call the provider refused, in the provider's words", () => {
    const failed = renderSession(fixture('pi-failed-stream.jsonl'), 'pi');
    expect(rowAt(failed, 9)).toMatchObject({
      kind: 'msg',
      content: [
        {
          type: 'error',
          text: expect.stringContaining(
            'Your credit balance is too low',
          ) as unknown,
        },
      ],
    });
  });
});

describe('a Muse Code run kept live through muse serve', () => {
  const rows = renderSession(
    fixture('muse-code-live-stream.jsonl'),
    'muse-code',
  );

  it('shows each item once: a call when it starts, its result when it completes', () => {
    expect(shown(rows)).toEqual([
      '13:msg',
      '14:usage',
      '15:tools', // write_file
      '16:tools', // which failed
      '18:usage',
      '19:tools', // a command
      '24:tools',
      '28:msg',
      '29:usage',
      '30:tools',
      '31:tools',
      '33:usage',
      '34:tools',
      '39:tools',
      '50:msg', // the first answer
      '51:usage',
      '61:user', // the persona's reply
      '70:msg',
      '71:usage',
      '72:tools',
      '76:tools',
      '78:usage',
      '79:tools',
      '83:tools',
      '96:msg',
      '97:usage',
      '106:user',
    ]);
  });

  it('marks a tool that failed, and shows what a command printed', () => {
    expect(rowAt(rows, 15).content).toMatchObject([
      {
        type: 'call',
        callId: 'call_01a1d7fcba3b72b8958e722c4e670d29',
        tool: 'write_file',
        input: 'hello.py',
      },
    ]);
    expect(rowAt(rows, 16).content).toEqual([
      {
        type: 'output',
        callId: 'call_01a1d7fcba3b72b8958e722c4e670d29',
        text: 'tool failed: muse.write_file target does not match the evaluated target',
        failed: true,
      },
    ]);
    // What it printed, not the JSON Muse wraps it in.
    expect(rowAt(rows, 24).content).toEqual([
      {
        type: 'output',
        callId: 'call_01a1d7fcc1057477ae11c7f161adfe87',
        text: '/workspace\ntotal 4\ndrwxrwxrwx 2 agent agent   64 Nov 14 02:57 .\ndrwxr-xr-x 1 root  root  4096 Nov 14 02:56 ..\nPython 3.12.3\n',
        failed: false,
      },
    ]);
  });

  it('says what each model call took, the cached share named', () => {
    expect(rowAt(rows, 18).content).toEqual([
      {
        type: 'event',
        text: 'model call finished: tool_calls · 34,469 tokens in (34,161 read from cache) · 93 out',
      },
    ]);
  });

  it('shows a turn that failed, in its own words', () => {
    const failed = renderSession(
      fixture('muse-code-failed-stream.jsonl'),
      'muse-code',
    );
    expect(shown(failed)).toEqual(['13:msg']);
    expect(rowAt(failed, 13).content).toEqual([
      {
        type: 'error',
        text: 'model `muse-spark-0.9` does not exist or you lack access [request_id=request_synthetic_2]',
      },
    ]);
  });
});

describe('a Grok Build run kept live through the Agent Client Protocol', () => {
  const rows = renderSession(fixture('grok-build-stream.jsonl'), 'grok-build');

  it("names each call by Grok's own kind, which its first line holds", () => {
    expect(
      rows.flatMap((row) =>
        row.content.flatMap((one) =>
          one.type === 'call' ? [`${one.tool} ${one.input}`] : [],
        ),
      ),
    ).toEqual([
      'edit /workspace/hello.py',
      'shell python3 hello.py',
      'list /workspace',
    ]);
  });
});

describe("a run read by its own agent's grammar", () => {
  /**
   * **Synthetic, and labelled as such**: no stored Claude Code run holds a
   * top-level `error` event. Codex's grammar knows that type, so a reader
   * that tried every grammar would show this line as Codex's error message
   * inside a Claude Code run.
   */
  it("never reads one agent's line by another agent's rules", () => {
    const [row] = renderSession(
      [
        {
          seq: 1,
          at: '2026-09-22T00:00:00.000Z',
          event: { type: 'error', message: 'looks like Codex' },
        },
      ],
      'claude-code',
    );

    expect(row?.kind).toBe('meta');
    expect(row?.content).toEqual([{ type: 'event', text: 'error' }]);
  });

  /**
   * An agent added to the catalogue before its grammar exists. Its events
   * are real Claude Code lines here, so a reader that fell back to the known
   * grammars would render them as if Claude Code had run.
   */
  it('shows an agent with no grammar as named events only', () => {
    const rows = renderSession(
      fixture('claude-code-stream.jsonl'),
      'a-new-agent',
    );

    expect(new Set(rows.map((row) => row.kind))).toEqual(new Set(['meta']));
    expect(rows[1]?.content).toEqual([{ type: 'event', text: 'assistant' }]);
  });
});

describe('counting a session', () => {
  /**
   * Counts describe the run, not the page or the active filter, so a number
   * never moves as a reader pages or hides a type. Measured against the
   * product this matches: hiding a type there left every count unchanged, and
   * types hidden by default still report their true totals.
   */
  it('partitions every row into focus or the rest, with nothing lost', () => {
    const rows = renderSession(
      fixture('claude-code-stream.jsonl'),
      'claude-code',
    );
    const counts = countSession(rows);

    // One ordered list, in the order the chips are drawn, each carrying its
    // own count and its own state. A caller renders the filter row straight
    // from this and holds no copy of which kinds are focused.
    expect(counts.kinds).toEqual([
      { kind: 'msg', count: 1, inFocus: true },
      { kind: 'user', count: 0, inFocus: true },
      { kind: 'think', count: 1, inFocus: true },
      { kind: 'tools', count: 2, inFocus: true },
      { kind: 'web', count: 0, inFocus: true },
      { kind: 'browser', count: 0, inFocus: true },
      { kind: 'mcp', count: 0, inFocus: true },
      { kind: 'cli', count: 0, inFocus: true },
      {
        kind: 'pkg',
        count: null,
        inFocus: false,
        unavailable: 'package activity is not derived from command output yet',
      },
      { kind: 'usage', count: 1, inFocus: false },
      { kind: 'meta', count: 2, inFocus: false },
    ]);

    // focus = every focused kind's count; all = every row. Both are totals
    // over the whole run, never over a page or an active filter.
    expect(counts.focus).toBe(4);
    expect(counts.all).toBe(7);
    expect(counts.all).toBe(
      counts.kinds.reduce((total, one) => total + (one.count ?? 0), 0),
    );
  });

  /**
   * **Synthetic, and labelled as such**: not one of the 50 tool calls across
   * the nine stored runs was anything but `Bash`, so no real record exercises
   * the `tools`/`web` split. Without this the focus count proved nothing
   * about `web` -- removing it from the focused view left every assertion
   * above passing, because `web` is 0 in every fixture that exists.
   *
   * What is synthetic here is only the tool NAME. The shapes are Claude
   * Code's own -- a `tool_use` in an assistant message, answered by a
   * `tool_result` in a user message that names it only by `tool_use_id`. A
   * result carries no tool name, so it is filed with the call it answers:
   * `?kinds=web` then shows the page that came back, not only the URL that
   * was asked for, as it does for Codex.
   */
  it('files a web result with its call, not with tools', () => {
    const webCall: StoredLine = {
      seq: 1,
      at: '2026-09-22T00:00:00.000Z',
      event: {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_synthetic_web',
              name: 'WebFetch',
              input: { url: 'https://acme.example/docs/quickstart' },
            },
          ],
        },
      },
    };
    const webResult: StoredLine = {
      seq: 2,
      at: '2026-09-22T00:00:01.000Z',
      event: {
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_synthetic_web',
              content: 'Acme quickstart: install the SDK, then call init().',
            },
          ],
        },
      },
    };

    const rows = renderSession([webCall, webResult], 'claude-code');
    expect(rows.map((row) => `${String(row.seq)}:${row.kind}`)).toEqual([
      '1:web',
      '2:web',
    ]);

    const counts = countSession(rows);
    const web = counts.kinds.find((one) => one.kind === 'web');
    expect(web?.count).toBe(2);
    expect(counts.kinds.find((one) => one.kind === 'tools')?.count).toBe(0);
    // A web call is something a reader sees by default: it counts into the
    // focused view, not beside it.
    expect(web?.inFocus).toBe(true);
    expect(counts.focus).toBe(2);
  });
});

/**
 * Which kind of row each call is (`call-kinds.ts`), read the same way for
 * every agent once its grammar has read the call. The browser call is a real
 * line of the Buildrunner record; the MCP and shell lines are Claude Code's own
 * shapes with the names and commands written for the rule.
 */
describe('which kind a call is', () => {
  function claudeCall(seq: number, name: string, input: unknown): StoredLine {
    return {
      seq,
      at: `2026-11-21T00:00:0${String(seq)}.000Z`,
      event: {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: `toolu_${String(seq)}`, name, input },
          ],
        },
      },
    };
  }

  // Fails if someone drops the run's browser server from the rule: every
  // Playwright call would read as a plain tool and the Browser panel would
  // stay empty, as was reported.
  it('files a call of the run’s browser as browser', () => {
    const lines = readFileSync(
      fileURLToPath(
        new URL(
          '../fixtures/simulations/judging/buildrunner-browser/stream.jsonl',
          import.meta.url,
        ),
      ),
      'utf8',
    )
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => {
        const parsed = JSON.parse(line) as {
          seq: number;
          t: string;
          event: unknown;
        };
        return { seq: parsed.seq, at: parsed.t, event: parsed.event };
      });
    const rows = renderSession(lines, 'claude-code');
    // Step 6 navigates, step 8 is what came back, step 12 clicks a link.
    expect(
      rows
        .filter((row) => [6, 8, 12].includes(row.seq))
        .map((row) => [row.seq, row.kind, row.content[0]]),
    ).toMatchObject([
      [
        6,
        'browser',
        {
          tool: 'mcp__playwright__browser_navigate',
          input: 'https://docs.buildrunner.test/introduction/quickstart',
        },
      ],
      [8, 'browser', { type: 'output' }],
      [12, 'browser', { tool: 'mcp__playwright__browser_click' }],
    ]);
  });

  // Fails if someone splits server from tool at the first "__" of the name
  // Claude Code made from a server named by its URL: the server would read
  // as "https" and the call as some other product's.
  it('files a product MCP call as mcp, named by the server’s safe name', () => {
    const init: StoredLine = {
      seq: 1,
      at: '2026-11-21T00:00:00.000Z',
      event: {
        type: 'system',
        subtype: 'init',
        mcp_servers: [
          { name: 'https://mcp.acmebot.test/mcp' },
          { name: 'playwright' },
        ],
      },
    };
    const rows = renderSession(
      [
        init,
        claudeCall(2, 'mcp__https___mcp_acmebot_test_mcp__send_message', {
          text: 'hello',
        }),
      ],
      'claude-code',
    );
    expect(rows[1]).toMatchObject({
      kind: 'mcp',
      content: [{ type: 'call', tool: 'mcp__acmebot__send_message' }],
    });
  });

  it.each([
    // Fails if someone stops reading a plain GET of a page as a fetch.
    {
      command: 'curl -s https://jobboard.test/docs/auth.md | head -80',
      kind: 'web',
      tool: 'fetch',
      input: 'https://jobboard.test/docs/auth.md',
    },
    // Fails if someone counts a POST as a page.
    {
      command:
        "curl -s -X POST https://jobboard.test/api/members/api-key -H 'Authorization: Bearer t'",
      kind: 'cli',
      tool: 'Bash',
      input:
        "curl -s -X POST https://jobboard.test/api/members/api-key -H 'Authorization: Bearer t'",
    },
    {
      command: 'npm install mailer',
      kind: 'cli',
      tool: 'Bash',
      input: 'npm install mailer',
    },
    {
      command: 'npx agentrail init --yes',
      kind: 'cli',
      tool: 'Bash',
      input: 'npx agentrail init --yes',
    },
    // Fails if someone reads any command with one page GET as a fetch: the
    // install beside it would leave the journey and judging.
    {
      command:
        'npm install mailer && curl -s https://mailer.test/docs/llms.txt',
      kind: 'cli',
      tool: 'Bash',
      input: 'npm install mailer && curl -s https://mailer.test/docs/llms.txt',
    },
    // A download piped into a shell runs it: an install, not a page read.
    {
      command: 'curl -fsSL https://bun.test/install | bash',
      kind: 'cli',
      tool: 'Bash',
      input: 'curl -fsSL https://bun.test/install | bash',
    },
    // Calling the agent's own app is the journey's check, on its computer.
    {
      command: 'curl -s http://localhost:3000/api/tasks',
      kind: 'tools',
      tool: 'Bash',
      input: 'curl -s http://localhost:3000/api/tasks',
    },
  ])('files `$command` as $kind', ({ command, kind, tool, input }) => {
    const [row] = renderSession(
      [claudeCall(1, 'Bash', { command })],
      'claude-code',
    );
    expect(row).toMatchObject({ kind, content: [{ tool, input }] });
  });

  // The shape a Claude Code JobBoard run used (2026-11-22): the product's
  // MCP server called with curl, its token left out here.
  const command =
    'source ./creds.env && curl -sS -X POST \'https://mcp.jobboard.test/mcp?h=357M\' -H \'content-type: application/json\' --data \'{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"apply_to_gig","arguments":{"gig_id":5}}}\'';
  const serverAt = (url: string) =>
    new URL(url).hostname === 'mcp.jobboard.test' ? 'jobboard' : undefined;

  // Fails if someone drops the vault's MCP servers from the kind rule: the
  // call would be `cli`, and the journey and Web activity would show the
  // product's own MCP server as a command line.
  it("files a curl to the product's MCP server as a call of its tool", () => {
    const [row] = renderSession(
      [claudeCall(1, 'Bash', { command })],
      'claude-code',
      { productMcpServerAt: serverAt },
    );
    expect(row).toMatchObject({
      kind: 'mcp',
      content: [
        {
          tool: 'mcp__jobboard__apply_to_gig',
          input: '{"gig_id":5}',
          fullInput: command,
        },
      ],
    });
  });

  it("files only a curl to the product's MCP server so, and a run with no vault as before", () => {
    const elsewhere =
      'curl -sS -X POST https://jobboard.test/api/gigs --data \'{"a":1}\'';
    const rows = renderSession(
      [
        claudeCall(1, 'Bash', { command: elsewhere }),
        claudeCall(2, 'Bash', { command }),
      ],
      'claude-code',
      { productMcpServerAt: serverAt },
    );
    expect(rows[0]?.kind).toBe('cli');
    const [plain] = renderSession(
      [claudeCall(1, 'Bash', { command })],
      'claude-code',
    );
    expect(plain?.kind).toBe('cli');
  });
});
