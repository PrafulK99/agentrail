import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
/**
 * The journey recorder: runs INSIDE a journey's Vercel Sandbox, never in the
 * API. The API uploads this file as it finds it beside its own code -- the
 * compiled `.js` when deployed, this `.ts` in development, which the
 * sandbox's Node runs by stripping its types -- so it imports only Node's own
 * modules and the one package installed beside it, and uses only syntax that
 * strips (no enums, no parameter properties).
 *
 * It does three things:
 *
 * 1. Starts a recording proxy. Every request Claude Code makes passes through
 *    it, and it writes down each one: the address, the answer's status,
 *    where a redirect sent it, the content type, the size and the timing. It
 *    forwards everything untouched -- the agent's own headers reach the site,
 *    and the site's bytes reach the agent -- and keeps a decoded copy of
 *    each page the agent's web fetch read, which is what "found from a link
 *    on a page" is checked against.
 * 2. Runs Claude Code as Vercel's image ships it, given only the task, with
 *    web fetch and web search as its only tools, and keeps every line it
 *    prints, untouched, with the time it arrived.
 * 3. Reports the whole record so far to the API each time a step starts or
 *    ends -- Claude Code calls a tool, gets its result, or finishes -- one
 *    report at a time, sending again after a failure until the token
 *    expires; and once more when Claude Code has exited, with `ended`. A
 *    request alone, or one of Claude Code's progress lines, sends nothing:
 *    it goes with the next report (decided 2026-10-14, after every report
 *    was measured to hold the whole record 16 to 23 times over).
 *
 * Environment: `PROMPT`, `MODEL`, `REPORT_URL`, `REPORT_TOKEN`,
 * `ANTHROPIC_API_KEY` (read by Claude Code itself).
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate, zstdDecompress } from 'node:zlib';

import { Proxy } from 'http-mitm-proxy';

const PROXY_PORT = 18080;
const CA_DIR = join(process.cwd(), 'proxy-ca');
/**
 * The user agent Claude Code's web fetch sends. Its other requests -- model
 * calls, telemetry -- are its own housekeeping: written down, but their
 * bodies are never kept.
 */
const FETCH_AGENT = 'Claude-User';
/** As the readiness worker bounds its calls to the API. */
const REPORT_TIMEOUT_MS = 10_000;
/** As the readiness worker waits between tries to deliver a report. */
const REPORT_RETRY_MS = 2_000;

interface AgentLine {
  /** Milliseconds since the epoch, when the line arrived. */
  readonly t: number;
  readonly stream: 'stdout' | 'stderr';
  readonly line: string;
}

interface Request {
  readonly seq: number;
  readonly t: number;
  readonly method: string;
  readonly url: string;
  readonly userAgent: string | null;
  status: number | null;
  location: string | null;
  contentType: string | null;
  bytes: number | null;
  endedAt: number | null;
  error: string | null;
}

interface Page {
  /** The request whose answer this is. */
  readonly seq: number;
  readonly body: string;
}

/** The API started the recorder without a setting it always passes. */
class RecorderSettingMissingError extends Error {
  override readonly name = 'RecorderSettingMissingError';
}

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '')
    throw new RecorderSettingMissingError(
      `the recorder was started without ${name}`,
    );
  return value;
};

const prompt = required('PROMPT');
const model = required('MODEL');
const reportUrl = required('REPORT_URL');
const reportToken = required('REPORT_TOKEN');

const agent: AgentLine[] = [];
const network: Request[] = [];
const pages: Page[] = [];

// ---- reporting ----

let inFlight = false;
let dirty = false;
/** Each report's own number: storage keeps every report, and the newest is the record. */
let reportNumber = 0;
/** Set once, when Claude Code has exited: the next report is the last. */
const finish: {
  ending?: { readonly exitCode: number | null; readonly error: string | null };
} = {};
/** The API refused for good: the journey ended, or the token is not its own. */
let refused = false;
let accepted: () => void = () => undefined;
const finalAccepted = new Promise<void>((resolve) => {
  accepted = resolve;
});

