import { createSign } from 'node:crypto';

import { z } from 'zod';

import type {
  GithubDeployment,
  GithubFileRead,
  GithubRepository,
} from '../../ports/integration-vendor.js';
import { GithubRateLimitedError } from '../../ports/integration-vendor.js';
import {
  parseVendorAnswer,
  parseVendorJson,
  readVendorBody,
  vendorFailure,
  vendorFetch,
  type VendorRequestContext,
} from './vendor-http.js';

/**
 * What every caller of an Agentrail GitHub installation shares: the app's
 * own JWT, an installation token (for every repository and permission the
 * installation was granted for PR checks and the Brand Vault, scoped for SDK
 * setup), and the calls made with it. The token stays inside the closures of
 * `installationApi`, never in what they return.
 */

export const API = 'https://api.github.com/';
export const API_VERSION = '2022-11-28';
/** GitHub's largest page for its lists. */
export const PAGE_SIZE = 100;
/**
 * Status reads of one commit's deployments in flight at once: a commit
 * redeployed many times lists many deployments, each with its own status
 * request.
 */
export const STATUS_READS_AT_ONCE = 8;

export const errorAnswerSchema = z.looseObject({
  message: z.string().optional(),
});
/**
 * An unscoped token. GitHub's answer lists the `permissions` it holds, which
 * are the installation's, but its `installation-token` schema marks only
 * `token` and `expires_at` required
 * (https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app).
 */
const installationTokenSchema = z.looseObject({
  token: z.string().min(1),
  permissions: z.record(z.string(), z.string()).optional(),
});
const idAnswerSchema = z.looseObject({ id: z.number().int() });
export const treeSchema = z.looseObject({
  tree: z.array(
    z.looseObject({ path: z.string(), type: z.string(), sha: z.string() }),
  ),
  truncated: z.boolean(),
});
const environmentsSchema = z.looseObject({
  environments: z.array(z.looseObject({ name: z.string().min(1) })),
});
export const deploymentsSchema = z.array(
  z.looseObject({
    id: z.number().int(),
    sha: z.string().min(1),
    environment: z.string(),
  }),
);
const deploymentStatusesSchema = z.array(
  z.looseObject({
    state: z.string().min(1),
    environment_url: z.string().nullable().optional(),
  }),
);
/** GitHub marks each of these required on a repository. */
export const repositorySchema = z.looseObject({
  id: z.number().int(),
  name: z.string().min(1),
  owner: z.looseObject({ login: z.string().min(1) }),
  private: z.boolean(),
  default_branch: z.string().min(1),
  html_url: z.string().min(1),
  archived: z.boolean(),
  fork: z.boolean(),
  pushed_at: z.string().nullable(),
  /** GitHub's guess of the main language; null when it has none. */
  language: z.string().nullable().optional(),
});

export interface InstallationApiConfig {
  readonly clientId: string;
  readonly privateKey: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to point at local servers in tests. */
  readonly apiBaseUrl?: string;
}

export type InstallationApi = ReturnType<typeof installationApi>;

/**
 * What an installation token is minted for: GitHub's `repository_ids` and
 * `permissions` (https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app).
 * Without one, the token holds every repository and permission the
 * installation was granted.
 */
export interface TokenScope {
  readonly repositoryIds: readonly number[];
  readonly permissions: Readonly<Record<string, 'read' | 'write'>>;
}

export function apiUrl(
  config: Pick<InstallationApiConfig, 'apiBaseUrl'>,
  path: string,
  query: Record<string, string> = {},
): URL {
  const address = new URL(path, config.apiBaseUrl ?? API);
  for (const [name, value] of Object.entries(query)) {
    address.searchParams.set(name, value);
  }
  return address;
}

export function githubHeaders(
  authorization: string,
  accept = 'application/vnd.github+json',
) {
  return { accept, authorization, 'x-github-api-version': API_VERSION };
}

export function installationContext(
  config: Pick<InstallationApiConfig, 'requestTimeoutMs'>,
  doing: string,
): VendorRequestContext {
  return {
    provider: 'github',
    operation: 'read',
    doing,
    timeoutMs: config.requestTimeoutMs,
  };
}

