import { randomUUID } from 'node:crypto';

import {
  INSPECTION_REDIRECT_URI,
  type SimulationInspectionAssignment,
  type SimulationInspectionOutcome,
  type SimulationInspectionReport,
} from '@agentrail/contracts';
import {
  Client,
  discoverOAuthServerInfo,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  LATEST_PROTOCOL_VERSION,
  OAuthError,
  ProtocolError,
  registerClient,
  RegistrationRejectedError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  startAuthorization,
  StreamableHTTPClientTransport,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
} from '@modelcontextprotocol/client';
import { ZodError } from 'zod';

import { PrivateAddressError } from './public-fetch.js';

/**
 * One connector inspection's sequence (runtime LLD 26), in the runner
 * process: read the server's sign-in metadata, hold a client at its
 * authorization server, sign in with the test account in a browser, open an
 * MCP session and list everything, and read the public pages. What was read is
 * reported raw; the API scores it.
 *
 * The MCP and OAuth steps are the maintained SDK's. The access token lives in
 * one local constant: it is never logged, reported or written, and the
 * recording `fetch` never keeps a token endpoint's answer.
 */

/** The whole inspection's budget, a probe's (the user, 2026-11-05). */
export const INSPECTION_TIME_LIMIT_MS = 5 * 60_000;

/** How long one public page is waited for. */
const PAGE_TIMEOUT_MS = 15_000;

/**
 * The most pages of one list the client reads, so a cursor that never ends
 * cannot hold the check: past it the list is left unread.
 */
const LIST_PAGE_LIMIT = 100;

const CLIENT_INFO = { name: 'agentrail-submission-check', version: '1' };

/** What we register as at a server that registers clients dynamically. */
const CLIENT_METADATA: OAuthClientMetadata = {
  client_name: 'Agentrail submission check',
  redirect_uris: [INSPECTION_REDIRECT_URI],
  grant_types: ['authorization_code'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};

/** How a browser sign-in ended: the redirect it reached, or why not. */
export type SignInResult =
  | { readonly kind: 'redirected'; readonly url: string }
  | { readonly kind: 'second_factor' }
  | { readonly kind: 'consent_not_found' }
  | { readonly kind: 'sign_in_failed'; readonly reason: string };

/** Signs in with the test login, from the authorization URL to the redirect. */
export type SignIn = (
  request: {
    readonly inspectionId: string;
    readonly authorizationUrl: URL;
    readonly login: string;
    readonly password: string;
  },
  signal: AbortSignal,
) => Promise<SignInResult>;

/** The browser could not be started or reached on this host: ours. */
export class InspectionBrowserError extends Error {
  override readonly name = 'InspectionBrowserError';
}

export interface InspectionDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly signIn: SignIn;
  /** A step worth a line. Never handed a value from the assignment. */
  readonly event: (
    event: Record<string, unknown> & { readonly message: string },
  ) => void;
  /** A fault of ours that ended the inspection, logged and reported. */
  readonly problem: (error: Error) => void;
}

export type InspectionReading = Omit<
  SimulationInspectionReport,
  'runnerId' | 'inspectionId'
>;

export type InspectionResult =
  | { readonly kind: 'read'; readonly reading: InspectionReading }
  | { readonly kind: 'abandoned' }
  /**
   * A fault of ours no step names. What was read up to it is kept, a client
   * it registered included, so the next check does not register again.
   */
  | {
      readonly kind: 'failed';
      readonly reading: InspectionReading;
      readonly error: unknown;
    };

const METADATA_PATHS = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
];

const hrefOf = (input: string | URL | Request): string =>
  input instanceof Request ? input.url : String(input);

/** A step that ended the inspection, and how. */
interface Stop {
  readonly stop: SimulationInspectionOutcome;
}
const stop = (outcome: SimulationInspectionOutcome): Stop => ({
  stop: outcome,
});
const stopped = (value: object): value is Stop => 'stop' in value;

/**
 * The SDK's refusals of how this process used the client, never of anything
 * the server sent: a bug of ours.
 */
