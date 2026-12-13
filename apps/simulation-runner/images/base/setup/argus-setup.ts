#!/usr/bin/env node
/**
 * `argus-setup prepare` and `argus-setup state-read` (runtime LLD 5.4): the
 * product requests a run makes for itself, before and after the agent.
 *
 * The runner runs this with `docker exec` in the run's proxy container, with
 * the assignment's `proxy` value as `AGENTRAIL_PROXY` in the exec's environment.
 * Nothing on the run network can read it: the agent's container shares no
 * namespace with this one.
 *
 * Every request goes through mitmproxy's second listener, an explicit HTTP
 * proxy on this container's own loopback (`NODE_USE_ENV_PROXY`, `HTTPS_PROXY`
 * and `NODE_EXTRA_CA_CERTS`, set by the runner), so it is recorded in
 * network.jsonl like the agent's, and the placeholder it carries is swapped
 * for the key on the product's hosts there: this program never holds the key.
 *
 * Stdout is the record: `prepare` writes one JSON line per step, which the
 * runner stores as setup.jsonl, and `state-read` one JSON array, stored as
 * state-read.json. The exit code is the contract with the runner:
 *
 *   0  done
 *   3  a seed request failed: answered other than 2xx, or not at all
 *   4  the test account could not sign in: the one-page sign-in failed, or
 *      the restored state's signed-in page did not load, asks for a second
 *      factor, or shows an account, organization or app error
 *   5  the saved sign-in no longer works: the restored state's signed-in page
 *      is a sign-in or session-expired page, or the token's check was
 *      answered 401 or 403
 *   anything else is ours, with the reason on stderr
 *
 * `prepare` takes the browser's CDP endpoint as its one argument when the run
 * has a browser: the sign-in and the restore need it, and it is not secret.
 *
 * Node runs it as it is: it imports no package beyond its own image's files.
 */

import { restoreState, type SavedBrowserState } from './restore-state.ts';
import {
  diagnosticUrl,
  judgeSignedIn,
  restoredOutcome,
  SAVED_SIGN_IN_STALE,
  SIGN_IN_FAILED,
  signIn,
} from './sign-in.ts';

interface ProductRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

interface ProxyInput {
  readonly personaBaseUrl: string;
  readonly keySwap?: {
    readonly placeholder: string;
    readonly value: string;
    readonly hosts: readonly string[];
  };
  readonly keySwaps?: readonly {
    readonly placeholder: string;
    readonly value: string;
    readonly hosts: readonly string[];
  }[];
  readonly signIn?: {
    readonly url: string;
    readonly login: string;
    readonly password: string;
  };
  readonly browserState?: SavedBrowserState & { readonly login: string };
  readonly tokenCheck?: ProductRequest;
  readonly seedRequests: readonly ProductRequest[];
  readonly stateReads: readonly (ProductRequest & { readonly key: string })[];
}

type Answer =
  | {
      readonly response: {
        readonly status: number;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: string;
      };
    }
  | { readonly error: string };

/**
 * How long one seed or state read may take, its whole answer read
 * (the user, 2026-11-05): one that takes longer has no answer.
 */
const PRODUCT_READ_LIMIT_MS = 60_000;

const SEED_FAILED = 3;

/** A setting this program needs is not there, or is not what it should be. */
class SetupInputError extends Error {
  override readonly name = 'SetupInputError';
}

function readInput(): ProxyInput {
  const text = process.env.AGENTRAIL_PROXY ?? process.env.ARGUS_PROXY;
  if (text === undefined) {
    throw new SetupInputError('AGENTRAIL_PROXY is not set');
  }
  return JSON.parse(text) as ProxyInput;
}

function line(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const NO_ANSWER_IN_TIME = `no whole answer within ${String(PRODUCT_READ_LIMIT_MS / 1000)} seconds`;

/** The limit running out, as `fetch` and the body read reject with it. */
function outOfTime(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError';
}

/**
 * One request through the proxy, with what came back. A request that got no
 * answer -- refused, reset, a name that does not resolve, or none whole
 * within the limit -- is that, in the words of what refused it.
 */
async function send(request: ProductRequest): Promise<Answer> {
  const signal = AbortSignal.timeout(PRODUCT_READ_LIMIT_MS);
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      signal,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
  } catch (error: unknown) {
    if (outOfTime(error)) return { error: NO_ANSWER_IN_TIME };
    // `fetch` rejects with a TypeError whose cause is the socket's error.
    if (error instanceof TypeError) return { error: describe(error) };
    throw error;
  }
  let body: string;
  try {
    body = await response.text();
  } catch (error: unknown) {
    if (outOfTime(error)) return { error: NO_ANSWER_IN_TIME };
    // A body that breaks off or will not decode is the request failing, as
    // no answer is: the seed fails by its own exit, and a state read is kept
    // beside the others rather than ending them all.
    if (error instanceof TypeError) {
      return {
        error: `the answer's body could not be read: ${describe(error)}`,
      };
    }
    throw error;
  }
  return {
    response: {
      status: response.status,
      headers: Object.fromEntries(
        [...response.headers].map(([name, value]) => [
          name,
          name === 'set-cookie' ? markedSetCookie(value) : value,
        ]),
      ),
      body,
    },
  };
}

/**
 * A Set-Cookie header with its cookie's value marked, its name and
 * attributes kept: a session a sign-in issues is a credential the run's
 * secret marker is never told, as the proxy's record marks it too.
 */