/** GitHub's own words on a failed answer, which a failure keeps. */
export async function saidIn(
  call: VendorRequestContext,
  response: Response,
): Promise<string | undefined> {
  return errorAnswerSchema.safeParse(
    parseVendorJson(await readVendorBody(call, response)),
  ).data?.message;
}

/** Asks GitHub for a one-hour installation token, scoped when `scope` is given. */
export function requestInstallationToken(
  config: InstallationApiConfig,
  installationId: string,
  call: VendorRequestContext,
  scope?: TokenScope,
): Promise<Response> {
  const authorization = `Bearer ${appJwt(config, new Date())}`;
  const url = apiUrl(
    config,
    `app/installations/${installationId}/access_tokens`,
  );
  if (scope === undefined) {
    return vendorFetch(call, url, {
      method: 'POST',
      headers: githubHeaders(authorization),
    });
  }
  return vendorFetch(call, url, {
    method: 'POST',
    headers: {
      ...githubHeaders(authorization),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      repository_ids: scope.repositoryIds,
      permissions: scope.permissions,
    }),
  });
}

/**
 * Mints the installation's one-hour token, for every repository and
 * permission it was granted, and answers the calls made with it and the
 * permissions GitHub said the token holds: undefined when its answer left
 * them out, which says nothing about what the installation grants.
 */
export async function openInstallationApi(
  config: InstallationApiConfig,
  installationId: string,
) {
  const mint = installationContext(
    config,
    'Minting the GitHub installation token',
  );
  const minted = await requestInstallationToken(config, installationId, mint);
  if (!minted.ok) throw vendorFailure(mint, minted, await saidIn(mint, minted));
  const { token, permissions } = parseVendorAnswer(
    mint,
    minted,
    installationTokenSchema,
    parseVendorJson(await readVendorBody(mint, minted)),
  );
  return {
    api: installationApi(config, token, 'refuse'),
    permissions,
  };
}

/**
 * `GET /app/installations/{id}`, whose 200 marks `permissions`, `events` and
 * `html_url` required
 * (https://docs.github.com/en/rest/apps/apps#get-an-installation-for-the-authenticated-app).
 */
const installationAccessSchema = z.looseObject({
  suspended_at: z.string().nullable(),
  html_url: z.string().min(1),
  permissions: z.record(z.string(), z.string()),
  events: z.array(z.string()),
});
export type InstallationAccessAnswer = z.infer<typeof installationAccessSchema>;

/**
 * The installation as the app's own token reads it: what it may do, its
 * events, and whether it is suspended; `gone` on GitHub's 404. `rateLimits`
 * is as `failureOf` reads it: the app's own token has rate limits too, and
 * SDK setup's probe and refusal reasons wait them out rather than failing
 * for good.
 */
export async function readInstallation(
  config: Pick<
    InstallationApiConfig,
    'apiBaseUrl' | 'clientId' | 'privateKey' | 'requestTimeoutMs'
  >,
  installationId: string,
  rateLimits: 'refuse' | 'wait',
): Promise<
  { kind: 'gone' } | { kind: 'found'; installation: InstallationAccessAnswer }
> {
  const call: VendorRequestContext = {
    provider: 'github',
    operation: 'check',
    doing: "Reading what Agentrail's GitHub installation may do",
    timeoutMs: config.requestTimeoutMs,
  };
  const response = await vendorFetch(
    call,
    apiUrl(config, `app/installations/${installationId}`),
    { headers: githubHeaders(`Bearer ${appJwt(config, new Date())}`) },
  );
  if (response.status === 404) {
    await response.body?.cancel();
    return { kind: 'gone' };
  }
  if (!response.ok) throw await failureOf(call, response, rateLimits);
  return {
    kind: 'found',
    installation: parseVendorAnswer(
      call,
      response,
      installationAccessSchema,
      parseVendorJson(await readVendorBody(call, response)),
    ),
  };
}

/**
 * GitHub's failed answer as the error its status means. With `wait`, an
 * answer asking Agentrail to wait is a `GithubRateLimitedError` instead
 * (SDK setup's calls); with `refuse`, every answer stays as `vendorFailure`
 * reads it, as PR checks' and the Brand Vault's calls always have.
 */
