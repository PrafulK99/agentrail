import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { recordSecrets } from '../images/discovery/attempt-masking.ts';
import {
  planRecord,
  sendReport,
  uploadRecord,
} from '../images/discovery/attempt-upload.ts';

/**
 * The one upload at the end of a brand discovery attempt
 * (`images/discovery/attempt-upload.ts`), against a stand-in for the API's
 * attempt routes that keeps what it was sent.
 */

const SECRET = 're_made_up_"quoted"_9f3a7c';

interface Received {
  readonly method: string;
  readonly path: string;
  readonly sha256: string | undefined;
  readonly body: Buffer;
}

let root: string;
let server: Server;
let attemptUrl: string;
let received: Received[];
/** The status the stand-in answers a path with; 200 for the rest. */
let statuses: Map<string, number>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'attempt-upload-'));
  received = [];
  statuses = new Map();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      const header = request.headers['x-argus-sha256'];
      received.push({
        method: request.method ?? '',
        path,
        sha256: typeof header === 'string' ? header : undefined,
        body: Buffer.concat(chunks),
      });
      response.writeHead(statuses.get(path) ?? 200).end('{}');
    });
  });
  await new Promise<void>((listening) => {
    server.listen(0, '127.0.0.1', listening);
  });
  const { port } = server.address() as AddressInfo;
  attemptUrl = `http://127.0.0.1:${String(port)}/internal/brand-attempts/a1`;
});

afterEach(async () => {
  await new Promise((closed) => server.close(closed));
  await rm(root, { recursive: true, force: true });
});

async function writtenRecord(): Promise<
  Awaited<ReturnType<typeof planRecord>>
> {
  const record = join(root, 'record');
  const browser = join(root, 'browser');
  await mkdir(join(record, 'session', 'projects'), { recursive: true });
  await mkdir(join(browser, 'screenshots'), { recursive: true });
  // As the agent's stream holds it: inside a JSON string, so escaped.
  await writeFile(
    join(record, 'stream.jsonl'),
    `${JSON.stringify({ seq: 1, event: { command: `curl -H "Authorization: Bearer ${SECRET}"` } })}\n`,
  );
  await writeFile(
    join(record, 'network.jsonl'),
    `${JSON.stringify({ seq: 1, phase: 'agent', event: { request: { headers: { authorization: `Bearer ${SECRET}` } } } })}\n`,
  );
  await writeFile(join(record, 'stderr.log'), '');
  await writeFile(
    join(record, 'session', 'projects', 'transcript.jsonl'),
    `the key is ${SECRET}\n`,
  );
  await writeFile(join(browser, 'pages.jsonl'), `{"seq":1}\n`);
  await writeFile(join(browser, 'video.mp4'), Buffer.from([0, 1, 2, 3]));
  return planRecord({
    record,
    browser,
    session: join(record, 'session'),
  });
}