async function send(): Promise<void> {
  inFlight = true;
  dirty = false;
  const { ending } = finish;
  const final = ending !== undefined;
  reportNumber += 1;
  const body = JSON.stringify({
    report: reportNumber,
    agent,
    network,
    pages,
    ...(final ? { ended: ending } : {}),
  });
  try {
    const response = await fetch(reportUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${reportToken}`,
      },
      body,
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });
    if (response.ok) {
      if (final) accepted();
    } else if (response.status === 409 || response.status === 401) {
      // Ended already, or not this journey's token: no report will be taken.
      refused = true;
      accepted();
    } else {
      dirty = true;
      await delay(REPORT_RETRY_MS);
    }
  } catch (error) {
    // The API was unreachable (`fetch` fails with a TypeError) or slow (the
    // timeout's DOMException): a deploy, say. The same record, and anything
    // newer, goes again; the token's expiry ends the trying, by the API
    // refusing it.
    if (!(error instanceof TypeError) && !(error instanceof DOMException))
      throw error;
    dirty = true;
    await delay(REPORT_RETRY_MS);
  }
  inFlight = false;
  if (!refused && (dirty || (finish.ending !== undefined && !final)))
    void send();
}

function report(): void {
  if (refused) return;
  if (inFlight) dirty = true;
  else void send();
}

// ---- the recording proxy ----

const decoders: Record<string, (input: Buffer) => Promise<Buffer>> = {
  gzip: promisify(gunzip),
  'x-gzip': promisify(gunzip),
  deflate: promisify(inflate),
  br: promisify(brotliDecompress),
  zstd: promisify(zstdDecompress),
};

/** The page as text, decoded from how the site compressed it; null if not text. */
async function textOf(
  raw: Buffer,
  contentType: string | null,
  encoding: string | null,
): Promise<string | null> {
  if (
    contentType === null ||
    !/^(text\/|application\/(json|xml|xhtml\+xml)|application\/[a-z.+-]*\+(json|xml))/iu.test(
      contentType,
    )
  )
    return null;
  let body = raw;
  for (const coding of (encoding ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '' && part !== 'identity')
    .reverse()) {
    const decode = decoders[coding];
    if (decode === undefined) return null;
    body = await decode(body);
  }
  return body.toString('utf8');
}

/**
 * Why a request to the site got no answer, in the words a person reads on the
 * journey: by Node's error code, never the error's own text, which names
 * addresses, ports and TLS internals, and stays in the sandbox's log.
 */
const SITE_ERRORS: Readonly<Record<string, string>> = {
  ENOTFOUND: "The site's address could not be found.",
  EAI_AGAIN: "The site's address could not be looked up in time.",
  ECONNREFUSED: 'The site refused the connection.',
  ECONNRESET: 'The site closed the connection before it answered.',
  EPIPE: 'The site closed the connection before it answered.',
  ETIMEDOUT: 'The site took too long to answer.',
  EHOSTUNREACH: 'The site could not be reached.',
  ENETUNREACH: 'The site could not be reached.',
};
const SITE_UNREACHABLE = 'The site could not be reached.';
/** Its certificate failed: OpenSSL's codes, and Node's own `ERR_TLS_` ones. */
const SITE_CERTIFICATE = "The site's secure connection could not be trusted.";
/** The page arrived and we could not read it: ours to fix, not the site's. */
const OUR_SIDE =
  'This page could not be read because of a problem on our side.';

function siteErrorOf(error: unknown): string {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  if (code === undefined) return SITE_UNREACHABLE;
  if (
    /^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/u.test(code)
  )
    return SITE_CERTIFICATE;
  return SITE_ERRORS[code] ?? SITE_UNREACHABLE;
}

let nextSeq = 0;
const proxy = new Proxy();
/** Each request's entry, so an error on it marks it rather than adding one. */
const entries = new WeakMap<object, Request>();

proxy.onError((ctx, error) => {
  // The site could not be reached (DNS, a refused connection, its TLS): the
  // proxy never sees an answer, so the request ends here, with why. The proxy
  // has already written the error itself to the sandbox's log.
  const message = siteErrorOf(error);
  const own = ctx ? entries.get(ctx) : undefined;
  if (own !== undefined) {
    own.error ??= message;
    own.endedAt ??= Date.now();
    return;
  }
  const request = ctx?.clientToProxyRequest;
  network.push({
    seq: nextSeq++,
    t: Date.now(),
    method: request?.method ?? 'CONNECT',
    url: request?.url ?? '',
    userAgent: request?.headers['user-agent'] ?? null,
    status: null,
    location: null,
    contentType: null,
    bytes: null,
    endedAt: Date.now(),
    error: message,
  });
});

proxy.onRequest((ctx, callback) => {
  const request = ctx.clientToProxyRequest;
  const entry: Request = {
    seq: nextSeq++,
    t: Date.now(),
    method: request.method ?? 'GET',
    url: `${ctx.isSSL ? 'https' : 'http'}://${request.headers.host ?? ''}${request.url ?? ''}`,
    userAgent: request.headers['user-agent'] ?? null,
    status: null,
    location: null,
    contentType: null,
    bytes: null,
    endedAt: null,
    error: null,
  };
  network.push(entry);
  entries.set(ctx, entry);
  const keepBody = entry.userAgent?.startsWith(FETCH_AGENT) === true;
  const chunks: Buffer[] = [];
  let encoding: string | null = null;
  ctx.onResponse((response, done) => {
    const answer = response.serverToProxyResponse;
    entry.status = answer?.statusCode ?? null;
    entry.location = answer?.headers.location ?? null;
    entry.contentType = answer?.headers['content-type'] ?? null;
    encoding = answer?.headers['content-encoding'] ?? null;
    done();
  });
  ctx.onResponseData((_response, chunk, done) => {
    if (keepBody) chunks.push(chunk);
    entry.bytes = (entry.bytes ?? 0) + chunk.length;
    done(null, chunk);
  });
  ctx.onResponseEnd((_response, done) => {
    entry.endedAt = Date.now();
    entry.bytes ??= 0;
    if (!keepBody) {
      done();
      return;
    }
    textOf(Buffer.concat(chunks), entry.contentType, encoding)
      .then((body) => {
        if (body !== null) pages.push({ seq: entry.seq, body });
      })
      .catch((error: unknown) => {
        console.error('a page could not be decoded', error);
        entry.error = OUR_SIDE;
      })
      .finally(() => {
        done();
      });
  });
  callback();
});