export async function failureOf(
  call: VendorRequestContext,
  response: Response,
  rateLimits: 'refuse' | 'wait',
): Promise<Error> {
  const said = await saidIn(call, response);
  const failure = vendorFailure(call, response, said);
  if (rateLimits === 'refuse') return failure;
  const wait = rateLimitWait(response, said);
  return wait === null
    ? failure
    : new GithubRateLimitedError(failure.message, wait, {
        cause: failure,
        status: response.status,
      });
}

/** GitHub's advice when a limit names no time: wait at least a minute. */
const RATE_LIMIT_FALLBACK_MS = 60_000;
/**
 * How GitHub words a secondary limit's 403 that carries neither header
 * ("You have exceeded a secondary rate limit…"); a 403 without it is a
 * refusal.
 */
const SECONDARY_RATE_LIMIT = /secondary rate limit/iu;

/**
 * How long GitHub asked Agentrail to wait, or null when the answer is not a
 * rate limit (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit):
 * `retry-after` seconds; else, with none remaining, until
 * `x-ratelimit-reset` (a minute when that is missing or no date); else a
 * minute, for a 429 or a 403 saying it is a secondary limit.
 */
function rateLimitWait(
  response: Response,
  said: string | undefined,
): number | Date | null {
  if (response.status !== 403 && response.status !== 429) return null;
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter !== null && /^\d+$/u.test(retryAfter)) {
    return Number(retryAfter) * 1000;
  }
  if (response.headers.get('x-ratelimit-remaining') === '0') {
    // A primary limit spent: until its reset, or a minute when the reset is
    // missing or no real date (an out-of-range one would make an Invalid
    // Date, which `RetryAfterError` cannot print).
    const reset = response.headers.get('x-ratelimit-reset');
    const at =
      reset !== null && /^\d+$/u.test(reset)
        ? new Date(Number(reset) * 1000)
        : null;
    return at !== null && Number.isFinite(at.getTime())
      ? at
      : RATE_LIMIT_FALLBACK_MS;
  }
  return response.status === 429 || SECONDARY_RATE_LIMIT.test(said ?? '')
    ? RATE_LIMIT_FALLBACK_MS
    : null;
}