const CLIENT_MISUSE: ReadonlySet<SdkErrorCode> = new Set([
  SdkErrorCode.NotConnected,
  SdkErrorCode.AlreadyConnected,
  SdkErrorCode.NotInitialized,
  SdkErrorCode.CapabilityNotSupported,
  SdkErrorCode.MethodNotSupportedByProtocolVersion,
]);

/**
 * An answer the server sent that the SDK could not read as what was asked
 * for: not JSON (`SyntaxError`), JSON of the wrong shape (`ZodError`, raw
 * from the transport), or one of the SDK's refusals of the exchange
 * (`SdkError`: an invalid result, an unexpected content type, a status it
 * does not accept, more pages than the limit, no answer in time). The
 * server's, so it is a result. Asked only once the signal is known not to
 * have aborted: the SDK names a stop `SdkError` too.
 */
function unreadable(error: unknown): error is Error {
  return (
    (error instanceof SdkError && !CLIENT_MISUSE.has(error.code)) ||
    error instanceof ZodError ||
    error instanceof SyntaxError
  );
}

/**
 * Read through a call: the signal can abort between any two awaits, which a
 * property read narrowed by an earlier check would not show.
 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** One inspection's state, shared by its steps. */
interface Inspection {
  readonly deps: InspectionDependencies;
  readonly assignment: SimulationInspectionAssignment;
  readonly signal: AbortSignal;
  readonly reading: Writable<InspectionReading>;
  /** `fetch` under the inspection's signal. Keeps nothing. */
  readonly fetch: typeof globalThis.fetch;
  /**
   * The SDK's `fetch` for discovery and registration: metadata documents are
   * kept whole, a registration only by its status. Never a token endpoint's.
   */
  readonly recording: typeof globalThis.fetch;
  registrationUrl: string | null;
  registrationStatus: number | null;
  /**
   * The protected resource metadata the server's challenge names, kept by
   * the recording `fetch` wherever it lives (RFC 9728 lets it sit outside
   * the well-known path).
   */
  resourceMetadataUrl: string | null;
}

type Discovered = Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
type ServerMetadata = NonNullable<Discovered['authorizationServerMetadata']>;

function inspection(
  deps: InspectionDependencies,
  assignment: SimulationInspectionAssignment,
  signal: AbortSignal,
): Inspection {
  const signalled: typeof globalThis.fetch = (input, init) =>
    deps.fetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
    });
  const state: Inspection = {
    deps,
    assignment,
    signal,
    reading: {
      outcome: 'inspected',
      challenge: null,
      metadata: [],
      registration: null,
      registeredClient: null,
      mcp: null,
      pages: [],
    },
    fetch: signalled,
    recording: async (input, init) => {
      const href = hrefOf(input);
      const metadata =
        href === state.resourceMetadataUrl ||
        METADATA_PATHS.some((path) => href.includes(path));
      let response: Response;
      try {
        response = await signalled(input, init);
      } catch (error: unknown) {
        if (metadata && error instanceof TypeError)
          state.reading.metadata.push({ url: href, status: null, body: null });
        throw error;
      }
      if (metadata)
        state.reading.metadata.push({
          url: href,
          status: response.status,
          body: await response.clone().text(),
        });
      if (href === state.registrationUrl)
        state.registrationStatus = response.status;
      return response;
    },
    registrationUrl: null,
    registrationStatus: null,
    resourceMetadataUrl: null,
  };
  return state;
}

/** The server's answer to an unsigned initialize; a 401 names its sign-in. */
async function challenge(ctx: Inspection): Promise<Response | Stop> {
  let answer: Response;
  try {
    answer = await ctx.fetch(ctx.assignment.serverUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': LATEST_PROTOCOL_VERSION,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: CLIENT_INFO,
        },
      }),
    });
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) throw error;
    ctx.reading.challenge = { status: null, headers: [] };
    return stop('server_unreachable');
  }
  await answer.body?.cancel();
  const authenticate = answer.headers.get('www-authenticate');
  ctx.reading.challenge = {
    status: answer.status,
    headers:
      authenticate === null
        ? []
        : [{ name: 'www-authenticate', value: authenticate }],
  };
  return answer;
}

