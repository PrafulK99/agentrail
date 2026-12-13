import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * What the network record keeps of an exchange
 * (`images/base/network-proxy/exchange_record.py`), replayed over five
 * hand-written lines in the shape the proxy stores: its listening line, the
 * browser's own clock check to clock.browser.example.com, the agent's domain
 * check to api.agent.example.com, a 403 challenge page from
 * docs.buildrunner.test and a 401 to a `git push` on git.example.com.
 */

const PACKAGE_ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = resolve(
  PACKAGE_ROOT,
  'images/base/network-proxy/exchange_record.py',
);
const CAPTURE = readFileSync(
  resolve(PACKAGE_ROOT, 'test/fixtures/network/sample-run-lines.jsonl'),
  'utf8',
);

interface Message {
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly bodyBytes?: number;
  readonly status?: number;
}

interface Line {
  readonly seq: number;
  readonly t: string;
  readonly phase: string;
  readonly event: {
    readonly type: string;
    readonly request?: Message & { readonly url: string };
    readonly response?: Message;
  };
}

function replayed(hosts: readonly string[]): string {
  // -E -s, not -I: -I leaves the script's folder off the import path, and
  // exchange_record.py imports site_hosts.py beside it.
  const run = spawnSync('python3', ['-B', '-E', '-s', SCRIPT, ...hosts], {
    input: CAPTURE,
    encoding: 'utf8',
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return run.stdout;
}

function lines(text: string): Line[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Line);
}

function byHost(all: readonly Line[], host: string): Line {
  const found = all.find(
    ({ event }) =>
      event.request !== undefined &&
      new URL(event.request.url).hostname === host,
  );
  if (found === undefined) throw new Error(`no exchange with ${host}`);
  return found;
}

describe('the network record off the product’s hosts', () => {
  const before = lines(CAPTURE);
  const after = lines(replayed([]));

  // Fails if someone records headers and bodies for every host again: the
  // browser's own downloads were 12.8 MB of this run's 15.0 MB record.
  it("keeps a successful exchange's URL, status and sizes, not its headers or body", () => {
    for (const host of ['clock.browser.example.com', 'api.agent.example.com']) {
      const was = byHost(before, host).event;
      const is = byHost(after, host).event;
      expect(is.request, host).toEqual({
        method: 'GET',
        url: was.request?.url,
      });
      expect(is.response, host).toEqual({
        status: 200,
        bodyBytes: Buffer.byteLength(was.response?.body ?? '', 'utf8'),
      });
    }
  });

  // Fails if someone drops a failed response's body: judging's failure
  // question reads it from any host (`failedStepTexts`).
  it("keeps a failed response's body on any host, without its headers", () => {
    for (const host of ['docs.buildrunner.test', 'git.example.com']) {
      const was = byHost(before, host).event.response;
      const is = byHost(after, host).event.response;
      expect(is, host).toEqual({ status: was?.status, body: was?.body });
    }
  });

  // Fails if someone changes a line's envelope or a line that is not an
  // exchange while trimming.
  it('leaves every envelope and every other line as it was', () => {
    expect(after.map(({ seq, t, phase }) => ({ seq, t, phase }))).toEqual(
      before.map(({ seq, t, phase }) => ({ seq, t, phase })),
    );
    expect(after[0]).toEqual(before[0]);
  });
});

describe('a browser upload off the product’s hosts', () => {
  const upload = {
    seq: 9,
    t: '2026-11-19T22:47:20.669Z',
    phase: 'agent',
    event: {
      type: 'exchange',
      request: {
        method: 'POST',
        url: 'https://collector.example.net/ingest/browser',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({
          key: 'pk_0000',
          events: [
            { id: 'page-1', kind: 'page.view', url: 'https://x.test/?t=1' },
            { id: 'call-1', kind: 'http.client' },
          ],
        }),
      },
      response: { status: 200, body: '{"accepted":2}' },
      ms: 115,
      startedAt: '2026-11-19T22:47:20.554Z',
    },
  };

  // Fails if someone trims an upload like any other request off the
  // product's hosts, so run truth claims no browser event by its id, or keeps
  // more of it than the ids: the rest is a visitor's page.
  it('keeps the ids of the events it carried, and nothing else of it', () => {
    const run = spawnSync(
      'python3',
      ['-B', '-E', '-s', SCRIPT, 'product.test'],
      {
        input: `${JSON.stringify(upload)}\n`,
        encoding: 'utf8',
      },
    );
    expect(run.stderr).toBe('');
    const [kept] = lines(run.stdout);
    expect(kept?.event.request).toEqual({
      method: 'POST',
      url: 'https://collector.example.net/ingest/browser',
      bodyBytes: Buffer.byteLength(upload.event.request.body, 'utf8'),
      body: '{"events":[{"id":"page-1"},{"id":"call-1"}]}',
    });
  });
});

describe('the network record on the product’s hosts', () => {
  // Fails if someone trims an exchange with a host the workflow names:
  // judging reads its status and body for request signals. The `*.` row
  // fails if someone matches exact hosts only again: the discovery recorder
  // passes a product's sub-domains that way, and they went unrecorded.
  it.each(['docs.buildrunner.test', '*.buildrunner.test'])(
    'keeps the exchange whole for %s',
    (entry) => {
      const before = lines(CAPTURE);
      const after = lines(replayed([entry]));
      expect(byHost(after, 'docs.buildrunner.test')).toEqual(
        byHost(before, 'docs.buildrunner.test'),
      );
      expect(byHost(after, 'git.example.com').event.request).not.toHaveProperty(
        'headers',
      );
    },
  );

  // Fails if someone serialises a kept line differently from the runner,
  // which would make a replayed record's size mean nothing.
  it('keeps everything, byte for byte, when a step names every host', () => {
    expect(replayed(['*'])).toBe(CAPTURE);
  });
});