function markedSetCookie(header: string): string {
  const end = header.indexOf(';');
  const cookie = end === -1 ? header : header.slice(0, end);
  const equals = cookie.indexOf('=');
  if (equals === -1) return header;
  return `${cookie.slice(0, equals + 1)}[argus-secret]${end === -1 ? '' : header.slice(end)}`;
}

function describe(error: Error): string {
  const cause: unknown = error.cause;
  return cause instanceof Error
    ? `${error.message}: ${cause.message}`
    : error.message;
}

async function prepare(
  input: ProxyInput,
  cdpEndpoint: string | undefined,
): Promise<number> {
  const allSwaps =
    input.keySwaps && input.keySwaps.length > 0
      ? input.keySwaps
      : input.keySwap !== undefined
        ? [input.keySwap]
        : [];
  for (const swap of allSwaps) {
    line({
      step: 'key_placed',
      placement: 'proxy_swap',
      hosts: swap.hosts,
      at: new Date().toISOString(),
    });
  }
  // In order: a later seed may need what an earlier one made.
  for (const request of input.seedRequests) {
    const answer = await send(request);
    line({ step: 'seed', request, ...answer, at: new Date().toISOString() });
    if ('error' in answer) return SEED_FAILED;
    if (answer.response.status < 200 || answer.response.status > 299) {
      return SEED_FAILED;
    }
  }
  if (input.signIn !== undefined) {
    if (cdpEndpoint === undefined) {
      throw new SetupInputError(
        'the run signs in to a test account, and no browser endpoint was given',
      );
    }
    const { url, login, password } = input.signIn;
    const result = await signIn({
      cdpEndpoint,
      personaBaseUrl: input.personaBaseUrl,
      url,
      login,
      password,
    });
    // The password is never written: the login and the page are enough to
    // say which account signed in where.
    line({
      step: 'sign_in',
      url,
      login,
      state: result.state,
      page: result.url,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      at: new Date().toISOString(),
    });
    if (result.state !== 'signed_in') {
      const detail = result.reason === undefined ? '' : ` (${result.reason})`;
      process.stderr.write(
        `sign_in: ${result.state} on ${diagnosticUrl(result.url)}${detail}\n`,
      );
      return SIGN_IN_FAILED;
    }
  }
  if (input.browserState !== undefined) {
    if (cdpEndpoint === undefined) {
      throw new SetupInputError(
        'the run restores a saved sign-in, and no browser endpoint was given',
      );
    }
    const restored = await restoreState({
      cdpEndpoint,
      state: input.browserState,
    });
    // Counts and the page only: no cookie or item value is written.
    const restoreLine = {
      step: 'restore_state',
      login: input.browserState.login,
      cookies: restored.cookies,
      origins: restored.origins,
    };
    // A signed-in page that never loads -- no load, no answer, or the
    // product's 5xx -- is not a stale state: nothing is cleared, and the run
    // ends as a sign-in that could not finish.
    if (restored.page === undefined) {
      line({
        ...restoreLine,
        page: input.browserState.signedInUrl,
        state: 'did_not_load',
        // Left out of the line when Chromium and the product said nothing.
        notLoaded: restored.notLoaded,
        at: new Date().toISOString(),
      });
      const detail =
        restored.notLoaded === undefined ? '' : ` (${restored.notLoaded})`;
      process.stderr.write(
        `restore_state: did_not_load on ${diagnosticUrl(input.browserState.signedInUrl)}${detail}\n`,
      );
      return SIGN_IN_FAILED;
    }
    const judged = await judgeSignedIn({
      cdpEndpoint,
      personaBaseUrl: input.personaBaseUrl,
      targetId: restored.targetId,
    });
    const outcome = restoredOutcome(judged);
    line({
      ...restoreLine,
      page: judged.url,
      state: outcome.recorded,
      at: new Date().toISOString(),
    });
    if (outcome.recorded !== 'signed_in') {
      process.stderr.write(outcome.diagnostic);
      return outcome.exit;
    }
  }
  if (input.tokenCheck !== undefined) {
    const answer = await send(input.tokenCheck);
    // The method and the address only: the headers carry the placeholder
    // the proxy swaps, and the answer's body is the product's.
    line({
      step: 'token_check',
      method: input.tokenCheck.method,
      url: input.tokenCheck.url,
      ...('error' in answer
        ? { error: answer.error }
        : { status: answer.response.status }),
      at: new Date().toISOString(),
    });
    // Only a refusal says the token no longer works (LLD A-D7); any other
    // answer, or none, is recorded and the run goes on.
    if (
      'response' in answer &&
      (answer.response.status === 401 || answer.response.status === 403)
    ) {
      process.stderr.write(
        `token_check: ${String(answer.response.status)} on ${diagnosticUrl(input.tokenCheck.url)}\n`,
      );
      return SAVED_SIGN_IN_STALE;
    }
  }
  return 0;
}

async function stateRead(input: ProxyInput): Promise<number> {
  const reads: unknown[] = [];
  // In order, as the content lists them.
  for (const { key, ...request } of input.stateReads) {
    const answer = await send(request);
    // A failed read is recorded with what came back; it never fails the run.
    reads.push({ key, request, ...answer, at: new Date().toISOString() });
  }
  line(reads);
  return 0;
}

const command = process.argv[2];
const input = readInput();
if (command === 'prepare') {
  process.exitCode = await prepare(input, process.argv[3]);
} else if (command === 'state-read') {
  process.exitCode = await stateRead(input);
} else {
  process.stderr.write(
    `usage: argus-setup prepare [cdp endpoint] | state-read (given ${String(command)})\n`,
  );
  process.exitCode = 2;
}