/** The protected resource and authorization server metadata (RFC 9728, 8414). */
async function discover(
  ctx: Inspection,
  answer: Response,
): Promise<Discovered | Stop> {
  const { resourceMetadataUrl } = extractWWWAuthenticateParams(answer);
  ctx.resourceMetadataUrl = resourceMetadataUrl?.href ?? null;
  try {
    return await discoverOAuthServerInfo(ctx.assignment.serverUrl, {
      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
      fetchFn: ctx.recording,
    });
  } catch (error: unknown) {
    if (
      isAborted(ctx.signal) ||
      !(error instanceof Error) ||
      error instanceof PrivateAddressError
    )
      throw error;
    // The SDK names a metadata document it cannot use only by its message
    // (an HTTP status, an issuer that does not match, the schema it
    // failed); the documents themselves are in the report either way.
    ctx.deps.event({
      message: 'the server’s sign-in metadata could not be used',
      inspectionId: ctx.assignment.inspectionId,
      reason: error.message,
    });
    return stop('sign_in_failed');
  }
}

/**
 * A client at the authorization server: our metadata document where it reads
 * one, the client an earlier check registered, or one registered now and
 * reported so it is kept. Never a second registration while one is kept.
 */
async function holdClient(
  ctx: Inspection,
  info: Discovered,
  metadata: ServerMetadata,
): Promise<OAuthClientInformationMixed | Stop> {
  const { assignment, reading } = ctx;
  if (
    metadata.client_id_metadata_document_supported === true &&
    assignment.clientMetadataUrl !== null
  ) {
    reading.registration = { kind: 'client_metadata_document', status: null };
    return { client_id: assignment.clientMetadataUrl };
  }
  const stored = assignment.clients.find((c) => c.issuer === metadata.issuer);
  if (stored) {
    reading.registration = { kind: 'stored', status: null };
    return {
      client_id: stored.clientId,
      ...(stored.clientSecret === null
        ? {}
        : { client_secret: stored.clientSecret }),
    };
  }
  if (metadata.registration_endpoint === undefined) {
    reading.registration = { kind: 'refused', status: null };
    return stop('registration_refused');
  }
  ctx.registrationUrl = metadata.registration_endpoint;
  try {
    const registered = await registerClient(info.authorizationServerUrl, {
      metadata,
      clientMetadata: CLIENT_METADATA,
      fetchFn: ctx.recording,
    });
    reading.registration = {
      kind: 'registered',
      status: ctx.registrationStatus,
    };
    reading.registeredClient = {
      issuer: metadata.issuer,
      clientId: registered.client_id,
      clientSecret: registered.client_secret ?? null,
    };
    return registered;
  } catch (error: unknown) {
    if (error instanceof RegistrationRejectedError) {
      reading.registration = { kind: 'refused', status: error.status };
      return stop('registration_refused');
    }
    if (isAborted(ctx.signal)) throw error;
    // No answer: fetch names every network failure a TypeError.
    if (error instanceof TypeError) return stop('server_unreachable');
    // An answer that gave no client: a body that is not JSON, or JSON
    // without a client id. The status it came with is reported.
    if (!unreadable(error)) throw error;
    ctx.deps.event({
      message: 'the registration answer named no client',
      inspectionId: assignment.inspectionId,
      error: error.name,
    });
    reading.registration = { kind: 'refused', status: ctx.registrationStatus };
    return stop('registration_refused');
  }
}