describe("the upload at an attempt's end", () => {
  it('stores no file that still holds a secret, in any form it was written', async () => {
    const outcome = await uploadRecord({
      files: await writtenRecord(),
      mask: { global: [SECRET], short: [], mailAnswers: new Set() },
      attemptUrl,
    });

    expect(outcome).toEqual({ problems: new Map(), refused: false });
    expect(received.map((one) => one.path).sort()).toEqual([
      '/internal/brand-attempts/a1/record/browser/pages.jsonl',
      '/internal/brand-attempts/a1/record/browser/video.mp4',
      '/internal/brand-attempts/a1/record/network.jsonl',
      '/internal/brand-attempts/a1/record/session/projects/transcript.jsonl',
      '/internal/brand-attempts/a1/record/stderr.log',
      '/internal/brand-attempts/a1/record/stream.jsonl',
    ]);
    for (const one of received) {
      const text = one.body.toString('utf8');
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(JSON.stringify(SECRET).slice(1, -1));
      expect(text).not.toContain('made_up');
      // The digest sent is the digest of what was sent.
      expect(one.sha256).toBe(
        createHash('sha256').update(one.body).digest('hex'),
      );
    }
  });

  it('marks the part of a refused file incomplete and still sends the rest', async () => {
    const video = '/internal/brand-attempts/a1/record/browser/video.mp4';
    statuses.set(video, 413);

    const outcome = await uploadRecord({
      files: await writtenRecord(),
      mask: { global: [SECRET], short: [], mailAnswers: new Set() },
      attemptUrl,
    });

    expect(outcome.refused).toBe(false);
    expect([...outcome.problems]).toEqual([
      ['browser', 'browser/video.mp4: the API answered 413'],
    ]);
    expect(received).toHaveLength(6);
  });

  it('stops at once when the API takes nothing more from the attempt', async () => {
    statuses.set('/internal/brand-attempts/a1/record/stream.jsonl', 409);

    const outcome = await uploadRecord({
      files: await writtenRecord(),
      mask: { global: [SECRET], short: [], mailAnswers: new Set() },
      attemptUrl,
    });

    expect(outcome.refused).toBe(true);
    expect(received).toHaveLength(1);
  });

  it('replaces a secret in the report too', async () => {
    await sendReport({
      report: { agent: { result: 'done', saw: `the key ${SECRET}` } },
      mask: { global: [SECRET], short: [], mailAnswers: new Set() },
      closed: new Set(),
      attemptUrl,
    });

    expect(received).toHaveLength(1);
    const text = received[0]?.body.toString('utf8') ?? '';
    expect(text).not.toContain('made_up');
    expect(JSON.parse(text)).toMatchObject({ agent: { result: 'done' } });
  });

  // Larder's recovery: "password" was on the short list, and the report's
  // method reached the API as "########". Fails if someone masks a closed
  // value of the report.
  it('never masks a closed value of the report, and still masks a short secret', async () => {
    await sendReport({
      report: { agent: { method: 'password', saw: 'k9-x' } },
      mask: { global: [], short: ['password', 'k9-x'], mailAnswers: new Set() },
      closed: new Set(['password']),
      attemptUrl,
    });

    const text = received[0]?.body.toString('utf8') ?? '';
    expect(JSON.parse(text)).toEqual({
      agent: { method: 'password', saw: '####' },
    });
  });

  // JobBoard's real sign-in by request (getting in's second attempt, seq
  // 14): the member's session JWT came back in the response body, was never
  // sent again, and stayed readable in the stored record. Fails if someone
  // drops the response-body token rule.
  it('stores no token a product sent back in a response body, wherever it appears', async () => {
    const line = await readFile(
      new URL('fixtures/network/jobboard-sign-in-token.jsonl', import.meta.url),
      'utf8',
    );
    const token = (
      JSON.parse(
        (JSON.parse(line) as { event: { response: { body: string } } }).event
          .response.body,
      ) as { token: string }
    ).token;
    const files = await writtenRecord();
    await writeFile(join(root, 'record', 'network.jsonl'), line);
    await writeFile(
      join(root, 'record', 'stream.jsonl'),
      `${JSON.stringify({ seq: 9, event: { output: `token: ${token}` } })}\n`,
    );

    const secrets = recordSecrets({
      handedIn: [],
      environment: {},
      loadedCookies: [],
      seen: [],
      saved: [],
      mailTexts: [],
      recordTexts: [],
      network: line,
    });
    await uploadRecord({
      files,
      mask: { ...secrets, mailAnswers: new Set() },
      attemptUrl,
    });

    expect(received.length).toBeGreaterThan(0);
    for (const one of received)
      expect(one.body.toString('utf8')).not.toContain(token);
  });

  // Larder Kitchen's signed-in API call (D2's keys attempt, network seq
  // 136): an Authorization bearer, a Cookie the proxy joined with ", " and a
  // Set-Cookie, none handed in or saved, as when an explorer signs in to an
  // MCP server inside the sandbox. Fails if someone drops the credential
  // header rule: the bearer and the session would stay readable wherever
  // the agent echoed them.
  it('stores no credential a header carried, and keeps the header names and the status', async () => {
    const line = await readFile(
      new URL(
        'fixtures/network/larder-signed-in-headers.jsonl',
        import.meta.url,
      ),
      'utf8',
    );
    const { request } = (
      JSON.parse(line) as {
        event: { request: { headers: Record<string, string> } };
      }
    ).event;
    const bearer = (request.headers['authorization'] ?? '').slice(
      'Bearer '.length,
    );
    const session = /agentrail_session=([^,;]+)/u.exec(
      request.headers['cookie'] ?? '',
    )?.[1];
    // Only in the Cookie header, after the ", " the proxy joined it with.
    const second = /i18n_redirected=([^,;]+)/u.exec(
      request.headers['cookie'] ?? '',
    )?.[1];
    const files = await writtenRecord();
    await writeFile(join(root, 'record', 'network.jsonl'), line);
    await writeFile(
      join(root, 'record', 'stream.jsonl'),
      `${JSON.stringify({ seq: 9, event: { output: `curl -H "Authorization: Bearer ${bearer}" --cookie agentrail_session=${String(session)}` } })}\n`,
    );

    const secrets = recordSecrets({
      handedIn: [],
      environment: {},
      loadedCookies: [],
      seen: [],
      saved: [],
      mailTexts: [],
      recordTexts: [],
      network: line,
    });
    await uploadRecord({
      files,
      mask: { ...secrets, mailAnswers: new Set() },
      attemptUrl,
    });

    expect(bearer.length).toBeGreaterThan(14);
    expect(session?.length).toBeGreaterThan(14);
    expect(second?.length).toBeGreaterThan(14);
    const network = received.find(({ path }) => path.endsWith('network.jsonl'));
    for (const one of received) {
      const text = one.body.toString('utf8');
      expect(text).not.toContain(bearer);
      expect(text).not.toContain(String(session));
      expect(text).not.toContain(String(second));
    }
    const kept = network?.body.toString('utf8') ?? '';
    expect(kept).toContain('"authorization":"Bearer ');
    expect(kept).toContain('"set-cookie":"agentrail_session=');
    expect(kept).toContain('"status":200');
  });

  it('stores neither a loaded HttpOnly cookie value nor an environment value, long or short', async () => {
    const cookie = 'sess_made_up_0b7e41c29a';
    const region = 'eu-x9';
    const files = await writtenRecord();
    await writeFile(
      join(root, 'record', 'network.jsonl'),
      `${JSON.stringify({
        seq: 2,
        phase: 'agent',
        event: {
          request: {
            headers: { cookie: `session=${cookie}; region=${region}` },
            body: JSON.stringify({ region }),
          },
        },
      })}\n`,
    );
    await writeFile(
      join(root, 'record', 'stream.jsonl'),
      `${JSON.stringify({ seq: 2, event: { input: { region } } })}\n`,
    );

    const secrets = recordSecrets({
      handedIn: [],
      environment: { PRODUCT_REGION: region },
      loadedCookies: [{ value: cookie, httpOnly: true }],
      seen: [],
      saved: [],
      mailTexts: [],
      recordTexts: [],
      network: '',
    });
    await uploadRecord({
      files,
      mask: { ...secrets, mailAnswers: new Set() },
      attemptUrl,
    });

    for (const one of received) {
      const text = one.body.toString('utf8');
      expect(text).not.toContain(cookie);
      expect(text).not.toContain(region);
    }
  });
});