const upstream = process.env.AGENTRAIL_SANDBOX_UPSTREAM;
const upstreamAgents = upstream
  ? {
      httpAgent: new HttpAgent({ proxyEnv: { HTTP_PROXY: upstream } }),
      httpsAgent: new HttpsAgent({ proxyEnv: { HTTPS_PROXY: upstream } }),
    }
  : {};
await new Promise<void>((resolve, reject) => {
  proxy.listen(
    {
      host: '127.0.0.1',
      port: PROXY_PORT,
      sslCaDir: CA_DIR,
      ...upstreamAgents,
    },
    (error) => (error ? reject(error) : resolve()),
  );
});

// ---- the agent ----

const proxyUrl = `http://127.0.0.1:${String(PROXY_PORT)}`;
const child = spawn(
  'claude',
  [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    model,
    '--tools',
    'WebFetch,WebSearch',
    '--allowedTools',
    'WebFetch,WebSearch',
  ],
  {
    env: {
      ...process.env,
      HTTPS_PROXY: proxyUrl,
      HTTP_PROXY: proxyUrl,
      NODE_EXTRA_CA_CERTS: join(CA_DIR, 'certs', 'ca.pem'),
      ...(upstream ? { NO_PROXY: '127.0.0.1,localhost' } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);

/**
 * Whether a line of Claude Code's is a step starting or ending: a tool call
 * (`assistant` with a `tool_use`), its result (`user`), or the end (`result`).
 */
function isStep(line: string): boolean {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch (error) {
    // Claude Code's output is one JSON object per line; anything else is
    // kept in the record, and is not a step.
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  if (typeof event !== 'object' || event === null) return false;
  const { type, message } = event as { type?: unknown; message?: unknown };
  if (type === 'user' || type === 'result') return true;
  if (type !== 'assistant' || typeof message !== 'object' || message === null)
    return false;
  const { content } = message as { content?: unknown };
  return (
    Array.isArray(content) &&
    content.some(
      (block: unknown) =>
        typeof block === 'object' &&
        block !== null &&
        (block as { type?: unknown }).type === 'tool_use',
    )
  );
}

function lines(stream: NodeJS.ReadableStream, name: AgentLine['stream']): void {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    pending += chunk;
    let end = pending.indexOf('\n');
    let step = false;
    while (end !== -1) {
      const line = pending.slice(0, end);
      agent.push({ t: Date.now(), stream: name, line });
      if (name === 'stdout' && isStep(line)) step = true;
      pending = pending.slice(end + 1);
      end = pending.indexOf('\n');
    }
    if (step) report();
  });
  stream.on('end', () => {
    if (pending !== '')
      agent.push({ t: Date.now(), stream: name, line: pending });
  });
}
lines(child.stdout, 'stdout');
lines(child.stderr, 'stderr');

finish.ending = await new Promise<NonNullable<typeof finish.ending>>(
  (resolve) => {
    child.on('error', (error) =>
      resolve({ exitCode: null, error: error.message }),
    );
    child.on('close', (code) => resolve({ exitCode: code, error: null }));
  },
);
proxy.close();
report();
await finalAccepted;
process.exit(0);