/** PKCE with S256, the browser, and the code exchanged for a token. */
async function signInForToken(
  ctx: Inspection,
  info: Discovered,
  metadata: ServerMetadata,
  client: OAuthClientInformationMixed,
  account: { readonly login: string; readonly password: string },
): Promise<{ readonly token: string } | Stop> {
  const { inspectionId, serverUrl } = ctx.assignment;
  // The SDK refuses a server that cannot do this; the rules score why.
  if (
    !metadata.response_types_supported.includes('code') ||
    (metadata.code_challenge_methods_supported !== undefined &&
      !metadata.code_challenge_methods_supported.includes('S256'))
  )
    return stop('sign_in_failed');
  const resource = new URL(info.resourceMetadata?.resource ?? serverUrl);
  const scope = info.resourceMetadata?.scopes_supported?.join(' ');
  const state = randomUUID();
  const { authorizationUrl, codeVerifier } = await startAuthorization(
    info.authorizationServerUrl,
    {
      metadata,
      clientInformation: client,
      redirectUrl: INSPECTION_REDIRECT_URI,
      state,
      resource,
      ...(scope ? { scope } : {}),
    },
  );
  const signedIn = await ctx.deps.signIn(
    { inspectionId, authorizationUrl, ...account },
    ctx.signal,
  );
  if (signedIn.kind !== 'redirected') {
    ctx.deps.event({
      message: 'the sign-in stopped',
      inspectionId,
      outcome: signedIn.kind,
      ...(signedIn.kind === 'sign_in_failed'
        ? { reason: signedIn.reason }
        : {}),
    });
    return stop(signedIn.kind);
  }
  const redirect = new URL(signedIn.url);
  const code = redirect.searchParams.get('code');
  if (redirect.searchParams.get('state') !== state || code === null) {
    ctx.deps.event({
      message: 'the sign-in came back without a code for this check',
      inspectionId,
      error: redirect.searchParams.get('error'),
    });
    return stop('sign_in_failed');
  }
  try {
    const tokens = await exchangeAuthorization(info.authorizationServerUrl, {
      metadata,
      clientInformation: client,
      authorizationCode: code,
      codeVerifier,
      redirectUri: INSPECTION_REDIRECT_URI,
      resource,
      // Never the recording fetch: this answer is the token.
      fetchFn: ctx.fetch,
    });
    return { token: tokens.access_token };
  } catch (error: unknown) {
    if (isAborted(ctx.signal)) throw error;
    return exchangeFailed(ctx, error);
  }
}

/** How a code exchange that threw ended, or the error when it is not the server's. */
function exchangeFailed(ctx: Inspection, error: unknown): Stop {
  const { inspectionId } = ctx.assignment;
  if (error instanceof OAuthError) {
    ctx.deps.event({
      message: 'the code could not be exchanged',
      inspectionId,
      reason: error.message,
    });
    return stop('sign_in_failed');
  }
  // No answer: fetch names every network failure a TypeError.
  if (error instanceof TypeError) return stop('server_unreachable');
  // A token endpoint that answered with no token in it: a page, or JSON
  // without an access token. Never its words: this answer is the token's.
  if (!unreadable(error)) throw error;
  ctx.deps.event({
    message: 'the code could not be exchanged',
    inspectionId,
    error: error.name,
  });
  return stop('sign_in_failed');
}

/**
 * What the MCP session is opened with: a test key as it is, a token the
 * test login signed in for, or nothing for a server that asks for no
 * sign-in. A server that asks for sign-in with no test account saved is read
 * as far as its metadata, and stops `inspected` there.
 */
async function bearerFor(
  ctx: Inspection,
): Promise<{ readonly bearer: string | null } | Stop> {
  const { credential } = ctx.assignment;
  if (credential.kind === 'api_key') return { bearer: credential.key };
  const answer = await challenge(ctx);
  if (stopped(answer)) return answer;
  if (answer.status !== 401) return { bearer: null };
  const info = await discover(ctx, answer);
  if (stopped(info)) return info;
  if (credential.kind === 'none') return stop('inspected');
  const metadata = info.authorizationServerMetadata;
  if (!metadata) return stop('sign_in_failed');
  const client = await holdClient(ctx, info, metadata);
  if (stopped(client)) return client;
  const signedIn = await signInForToken(
    ctx,
    info,
    metadata,
    client,
    credential,
  );
  return stopped(signedIn) ? signedIn : { bearer: signedIn.token };
}