/** The calls made with one installation token. */
export function installationApi(
  config: InstallationApiConfig,
  token: string,
  rateLimits: 'refuse' | 'wait',
) {
  const url = (path: string, query: Record<string, string> = {}) =>
    apiUrl(config, path, query);
  const context = (doing: string) => installationContext(config, doing);
  const headers = githubHeaders;
  const authorization = `Bearer ${token}`;
  const fail = (call: VendorRequestContext, response: Response) =>
    failureOf(call, response, rateLimits);

  /** One GET with the token, its body in `schema`'s shape. */
  async function get<T>(
    call: VendorRequestContext,
    path: string,
    schema: z.ZodType<T>,
    query: Record<string, string> = {},
  ): Promise<T> {
    const response = await vendorFetch(call, url(path, query), {
      headers: headers(authorization),
    });
    if (!response.ok) throw await fail(call, response);
    return parseVendorAnswer(
      call,
      response,
      schema,
      parseVendorJson(await readVendorBody(call, response)),
    );
  }

  /** One raw JSON write with the token, for a caller that reads the answer itself. */
  function request(
    call: VendorRequestContext,
    method: 'POST' | 'PATCH',
    path: string,
    body: object,
  ): Promise<Response> {
    return vendorFetch(call, url(path), {
      method,
      headers: {
        ...headers(authorization),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  /** One JSON write with the token, its answer in `schema`'s shape. */
  async function write<T>(
    call: VendorRequestContext,
    method: 'POST' | 'PATCH',
    path: string,
    body: object,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const response = await request(call, method, path, body);
    if (!response.ok) throw await fail(call, response);
    return parseVendorAnswer(
      call,
      response,
      schema,
      parseVendorJson(await readVendorBody(call, response)),
    );
  }

  return {
    context,
    get,
    request,
    write,
    fail,

    /** One raw GET with the token, for a caller that reads the answer itself. */
    fetch(path: string, call: VendorRequestContext, accept?: string) {
      return vendorFetch(call, url(path), {
        headers: headers(authorization, accept),
      });
    },

    /** Every page of a list, each asked for once the previous one was full. */
    async allPages<Row>(
      call: VendorRequestContext,
      path: string,
      rowsOf: (response: Response, body: unknown) => Row[],
      query: Record<string, string> = {},
    ): Promise<Row[]> {
      const rows: Row[] = [];
      for (let page = 1; ; page += 1) {
        // eslint-disable-next-line no-await-in-loop -- the next page is asked for only once this one was full
        const response = await vendorFetch(
          call,
          url(path, {
            ...query,
            per_page: String(PAGE_SIZE),
            page: String(page),
          }),
          { headers: headers(authorization) },
        );
        if (!response.ok) {
          // eslint-disable-next-line no-await-in-loop -- reading the failed page's own answer
          throw await fail(call, response);
        }
        const pageRows = rowsOf(
          response,
          // eslint-disable-next-line no-await-in-loop -- this page's body, before the next page
          parseVendorJson(await readVendorBody(call, response)),
        );
        rows.push(...pageRows);
        if (pageRows.length < PAGE_SIZE) return rows;
      }
    },

    /** A JSON write with the token; GitHub answers the written object's id. */
    send(
      call: VendorRequestContext,
      method: 'POST' | 'PATCH',
      path: string,
      body: object,
    ): Promise<{ id: number }> {
      return write(call, method, path, body, idAnswerSchema);
    },
  };
}

export function repoPath(owner: string, repo: string): string {
  return `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/**
 * One file's bytes as text, from the default branch or at `ref`. The raw
 * media type answers with the file's own bytes.
 */
export async function readContents(
  api: InstallationApi,
  file: { owner: string; repo: string; path: string; ref?: string },
): Promise<GithubFileRead> {
  const { owner, repo, path, ref } = file;
  const call = api.context(
    `Reading ${owner}/${repo}/${path}${ref === undefined ? '' : `@${ref}`} from GitHub`,
  );
  const contents = `${repoPath(owner, repo)}/contents/${path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
  const response = await api.fetch(
    ref === undefined ? contents : `${contents}?ref=${encodeURIComponent(ref)}`,
    call,
    'application/vnd.github.raw+json',
  );
  if (response.status === 404) {
    await response.body?.cancel();
    return { kind: 'not_found' };
  }
  if (!response.ok) throw await api.fail(call, response);
  return { kind: 'read', text: await readVendorBody(call, response) };
}

/** A repository in the port's words. */
export function toRepository(
  repository: z.infer<typeof repositorySchema>,
): GithubRepository {
  return {
    id: repository.id,
    owner: repository.owner.login,
    name: repository.name,
    private: repository.private,
    defaultBranch: repository.default_branch,
    htmlUrl: repository.html_url,
    archived: repository.archived,
    fork: repository.fork,
    pushedAt: repository.pushed_at,
    ...(repository.language === undefined
      ? {}
      : { language: repository.language }),
  };
}

/**
 * PR checks' walk: every blob path at the commit that `wanted` keeps,
 * outside any folder `skipped` names. One recursive read; when GitHub's
 * answer is truncated, the tree one level at a time from the root, as its
 * documentation advises, so a tree too large for one answer loses no path.
 */
export async function treePathsAt(
  api: InstallationApi,
  { owner, repo, sha }: { owner: string; repo: string; sha: string },
  wanted: (path: string) => boolean,
  skipped: (folder: string) => boolean,
): Promise<string[]> {
  const call = api.context(`Listing the files of ${owner}/${repo}@${sha}`);
  const outsideSkipped = (path: string) =>
    !path.split('/').slice(0, -1).some(skipped);
  const tree = await api.get(
    call,
    `${repoPath(owner, repo)}/git/trees/${encodeURIComponent(sha)}`,
    treeSchema,
    { recursive: '1' },
  );
  if (!tree.truncated)
    return tree.tree
      .filter((entry) => entry.type === 'blob')
      .map((entry) => entry.path)
      .filter((path) => wanted(path) && outsideSkipped(path));
  // GitHub's answer left entries out: one level at a time.
  const paths: string[] = [];
  const pending: { prefix: string; tree: string }[] = [
    { prefix: '', tree: sha },
  ];
  for (let next = pending.shift(); next; next = pending.shift()) {
    const level = next;
    // eslint-disable-next-line no-await-in-loop -- each level names the trees under it
    const read = await api.get(
      call,
      `${repoPath(owner, repo)}/git/trees/${encodeURIComponent(level.tree)}`,
      treeSchema,
    );
    for (const entry of read.tree) {
      const path = `${level.prefix}${entry.path}`;
      if (entry.type === 'tree' && !skipped(entry.path))
        pending.push({ prefix: `${path}/`, tree: entry.sha });
      else if (entry.type === 'blob' && wanted(path)) paths.push(path);
    }
  }
  return paths;
}

/** The name of every deployment environment of the repository: Actions read. */
export async function environmentsOf(
  api: InstallationApi,
  { owner, repo }: { owner: string; repo: string },
): Promise<string[]> {
  const call = api.context(
    `Listing the deployment environments of ${owner}/${repo}`,
  );
  const environments = await api.allPages(
    call,
    `${repoPath(owner, repo)}/environments`,
    (response, body) =>
      parseVendorAnswer(call, response, environmentsSchema, body).environments,
  );
  return environments.map((environment) => environment.name);
}

/**
 * A deployment with its latest status: GitHub lists statuses newest first.
 * GitHub's `environment_url` defaults to `""`, which is no address, so an
 * empty one reads as none.
 */
export async function latestStatusOf(
  api: InstallationApi,
  { owner, repo }: { owner: string; repo: string },
  deployment: { id: number; sha: string; environment: string },
): Promise<GithubDeployment> {
  const call = api.context(
    `Reading the status of GitHub deployment ${String(deployment.id)} of ${owner}/${repo}`,
  );
  const [latest] = await api.get(
    call,
    `${repoPath(owner, repo)}/deployments/${String(deployment.id)}/statuses`,
    deploymentStatusesSchema,
    { per_page: '1' },
  );
  const environmentUrl = latest?.environment_url;
  return {
    id: deployment.id,
    sha: deployment.sha,
    environment: deployment.environment,
    state: latest?.state ?? null,
    environmentUrl:
      environmentUrl === undefined ||
      environmentUrl === null ||
      environmentUrl === ''
        ? null
        : environmentUrl,
  };
}

/**
 * The newest deployment of `environment` whose latest status is `success`
 * with an address: Deployments read.
 */
export async function newestLiveDeploymentOf(
  api: InstallationApi,
  { owner, repo }: { owner: string; repo: string },
  environment: string,
): Promise<GithubDeployment | null> {
  const call = api.context(
    `Listing the ${environment} deployments of ${owner}/${repo}`,
  );
  // Newest first, one page at a time: each deployment's status is
  // read in turn until the newest live one is found.
  for (let page = 1; ; page += 1) {
    // eslint-disable-next-line no-await-in-loop -- the next page is asked for only once this one held no live deployment
    const deployments = await api.get(
      call,
      `${repoPath(owner, repo)}/deployments`,
      deploymentsSchema,
      {
        environment,
        per_page: String(PAGE_SIZE),
        page: String(page),
      },
    );
    for (const deployment of deployments) {
      // eslint-disable-next-line no-await-in-loop -- an older deployment's status is read only when the newer one is not live
      const read = await latestStatusOf(api, { owner, repo }, deployment);
      if (read.state === 'success' && read.environmentUrl !== null) {
        return read;
      }
    }
    if (deployments.length < PAGE_SIZE) return null;
  }
}

/**
 * The app's own token: an RS256 JWT, valid for nine minutes and backdated one
 * against clock drift, as GitHub's guide does.
 */
export function appJwt(
  config: Pick<InstallationApiConfig, 'clientId' | 'privateKey'>,
  now: Date,
): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iat: seconds - 60,
    exp: seconds + 9 * 60,
    iss: config.clientId,
  })}`;
  const signature = createSign('RSA-SHA256')
    .update(unsigned)
    .sign(config.privateKey, 'base64url');
  return `${unsigned}.${signature}`;
}
