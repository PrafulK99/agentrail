import { spawn } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import {
  journeyRecordSchema,
  type JourneyRecord,
} from '../../src/modules/agent-journeys/journey-record.js';

/**
 * The recorder as a sandbox runs it, on this machine: its own process, its
 * recording proxy, and a stand-in `claude` on the PATH that fetches one page
 * through the proxy the way Claude Code's web fetch does and prints Claude
 * Code's line shapes. The page and the API are local servers. No provider,
 * sandbox or network outside this machine is reached.
 */

const RECORDER = fileURLToPath(
  new URL(
    '../../src/modules/agent-journeys/sandbox/recorder.ts',
    import.meta.url,
  ),
);

/**
 * The stand-in agent: Claude Code's line shapes, one of them a progress line
 * that is not a step, and one fetch through `HTTP_PROXY`, each a moment
 * apart, as a real run's are.
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const http = require('node:http');
const proxy = new URL(process.env.HTTP_PROXY);
const page = new URL(process.env.TEST_PAGE_URL);
const say = (line) => process.stdout.write(JSON.stringify(line) + '\\n');
say({ type: 'system', subtype: 'init', claude_code_version: '0.0.0-test', model: process.argv[process.argv.indexOf('--model') + 1] });
const pause = () => new Promise((resolve) => setTimeout(resolve, 150));
(async () => {
await pause();
say({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 42 });
await pause();
say({ type: 'assistant', message: { id: 'msg_test_1', content: [{ type: 'tool_use', id: 'toolu_test_1', name: 'WebFetch', input: { url: page.href } }] } });
await pause();
const request = http.request({
  host: proxy.hostname, port: proxy.port, method: 'GET', path: page.href,
  headers: { host: page.host, 'user-agent': 'Claude-User (claude-code/test)', 'accept-encoding': 'gzip' },
}, (response) => {
  response.resume();
  response.on('end', () => {
    say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_test_1', content: 'read' }] }, tool_use_result: { code: response.statusCode, url: page.href } });
    say({ type: 'result', subtype: 'success', is_error: false, result: 'It costs nothing.', total_cost_usd: 0.01 });
    // A moment for the recorder to finish with the page before the end.
    setTimeout(() => process.exit(0), 100);
  });
});
request.end();
})();
`;

const servers: Server[] = [];
let workDir: string | undefined;

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

function listen(server: Server): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string')
        throw new TypeError('expected a TCP address');
      resolve(address.port);
    });
  });
}

/** Runs the recorder once with the stand-in agent fetching `pageUrl`. */
async function record(pageUrl: string): Promise<{
  readonly exitCode: number | null;
  readonly reports: JourneyRecord[];
}> {
  const reports: JourneyRecord[] = [];
  const apiPort = await listen(
    createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (body += chunk));
      request.on('end', () => {
        reports.push(journeyRecordSchema.parse(JSON.parse(body)));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"stored":true}');
      });
    }),
  );
  workDir = mkdtempSync(join(tmpdir(), 'journey-recorder-'));
  const bin = join(workDir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE);
  chmodSync(join(bin, 'claude'), 0o755);

  const exitCode = await new Promise<number | null>((resolve) => {
    const recorder = spawn(process.execPath, [RECORDER], {
      cwd: workDir,
      env: {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        PROMPT: 'What does it cost?',
        MODEL: 'claude-haiku-4-5-20251001',
        REPORT_URL: `http://127.0.0.1:${String(apiPort)}/record`,
        REPORT_TOKEN: 'test-token',
        TEST_PAGE_URL: pageUrl,
      },
      stdio: 'ignore',
    });
    recorder.on('close', resolve);
  });
  return { exitCode, reports };
}

describe('the journey recorder', () => {
  // Fails if someone stops the proxy forwarding the agent's request as the
  // agent sent it, stops keeping the decoded page, stops sending the final
  // report once the agent exits, or sends a report for anything but a step.
  it("forwards the agent's request untouched, keeps the page, and reports the whole record to the end", async () => {
    let seen: IncomingHttpHeaders | undefined;
    const pagePort = await listen(
      createServer((request, response) => {
        seen = request.headers;
        // A moment between the request and its answer, as a site takes.
        setTimeout(() => {
          response.writeHead(200, {
            'content-type': 'text/markdown; charset=utf-8',
            'content-encoding': 'gzip',
          });
          response.end(
            gzipSync('# Pricing\n\nFree for everyone. [Docs](/docs)\n'),
          );
        }, 150);
      }),
    );
    const pageUrl = `http://127.0.0.1:${String(pagePort)}/pricing`;
    const { exitCode, reports } = await record(pageUrl);

    expect(exitCode).toBe(0);
    expect(seen).toMatchObject({
      'user-agent': 'Claude-User (claude-code/test)',
      'accept-encoding': 'gzip',
    });
    const last = reports.at(-1);
    expect(last?.ended).toEqual({ exitCode: 0, error: null });
    expect(last?.report).toBe(reports.length);
    // One report per step at most -- the tool call, its result, the end --
    // and the final one: the progress line and the request alone send none.
    expect(reports.length).toBeLessThanOrEqual(4);
    const fetched = last?.network.find((entry) => entry.url === pageUrl);
    expect(fetched).toMatchObject({
      status: 200,
      contentType: 'text/markdown; charset=utf-8',
      userAgent: 'Claude-User (claude-code/test)',
      error: null,
    });
    expect(last?.pages).toEqual([
      {
        seq: fetched?.seq,
        body: '# Pricing\n\nFree for everyone. [Docs](/docs)\n',
      },
    ]);
    expect(
      last?.agent
        .filter((line) => line.stream === 'stdout')
        .map((line) => (JSON.parse(line.line) as { type: string }).type),
    ).toEqual(['system', 'system', 'assistant', 'user', 'result']);
  }, 30_000);

  // Fails if someone writes the error's own text (an address, a port, zlib's
  // words) into a hop a customer reads, instead of a sentence by its code.
  it.each([
    {
      failure: 'an address that does not exist',
      page: () => Promise.resolve('http://journey-recorder.invalid/pricing'),
      error: "The site's address could not be found.",
    },
    {
      failure: 'a port nobody listens on',
      page: async () => {
        const server = createServer();
        const port = await listen(server);
        await new Promise((closed) => server.close(closed));
        return `http://127.0.0.1:${String(port)}/pricing`;
      },
      error: 'The site refused the connection.',
    },
    {
      failure: 'a page that says gzip and is not',
      page: async () => {
        const port = await listen(
          createServer((_request, response) => {
            response.writeHead(200, {
              'content-type': 'text/html',
              'content-encoding': 'gzip',
            });
            response.end('not gzip at all');
          }),
        );
        return `http://127.0.0.1:${String(port)}/pricing`;
      },
      error: 'This page could not be read because of a problem on our side.',
    },
  ])(
    'says $failure in plain words',
    async ({ page, error }) => {
      const pageUrl = await page();
      const { reports } = await record(pageUrl);

      const hop = reports
        .at(-1)
        ?.network.find((entry) => entry.url === pageUrl);
      expect(hop?.error).toBe(error);
    },
    30_000,
  );
});