/**
 * One list, whole: the client reads every page in one call, following each
 * next cursor up to `LIST_PAGE_LIMIT` pages, and reports them as one answer.
 * A page it could not read leaves the whole list unread, never part of it,
 * and the API scores no list it has no answer for.
 */
async function readList(
  ctx: Inspection,
  method: string,
  list: () => Promise<Record<string, unknown>>,
  results: NonNullable<InspectionReading['mcp']>,
): Promise<void> {
  try {
    results.push({ method, result: await list() });
  } catch (error: unknown) {
    if (isAborted(ctx.signal)) throw error;
    // The server's, each of them: an error it answered with, an answer the
    // client could not read (a tool without an object input schema, a hint
    // that is not a boolean, more pages than the limit), or a connection it
    // dropped. The rest of the session is still read.
    if (
      !(error instanceof ProtocolError) &&
      !(error instanceof TypeError) &&
      !unreadable(error)
    )
      throw error;
    ctx.deps.event({
      message: 'the server’s list could not be read',
      inspectionId: ctx.assignment.inspectionId,
      method,
      error: error.name,
      ...(error instanceof ProtocolError || error instanceof SdkError
        ? { code: error.code }
        : {}),
    });
  }
}

/** How a session the client could not open ended, or the error when it is not the server's. */
function sessionRefused(
  ctx: Inspection,
  error: unknown,
): SimulationInspectionOutcome {
  const { inspectionId } = ctx.assignment;
  if (error instanceof TypeError) return 'server_unreachable';
  if (error instanceof SdkHttpError) {
    ctx.deps.event({
      message: 'the MCP server refused the session',
      inspectionId,
      status: error.status,
    });
    if (error.status === 401 || error.status === 403) return 'sign_in_failed';
    // A 429 or a 5xx is a server, or the proxy before it, that could not
    // serve the session now: try again later. Any other status answered, but
    // not as an MCP server -- most often a site's page at a URL that is not
    // its MCP endpoint (404, 405).
    return error.status === 429 || error.status >= 500
      ? 'server_unreachable'
      : 'server_invalid';
  }
  // No answer in time is no answer.
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
    return 'server_unreachable';
  // It answered, but not as an MCP server: a page, JSON that is no MCP
  // answer, a handshake the client cannot read, or an error for one.
  if (!(error instanceof ProtocolError) && !unreadable(error)) throw error;
  ctx.deps.event({
    message: 'the server did not answer as an MCP server',
    inspectionId,
    error: error.name,
    ...(error instanceof ProtocolError || error instanceof SdkError
      ? { code: error.code }
      : {}),
  });
  return 'server_invalid';
}

/** The MCP session: its handshake, then every list it offers, every page. */
async function readSession(
  ctx: Inspection,
  bearer: string | null,
): Promise<SimulationInspectionOutcome> {
  const { signal } = ctx;
  const transport = new StreamableHTTPClientTransport(
    new URL(ctx.assignment.serverUrl),
    {
      fetch: ctx.fetch,
      requestInit: {
        headers: bearer === null ? {} : { authorization: `Bearer ${bearer}` },
      },
    },
  );
  const mcp = new Client(CLIENT_INFO, { listMaxPages: LIST_PAGE_LIMIT });
  try {
    await mcp.connect(transport, { signal });
  } catch (error: unknown) {
    if (isAborted(signal)) throw error;
    return sessionRefused(ctx, error);
  }
  const results: NonNullable<InspectionReading['mcp']> = [];
  ctx.reading.mcp = results;
  try {
    const capabilities = mcp.getServerCapabilities() ?? {};
    const instructions = mcp.getInstructions();
    results.push({
      method: 'initialize',
      result: {
        protocolVersion: mcp.getNegotiatedProtocolVersion() ?? null,
        capabilities,
        serverInfo: mcp.getServerVersion() ?? null,
        ...(instructions === undefined ? {} : { instructions }),
      },
    });
    // No cursor: the client reads every page itself.
    const options = { signal };
    if (Object.hasOwn(capabilities, 'tools'))
      await readList(
        ctx,
        'tools/list',
        () => mcp.listTools(undefined, options),
        results,
      );
    if (Object.hasOwn(capabilities, 'resources'))
      await readList(
        ctx,
        'resources/list',
        () => mcp.listResources(undefined, options),
        results,
      );
    if (Object.hasOwn(capabilities, 'prompts'))
      await readList(
        ctx,
        'prompts/list',
        () => mcp.listPrompts(undefined, options),
        results,
      );
  } finally {
    await mcp.close();
  }
  return 'inspected';
}

/** Each public page's status, and whether it has a body. */
async function readPages(ctx: Inspection): Promise<void> {
  for (const url of ctx.assignment.pages) {
    if (isAborted(ctx.signal)) return;
    try {
      const response = await ctx.deps.fetch(url, {
        headers: { accept: 'text/html,*/*' },
        signal: AbortSignal.any([
          ctx.signal,
          AbortSignal.timeout(PAGE_TIMEOUT_MS),
        ]),
      });
      const text = await response.text();
      ctx.reading.pages.push({
        url,
        status: response.status,
        nonEmpty: text.trim() !== '',
      });
    } catch (error: unknown) {
      if (isAborted(ctx.signal)) return;
      // A page at a private address is refused like the server would be:
      // the check says so, and reads no further page.
      if (error instanceof PrivateAddressError) {
        refused(ctx);
        return;
      }
      // No answer, or none in time: the page is unreachable, which is a result.
      if (
        !(error instanceof TypeError) &&
        !(error instanceof DOMException && error.name === 'TimeoutError')
      )
        throw error;
      ctx.reading.pages.push({ url, status: null, nonEmpty: false });
    }
  }
}

/** A step was sent to a private or internal address: the check says so. */
function refused(ctx: Inspection): void {
  ctx.deps.event({
    message: 'the inspection refused a private or internal address',
    inspectionId: ctx.assignment.inspectionId,
  });
  ctx.reading.outcome = 'private_address';
}

export async function runInspection(
  deps: InspectionDependencies,
  assignment: SimulationInspectionAssignment,
  abandoned: AbortSignal,
): Promise<InspectionResult> {
  const overTime = new AbortController();
  const timer = setTimeout(() => {
    overTime.abort();
  }, INSPECTION_TIME_LIMIT_MS);
  const signal = AbortSignal.any([abandoned, overTime.signal]);
  const ctx = inspection(deps, assignment, signal);

  /** Ends with `outcome`, the public pages read unless time ran out. */
  const end = async (
    outcome: SimulationInspectionOutcome,
  ): Promise<InspectionResult> => {
    ctx.reading.outcome = outcome;
    if (outcome !== 'time_limit') await readPages(ctx);
    if (isAborted(abandoned)) return { kind: 'abandoned' };
    if (isAborted(signal)) ctx.reading.outcome = 'time_limit';
    deps.event({
      message: 'the inspection read what it could',
      inspectionId: assignment.inspectionId,
      outcome: ctx.reading.outcome,
    });
    return { kind: 'read', reading: ctx.reading };
  };

  try {
    const bearer = await bearerFor(ctx);
    return await end(
      stopped(bearer) ? bearer.stop : await readSession(ctx, bearer.bearer),
    );
  } catch (error: unknown) {
    if (isAborted(abandoned)) return { kind: 'abandoned' };
    if (isAborted(signal)) return await end('time_limit');
    if (error instanceof InspectionBrowserError) {
      deps.problem(error);
      return await end('runner_failed');
    }
    if (error instanceof PrivateAddressError) {
      refused(ctx);
      return await end('private_address');
    }
    // What was read is kept, as it was when the fault came; the public
    // pages are not read after it.
    return {
      kind: 'failed',
      reading: { ...ctx.reading, outcome: 'runner_failed' },
      error,
    };
  } finally {
    clearTimeout(timer);
  }
}
