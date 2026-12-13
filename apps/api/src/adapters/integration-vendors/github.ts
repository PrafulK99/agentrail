import { z } from 'zod';

import { mapInBatches } from '../../domain/in-batches.js';
import { SDK_SETUP_BRANCH_PREFIX } from '../../domain/sdk-setup-branch.js';

import type {
  GithubFileRead,
  GithubInstallationReader,
  GithubPullRequestInstallation,
  GithubPullRequestState,
  GithubPullRequests,
  GithubRelease,
  GithubRepository,
  GithubSourceReader,
  GithubWebhookRepository,
  IntegrationVendor,
  RawWebhook,
  VerifiedWebhook,
} from '../../ports/integration-vendor.js';
import {
  GITHUB_PULL_REQUEST_ACTIONS,
  IntegrationReadUnavailableError,
} from '../../ports/integration-vendor.js';
import {
  API,
  API_VERSION,
  appJwt,
  deploymentsSchema,
  environmentsOf,
  errorAnswerSchema,
  latestStatusOf,
  newestLiveDeploymentOf,
  openInstallationApi,
  readContents,
  readInstallation,
  repoPath,
  repositorySchema,
  STATUS_READS_AT_ONCE,
  toRepository,
  treePathsAt,
  type InstallationApiConfig,
} from './github-installation.js';
import {
  headerValue,
  hmacHexMatches,
  parseVendorAnswer,
  parseVendorJson,
  readVendorBody,
  vendorFailure,
  vendorFetch,
  type VendorRequestContext,
} from './vendor-http.js';

/**
 * The Agentrail GitHub App, through GitHub's REST API with `fetch`. No GitHub
 * token is stored: the installation is the connection, and a feature mints a
 * one-hour installation token from the app's private key when it needs one.
 *
 * GitHub warns that the `installation_id` on its redirect can be forged, so
 * the app asks for user authorization during installation, and connecting
 * checks that the person's user token lists the installation.
 */
export interface GithubIntegrationConfig {
  readonly appId: string;
  readonly slug: string;
  readonly privateKey: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly webhookSecret: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to point at local servers in tests. */
  readonly apiBaseUrl?: string;
  readonly webBaseUrl?: string;
}

const WEB = 'https://github.com/';

const userTokenAnswerSchema = z.looseObject({
  access_token: z.string().min(1).optional(),
  error: z.string().optional(),
});
const userInstallationsSchema = z.looseObject({
  installations: z.array(z.looseObject({ id: z.number().int() })),
});
const installationSchema = z.looseObject({
  id: z.number().int(),
  account: z.looseObject({ login: z.string().min(1) }),
  suspended_at: z.string().nullable(),
});
const installationEventSchema = z.looseObject({
  action: z.string(),
  installation: z.looseObject({ id: z.number().int() }),
});
const webhookRepositorySchema = z.looseObject({
  id: z.number().int(),
  name: z.string().min(1),
  full_name: z.string().min(1),
  owner: z.looseObject({ login: z.string().min(1) }),
  default_branch: z.string().min(1),
});
const webhookBaseSchema = z.looseObject({ ref: z.string().min(1) });
const pullRequestEventSchema = z.looseObject({
  action: z.string(),
  installation: z.looseObject({ id: z.number().int() }),
  repository: webhookRepositorySchema,
  changes: z
    .looseObject({ base: z.record(z.string(), z.unknown()).optional() })
    .optional(),
  pull_request: z.looseObject({
    number: z.number().int(),
    title: z.string(),
    draft: z.boolean(),
    // Optional, so a delivery without them is read as before: they only
    // tell Agentrail's own setup pull requests apart.
    user: z.looseObject({ login: z.string() }).nullable().optional(),
    head: z.looseObject({
      sha: z.string().min(1),
      ref: z.string().optional(),
      // Null when the fork it came from was deleted.
      repo: z.looseObject({ id: z.number().int() }).nullish(),
    }),
    base: webhookBaseSchema,
  }),
});
/**
 * SDK setup's reading of the same delivery, apart from PR
 * checks' schema above, so neither drops a delivery the other can read.
 */
const pullRequestStateEventSchema = z.looseObject({
  action: z.string(),
  installation: z.looseObject({ id: z.number().int() }),
  repository: z.looseObject({
    id: z.number().int().positive(),
    full_name: z.string().min(1),
  }),
  pull_request: z.looseObject({
    number: z.number().int().positive(),
    html_url: z.string().min(1),
    state: z.enum(['open', 'closed']),
    merged: z.boolean().nullable(),
    updated_at: z.iso.datetime(),
  }),
});
/** The `pull_request` actions that change where a pull request stands. */
const STATE_ACTIONS = new Set(['closed', 'reopened']);
const checkRunEventSchema = z.looseObject({
  action: z.string(),
  installation: z.looseObject({ id: z.number().int() }),
  repository: webhookRepositorySchema,
  check_run: z.looseObject({
    id: z.number().int(),
    head_sha: z.string().min(1),
    app: z.looseObject({ id: z.number().int() }),
    external_id: z.string().nullish(),
    pull_requests: z.unknown().optional(),
  }),
});
const checkRunPullRequestsSchema = z.array(
  z.looseObject({ number: z.number().int(), base: webhookBaseSchema }),
);
const pushEventSchema = z.looseObject({
  installation: z.looseObject({ id: z.number().int() }),
  repository: z.looseObject({ id: z.number().int() }),
  ref: z.string().min(1),
  after: z.string().min(1),
  deleted: z.boolean(),
  forced: z.boolean(),
});
const repositoriesRemovedSchema = installationEventSchema.extend({
  repositories_removed: z.array(z.looseObject({ id: z.number().int() })),
});
const deploymentStatusEventSchema = z.looseObject({
  installation: z.looseObject({ id: z.number().int() }),
  repository: z.looseObject({ id: z.number().int() }),
  deployment: z.looseObject({ sha: z.string().min(1) }),
});
const workflowRunEventSchema = z.looseObject({
  action: z.string(),
  installation: z.looseObject({ id: z.number().int() }),
  repository: z.looseObject({ id: z.number().int() }),
  workflow_run: z.looseObject({ head_sha: z.string().min(1) }),
});
const installationRepositoriesSchema = z.looseObject({
  repositories: z.array(repositorySchema),
});
const releasesSchema = z.array(
  z.looseObject({
    tag_name: z.string().min(1),
    name: z.string().nullable(),
    body: z.string().nullable(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullable(),
    html_url: z.string().min(1),
  }),
);

export function createGithubIntegration(config: GithubIntegrationConfig): Omit<
  IntegrationVendor,
  'verifyWebhook'
> & {
  verifyWebhook(webhook: RawWebhook): VerifiedWebhook[];
} {
  const api = (path: string) => new URL(path, config.apiBaseUrl ?? API);
  const web = (path: string) => new URL(path, config.webBaseUrl ?? WEB);
  const context = (
    operation: VendorRequestContext['operation'],
    doing: string,
  ): VendorRequestContext => ({
    provider: 'github',
    operation,
    doing,
    timeoutMs: config.requestTimeoutMs,
  });
  const headers = (authorization: string) => ({
    accept: 'application/vnd.github+json',
    authorization,
    'x-github-api-version': API_VERSION,
  });
  const said = async (call: VendorRequestContext, response: Response) =>
    errorAnswerSchema.safeParse(
      parseVendorJson(await readVendorBody(call, response)),
    ).data?.message;

  return {
    provider: 'github',

    connectLink({ state }) {
      const url = web(`apps/${config.slug}/installations/new`);
      url.searchParams.set('state', state);
      return url.toString();
    },

    async completeConnect({ code, installationId, setupAction }) {
      if (setupAction === 'request') return { kind: 'awaiting_owner_approval' };
      if (code === undefined || installationId === undefined) {
        return { kind: 'code_refused' };
      }

      const exchange = context('connect', 'Exchanging the GitHub connect code');
      const tokenResponse = await vendorFetch(
        exchange,
        web('login/oauth/access_token'),
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
          }),
        },
      );
      const tokenBody = userTokenAnswerSchema.safeParse(
        parseVendorJson(await readVendorBody(exchange, tokenResponse)),
      );
      if (!tokenResponse.ok || !tokenBody.success) {
        throw vendorFailure(exchange, tokenResponse, undefined);
      }
      // GitHub answers 200 with `error` for a code it will not exchange.
      if (tokenBody.data.error === 'bad_verification_code') {
        return { kind: 'code_refused' };
      }
      const userToken = tokenBody.data.access_token;
      if (userToken === undefined) {
        throw vendorFailure(exchange, tokenResponse, tokenBody.data.error, 400);
      }

      try {
        const list = context(
          'connect',
          "Checking the person's GitHub installations",
        );
        if (!(await userCanAccess(list, userToken, installationId))) {
          return { kind: 'installation_not_accessible' };
        }

        const read = context('connect', 'Reading the GitHub installation');
        const installationResponse = await vendorFetch(
          read,
          api(`app/installations/${installationId}`),
          { headers: headers(`Bearer ${appJwt(config, new Date())}`) },
        );
        if (!installationResponse.ok) {
          throw vendorFailure(
            read,
            installationResponse,
            await said(read, installationResponse),
          );
        }
        const installation = parseVendorAnswer(
          read,
          installationResponse,
          installationSchema,
          parseVendorJson(await readVendorBody(read, installationResponse)),
        );
        return {
          kind: 'connected',
          externalId: String(installation.id),
          externalName: installation.account.login,
          paused: installation.suspended_at !== null,
          credentials: {},
        };
      } finally {
        // The user token only proved who the person is; nothing keeps it.
        await revokeUserToken(userToken);
      }
    },

    async remove({ externalId }) {
      const call = context('remove', 'Removing the Agentrail app from GitHub');
      const response = await vendorFetch(
        call,
        api(`app/installations/${externalId}`),
        {
          method: 'DELETE',
          headers: headers(`Bearer ${appJwt(config, new Date())}`),
        },
      );
      if (response.ok) {
        await response.body?.cancel();
        return 'removed';
      }
      if (response.status === 404) {
        await response.body?.cancel();
        return 'already_gone';
      }
      throw vendorFailure(call, response, await said(call, response));
    },

    async checkAccess({ externalId }) {
      const call = context('check', "Checking Agentrail's GitHub installation");
      const response = await vendorFetch(
        call,
        api(`app/installations/${externalId}`),
        { headers: headers(`Bearer ${appJwt(config, new Date())}`) },
      );
      if (response.status === 404) {
        await response.body?.cancel();
        return { state: 'gone' };
      }
      if (!response.ok) {
        throw vendorFailure(call, response, await said(call, response));
      }
      const installation = parseVendorAnswer(
        call,
        response,
        installationSchema,
        parseVendorJson(await readVendorBody(call, response)),
      );
      return installation.suspended_at === null
        ? { state: 'live' }
        : { state: 'paused' };
    },

    verifyWebhook(webhook: RawWebhook): VerifiedWebhook[] {
      const signature = headerValue(webhook.headers, 'x-hub-signature-256');
      if (
        signature === undefined ||
        !signature.startsWith('sha256=') ||
        !hmacHexMatches(config.webhookSecret, webhook.body, signature.slice(7))
      ) {
        return [{ kind: 'invalid' }];
      }
      const delivery = headerValue(webhook.headers, 'x-github-delivery');
      const eventName = headerValue(webhook.headers, 'x-github-event');
      if (delivery === undefined || eventName === undefined) {
        return [{ kind: 'ignored' }];
      }
      const body = parseVendorJson(webhook.body);
      switch (eventName) {
        case 'installation':
        case 'release':
          return [installationOrRelease(eventName, delivery, body)];
        case 'pull_request':
          return pullRequestDelivery(delivery, body);
        case 'push':
          return pushChange(delivery, body);
        case 'installation_repositories':
          return repositoriesRemoved(delivery, body);
        case 'check_run':
          return [checkRerun(delivery, body)];
        case 'deployment_status':
        case 'workflow_run':
          return [buildSignal(eventName, delivery, body)];
        default:
          return [{ kind: 'ignored' }];
      }
    },
  };

  function pushChange(delivery: string, body: unknown): VerifiedWebhook[] {
    const parsed = pushEventSchema.safeParse(body);
    if (!parsed.success) return [];
    const { installation, repository, ref, after, deleted, forced } =
      parsed.data;
    return [
      {
        kind: 'push',
        deliveryId: delivery,
        externalId: String(installation.id),
        repositoryId: repository.id,
        ref,
        after,
        deleted,
        forced,
      },
    ];
  }

  function repositoriesRemoved(
    delivery: string,
    body: unknown,
  ): VerifiedWebhook[] {
    const parsed = repositoriesRemovedSchema.safeParse(body);
    if (
      !parsed.success ||
      parsed.data.action !== 'removed' ||
      parsed.data.repositories_removed.length === 0
    )
      return [];
    return [
      {
        kind: 'repositories_removed',
        deliveryId: delivery,
        externalId: String(parsed.data.installation.id),
        repositoryIds: parsed.data.repositories_removed.map(({ id }) => id),
      },
    ];
  }

  function installationOrRelease(
    eventName: 'installation' | 'release',
    delivery: string,
    body: unknown,
  ): VerifiedWebhook {
    // Both events carry the installation they were delivered for.
    const parsed = installationEventSchema.safeParse(body);
    if (!parsed.success) return { kind: 'ignored' };
    if (eventName === 'release') {
      // `published` covers releases and pre-releases made public; a draft
      // created or edited is not yet a release anyone can read.
      return parsed.data.action === 'published'
        ? {
            kind: 'release',
            deliveryId: delivery,
            externalId: String(parsed.data.installation.id),
          }
        : { kind: 'ignored' };
    }
    // Removal, suspension and its lifting: each is a prompt to look.
    return ['deleted', 'suspend', 'unsuspend'].includes(parsed.data.action)
      ? {
          kind: 'notice',
          deliveryId: delivery,
          externalId: String(parsed.data.installation.id),
        }
      : { kind: 'ignored' };
  }

  /**
   * One `pull_request` delivery, read twice: by PR checks' rules below, and
   * for SDK setup's tracking, which keeps a `closed` or `reopened` state
   * whatever PR checks made of it.
   */
  function pullRequestDelivery(
    delivery: string,
    body: unknown,
  ): VerifiedWebhook[] {
    const events = pullRequestChange(delivery, body);
    const tracked = pullRequestState(body);
    if (tracked === null) return events;
    let attached = false;
    const merged: VerifiedWebhook[] = [];
    for (const event of events) {
      if (
        event.kind === 'pull_request' ||
        event.kind === 'pull_request_closed'
      ) {
        attached = true;
        merged.push({ ...event, prState: tracked.prState });
      } else {
        merged.push(event);
      }
    }
    if (!attached) {
      merged.push({
        kind: 'pull_request_state',
        deliveryId: delivery,
        externalId: tracked.externalId,
        prState: tracked.prState,
      });
    }
    return merged;
  }

  /**
   * A push to a PR, as a check starts on it: opened,
   * reopened, new commits or marked ready, into the repository's default
   * branch, and not a draft; or the PR closed or merged, which ends its
   * check. A PR from a fork is ignored whatever it did: its preview runs code nobody at the company reviewed, and a B
   * run would hand that code the workspace's test key. Every other action, a
   * draft, and a PR onto another branch are ignored, and so is every
   * opening or push of a pull request SDK setup opened: authored by this
   * app and from a setup branch.
   * Its close still ends any check it has, and its state still reaches SDK
   * setup through `pullRequestDelivery`.
   */
  function pullRequestChange(
    delivery: string,
    body: unknown,
  ): VerifiedWebhook[] {
    const parsed = pullRequestEventSchema.safeParse(body);
    if (!parsed.success) return [];
    const {
      action,
      changes,
      installation,
      pull_request: pr,
      repository,
    } = parsed.data;
    if (pr.head.repo == null || pr.head.repo.id !== repository.id) return [];

    const scope = { deliveryId: delivery, externalId: String(installation.id) };
    const pullRequest = {
      number: pr.number,
      headSha: pr.head.sha,
      baseRef: pr.base.ref,
    };
    const opening = GITHUB_PULL_REQUEST_ACTIONS.find((one) => one === action);
    const fromSdkSetup =
      pr.user?.login === `${config.slug}[bot]` &&
      pr.head.ref?.startsWith(SDK_SETUP_BRANCH_PREFIX) === true;
    const events: VerifiedWebhook[] = [];
    if (pr.base.ref === repository.default_branch) {
      const context = { ...scope, repository: webhookRepository(repository) };
      if (action === 'closed') {
        events.push({ kind: 'pull_request_closed', ...context, pullRequest });
      } else if (opening !== undefined && !pr.draft && !fromSdkSetup) {
        events.push({
          kind: 'pull_request',
          ...context,
          action: opening,
          pullRequest: { ...pullRequest, title: pr.title },
        });
      }
    }
    if (
      pr.head.ref &&
      (opening !== undefined ||
        action === 'closed' ||
        action === 'converted_to_draft' ||
        (action === 'edited' && changes?.base !== undefined))
    ) {
      events.push({
        kind: 'branch_changed',
        ...scope,
        repositoryId: repository.id,
        pullRequestNumber: pr.number,
        headRef: pr.head.ref,
      });
    }
    return events;
  }

  /**
   * Where a pull request stands after a `closed` or `reopened` delivery, or
   * null for any other action, or a body this schema cannot read: other
   * actions change no state, so they cost no connection lookup.
   */
  function pullRequestState(
    body: unknown,
  ): { externalId: string; prState: GithubPullRequestState } | null {
    const parsed = pullRequestStateEventSchema.safeParse(body);
    if (!parsed.success || !STATE_ACTIONS.has(parsed.data.action)) {
      return null;
    }
    const { installation, pull_request: pr, repository } = parsed.data;
    let state: GithubPullRequestState['state'] = 'closed';
    if (pr.state === 'open') state = 'open';
    else if (pr.merged === true) state = 'merged';
    return {
      externalId: String(installation.id),
      prState: {
        repository: { id: repository.id, fullName: repository.full_name },
        number: pr.number,
        url: pr.html_url,
        state,
        updatedAt: pr.updated_at,
      },
    };
  }

  /**
   * Re-run pressed on a check run this app created. Another app's
   * check run is not ours to answer. GitHub lists the check run's PRs only
   * when the PR's head is in the same repository; with none listed there is
   * no PR to check again.
   */
  function checkRerun(delivery: string, body: unknown): VerifiedWebhook {
    const parsed = checkRunEventSchema.safeParse(body);
    if (!parsed.success) return { kind: 'ignored' };
    const { action, installation, check_run: run, repository } = parsed.data;
    if (String(run.app.id) !== config.appId || action !== 'rerequested')
      return { kind: 'ignored' };
    if (run.external_id?.startsWith('hosting:')) {
      const deploymentId = run.external_id.slice('hosting:'.length);
      if (!deploymentId) return { kind: 'ignored' };
      return {
        kind: 'hosting_rerun',
        deliveryId: delivery,
        externalId: String(installation.id),
        deploymentId,
        checkRunId: run.id,
        headSha: run.head_sha,
        repositoryId: repository.id,
      };
    }
    // A commit can head several PRs. The check is of the default-branch PR.
    const listed = checkRunPullRequestsSchema.safeParse(run.pull_requests);
    const pr = listed.data?.find(
      ({ base }) => base.ref === repository.default_branch,
    );
    if (pr === undefined) return { kind: 'ignored' };
    return {
      kind: 'check_rerun',
      deliveryId: delivery,
      externalId: String(installation.id),
      checkRunId: run.id,
      repository: webhookRepository(repository),
      pullRequest: {
        number: pr.number,
        headSha: run.head_sha,
        baseRef: pr.base.ref,
      },
    };
  }

  /**
   * A deployment status (any state) or a completed workflow run: either can
   * make a build of the commit appear.
   */
  function buildSignal(
    eventName: 'deployment_status' | 'workflow_run',
    delivery: string,
    body: unknown,
  ): VerifiedWebhook {
    if (eventName === 'deployment_status') {
      const parsed = deploymentStatusEventSchema.safeParse(body);
      if (!parsed.success) return { kind: 'ignored' };
      return {
        kind: 'build_signal',
        deliveryId: delivery,
        externalId: String(parsed.data.installation.id),
        repositoryId: parsed.data.repository.id,
        headSha: parsed.data.deployment.sha,
      };
    }
    const parsed = workflowRunEventSchema.safeParse(body);
    if (!parsed.success || parsed.data.action !== 'completed') {
      return { kind: 'ignored' };
    }
    return {
      kind: 'build_signal',
      deliveryId: delivery,
      externalId: String(parsed.data.installation.id),
      repositoryId: parsed.data.repository.id,
      headSha: parsed.data.workflow_run.head_sha,
    };
  }

  /**
   * Whether the person's user token lists the installation. GitHub pages the
   * list, so every page is read before deciding it is absent; each page's
   * request needs the previous page's answer.
   */
  async function userCanAccess(
    call: VendorRequestContext,
    userToken: string,
    installationId: string,
  ): Promise<boolean> {
    for (let page = 1; ; page += 1) {
      // eslint-disable-next-line no-await-in-loop -- the next page is asked for only once this one did not list it
      const response = await vendorFetch(
        call,
        api(`user/installations?per_page=100&page=${String(page)}`),
        { headers: headers(`Bearer ${userToken}`) },
      );
      if (!response.ok) {
        // eslint-disable-next-line no-await-in-loop -- reading the failed page's own answer
        throw vendorFailure(call, response, await said(call, response));
      }
      const { installations } = parseVendorAnswer(
        call,
        response,
        userInstallationsSchema,
        // eslint-disable-next-line no-await-in-loop -- this page's body, before the next page
        parseVendorJson(await readVendorBody(call, response)),
      );
      if (installations.some(({ id }) => String(id) === installationId)) {
        return true;
      }
      if (installations.length < 100) return false;
    }
  }

  /**
   * The user token proved who the person is and is never stored: it lives in
   * this request's memory and expires on its own after 8 hours. Revoking it
   * is tidiness, so its failure cannot change the connect's outcome.
   */
  async function revokeUserToken(userToken: string): Promise<void> {
    const call = context('connect', 'Revoking the GitHub user token');
    const revoke = vendorFetch(
      call,
      api(`applications/${config.clientId}/token`),
      {
        method: 'DELETE',
        headers: {
          ...headers(
            `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
          ),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ access_token: userToken }),
      },
    ).then(async (response) => {
      await response.body?.cancel();
    });
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: the user token is held only in this request's memory and expires within 8 hours, and the connect is already decided
    await revoke.catch(() => undefined);
  }
}

/**
 * A workspace's private GitHub documents, read with the installation's own
 * token. The app holds Contents read
 * and Metadata read, which cover each call here. Each call has the same
 * timeout as the connect's calls; a failure carries GitHub's request id.
 */
export function createGithubSourceReader(
  config: InstallationApiConfig,
): GithubSourceReader {
  return {
    async openInstallation(installationId) {
      const { api } = await openInstallationApi(config, installationId);
      const reader: GithubInstallationReader = {
        listRepositories(): Promise<GithubRepository[]> {
          const call = api.context(
            "Listing the GitHub installation's repositories",
          );
          return api.allPages(
            call,
            'installation/repositories',
            (response, body) =>
              parseVendorAnswer(
                call,
                response,
                installationRepositoriesSchema,
                body,
              ).repositories.map(toRepository),
          );
        },

        readFile({ owner, repo, path }): Promise<GithubFileRead> {
          return readContents(api, { owner, repo, path });
        },

        listReleases({ owner, repo }): Promise<GithubRelease[]> {
          const call = api.context(
            `Listing the GitHub releases of ${owner}/${repo}`,
          );
          return api.allPages(
            call,
            `${repoPath(owner, repo)}/releases`,
            (response, body) =>
              parseVendorAnswer(call, response, releasesSchema, body).map(
                (release) => ({
                  tagName: release.tag_name,
                  name: release.name,
                  body: release.body,
                  draft: release.draft,
                  prerelease: release.prerelease,
                  publishedAt: release.published_at,
                  htmlUrl: release.html_url,
                }),
              ),
          );
        },
      };
      return reader;
    },
  };
}

/** The check run's name on the PR. */
const CHECK_RUN_NAME = 'Agentrail';

const repositoryDefaultBranchSchema = z.looseObject({
  default_branch: z.string().min(1),
});
const pullRequestSchema = z.looseObject({
  state: z.string().min(1),
  head: z.looseObject({ sha: z.string().min(1) }),
});
const issueCommentsSchema = z.array(
  z.looseObject({
    id: z.number().int(),
    body: z.string(),
    user: z.looseObject({ login: z.string(), type: z.string() }).nullable(),
    performed_via_github_app: z
      .looseObject({ id: z.number().int() })
      .nullable()
      .optional(),
  }),
);
const checkSuitesSchema = z.looseObject({
  check_suites: z.array(
    z.looseObject({
      status: z.string().nullable(),
      latest_check_runs_count: z.number().int(),
      app: z.looseObject({ id: z.number().int() }).nullable(),
    }),
  ),
});
const workflowRunsSchema = z.looseObject({
  workflow_runs: z.array(z.looseObject({ status: z.string().nullable() })),
});
const checkRunsSchema = z.looseObject({
  check_runs: z.array(
    z.looseObject({
      id: z.number().int(),
      details_url: z.string().nullable(),
      external_id: z.string().nullable().optional(),
    }),
  ),
});
const treeSchema = z.looseObject({
  tree: z.array(
    z.looseObject({ path: z.string(), type: z.string(), sha: z.string() }),
  ),
  truncated: z.boolean(),
});
const hostedRepositoriesSchema = z.looseObject({
  repositories: z.array(
    z.looseObject({
      id: z.number().int(),
      full_name: z.string().min(1),
      default_branch: z.string().min(1),
    }),
  ),
});
const hostedRepositorySchema = z.looseObject({
  id: z.number().int(),
  full_name: z.string().min(1),
});
const commitSchema = z.looseObject({
  sha: z.string().min(1),
  commit: z.looseObject({ message: z.string() }),
});
const openPullRequestsSchema = z.array(
  z.looseObject({
    head: z.looseObject({
      ref: z.string().min(1),
      repo: z.looseObject({ id: z.number().int() }).nullable(),
    }),
  }),
);
const compareSchema = z.looseObject({
  merge_base_commit: z.looseObject({ sha: z.string().min(1) }),
  behind_by: z.number().int(),
});
const reviewsSchema = z.array(
  z.looseObject({
    commit_id: z.string().nullable(),
    body: z.string().nullable(),
    performed_via_github_app: z
      .looseObject({ id: z.number().int() })
      .nullable()
      .optional(),
    user: z.looseObject({ login: z.string(), type: z.string() }).nullable(),
  }),
);
const pullRequestFilesSchema = z.array(
  z.looseObject({
    filename: z.string().min(1),
    patch: z.string().optional(),
  }),
);

/**
 * What a PR check reads and writes on a pull request, with the installation's
 * own token. The permissions each
 * call needs, all asked of the app in design:
 *
 * - `readFileAt`, `packageJsonPathsAt`: Contents read.
 * - `listEnvironments`: Actions read (GitHub lists the environments
 *   endpoint under it).
 * - `createCheckRun`, `findCheckRun`, `updateCheckRun`: Checks write.
 * - `ciRunning`: Checks write covers the suites read; Actions read the
 *   workflow runs read.
 * - `pullRequestHead`, `listIssueComments`: Pull requests read; `createIssueComment`,
 *   `updateIssueComment`: Pull requests write.
 * - `latestDeployments`, `newestLiveDeployment`: Deployments read.
 *
 * A write's failure is the same read error the documents reader raises (the
 * adapter has one operation for an installation's calls), named by what it
 * was doing and carrying GitHub's request id.
 */
const HOSTING_MANIFESTS = new Set([
  'Dockerfile',
  'package.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
  '.nvmrc',
  'pyproject.toml',
  'uv.lock',
  'poetry.lock',
  'requirements.txt',
  '.python-version',
  'fastmcp.json',
  'xmcp.config.ts',
]);

const HOSTING_IGNORED_DIRECTORIES = new Set([
  'node_modules',
  '.venv',
  'dist',
  '__pycache__',
]);
const SOURCE_ARCHIVE_TIMEOUT_MS = 5 * 60_000;

function splitFullName(fullName: string): [string, string] {
  const slash = fullName.indexOf('/');
  return slash === -1
    ? [fullName, '']
    : [fullName.slice(0, slash), fullName.slice(slash + 1)];
}

interface GithubHostingSource {
  downloadTarball(
    installationId: string,
    owner: string,
    repo: string,
    ref: string,
  ): Promise<ReadableStream<Uint8Array>>;
  openInstallation(installationId: string): Promise<
    GithubPullRequestInstallation & {
      manifestPathsAt(input: {
        owner: string;
        repo: string;
        sha: string;
        rootDir?: string;
        /** Relative to rootDir, like the planner's build override. */
        dockerfilePath?: string;
      }): Promise<string[]>;
      /** Every repository the installation reaches, with GitHub's stable id. */
      hostedRepositories(): Promise<
        { id: number; fullName: string; defaultBranch: string }[]
      >;
      /** A repository by GitHub id or `owner/name`; undefined when it is gone or out of reach. */
      repository(
        repository: number | string,
      ): Promise<{ id: number; fullName: string } | undefined>;
      /** The commit a branch, tag or sha names now; undefined when there is none. */
      commitAt(input: {
        owner: string;
        repo: string;
        ref: string;
      }): Promise<{ sha: string; message: string } | undefined>;
      /**
       * The head branches of the open pull requests opened from the
       * repository itself, drafts included; a fork's are left out.
       */
      sameRepositoryPullRequestBranches(input: {
        owner: string;
        repo: string;
        repositoryId: number;
      }): Promise<string[]>;
      /**
       * This app's check run of `name` on the commit carrying `externalId`,
       * or null when there is none.
       */
      findNamedCheckRun(input: {
        owner: string;
        repo: string;
        name: string;
        headSha: string;
        externalId: string;
      }): Promise<{ id: number } | null>;
      /** Creates a named check run, in progress, carrying `externalId`. */
      createNamedCheckRun(input: {
        owner: string;
        repo: string;
        name: string;
        headSha: string;
        externalId: string;
        title: string;
        summary: string;
      }): Promise<{ id: number }>;
    }
  >;
}

export function createGithubPullRequests(
  config: InstallationApiConfig &
    Pick<GithubIntegrationConfig, 'appId' | 'slug'>,
): GithubHostingSource & GithubPullRequests {
  return {
    async downloadTarball(installationId, owner, repo, ref) {
      const { api } = await openInstallationApi(config, installationId);
      const call = {
        ...api.context('Downloading a GitHub source archive'),
        timeoutMs: SOURCE_ARCHIVE_TIMEOUT_MS,
      };
      const response = await api.fetch(
        `${repoPath(owner, repo)}/tarball/${encodeURIComponent(ref)}`,
        call,
      );
      if (!response.ok || response.body === null) {
        await response.body?.cancel();
        throw vendorFailure(call, response, undefined);
      }
      // Streaming keeps compressed source out of the API heap. Fetch strips
      // Authorization when GitHub redirects to its separate archive origin.
      // Fetch produces bytes; Undici's declaration leaves the chunk type open.
      const body = response.body as ReadableStream<Uint8Array>;
      const reader = body.getReader();
      let canceled = false;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = await reader.read().catch((error: unknown) => {
            reader.releaseLock();
            throw new IntegrationReadUnavailableError(
              'github',
              'The GitHub source archive did not arrive whole.',
              { status: response.status, cause: error },
            );
          });
          if (canceled) return;
          if (chunk.done) {
            reader.releaseLock();
            controller.close();
          } else {
            controller.enqueue(chunk.value);
          }
        },
        async cancel(reason: unknown) {
          canceled = true;
          try {
            await reader.cancel(reason);
          } finally {
            reader.releaseLock();
          }
        },
      });
    },

    async openInstallation(installationId) {
      const { api, permissions } = await openInstallationApi(
        config,
        installationId,
      );

      async function pathsAt(
        { owner, repo, sha }: { owner: string; repo: string; sha: string },
        includes: (path: string) => boolean,
        visitDirectory: (path: string) => boolean = () => true,
      ): Promise<string[]> {
        const call = api.context(
          `Listing the files of ${owner}/${repo}@${sha}`,
        );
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
            .filter(
              (path) =>
                !path.split('/').includes('node_modules') && includes(path),
            );
        // GitHub's answer left entries out: one level at a time, as its
        // documentation advises, skipping node_modules.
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
            if (
              entry.type === 'tree' &&
              entry.path !== 'node_modules' &&
              visitDirectory(path)
            )
              pending.push({ prefix: `${path}/`, tree: entry.sha });
            else if (entry.type === 'blob' && includes(path)) paths.push(path);
          }
        }
        return paths;
      }

      const installation: Awaited<
        ReturnType<GithubHostingSource['openInstallation']>
      > &
        GithubPullRequestInstallation = {
        async grantsChecksWrite() {
          if (permissions !== undefined) return permissions.checks === 'write';
          // GitHub's mint schema does not require `permissions`; the
          // installation read does.
          const read = await readInstallation(config, installationId, 'refuse');
          // Removed since the mint: there is nothing to write a check on.
          if (read.kind === 'gone') return false;
          return read.installation.permissions.checks === 'write';
        },
        readFileAt({ owner, repo, path, ref }) {
          return readContents(api, { owner, repo, path, ref });
        },

        async createCheckRun({
          owner,
          repo,
          headSha,
          detailsUrl,
          title,
          summary,
        }) {
          const call = api.context(
            `Creating the ${CHECK_RUN_NAME} check run on ${owner}/${repo}`,
          );
          const { id } = await api.send(
            call,
            'POST',
            `${repoPath(owner, repo)}/check-runs`,
            {
              name: CHECK_RUN_NAME,
              head_sha: headSha,
              status: 'in_progress',
              details_url: detailsUrl,
              output: { title, summary },
            },
          );
          return { id };
        },

        async findCheckRun({ owner, repo, headSha, detailsUrl }) {
          const call = api.context(
            `Listing the ${CHECK_RUN_NAME} check runs of ${owner}/${repo}@${headSha}`,
          );
          // GitHub's filters narrow the list to this app's runs of this
          // name, every one of them rather than only the latest
          // (https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference).
          const runs = await api.allPages(
            call,
            `${repoPath(owner, repo)}/commits/${encodeURIComponent(headSha)}/check-runs`,
            (response, body) =>
              parseVendorAnswer(call, response, checkRunsSchema, body)
                .check_runs,
            { check_name: CHECK_RUN_NAME, app_id: config.appId, filter: 'all' },
          );
          const ours = runs.find((run) => run.details_url === detailsUrl);
          return ours === undefined ? null : { id: ours.id };
        },

        async updateCheckRun({
          owner,
          repo,
          checkRunId,
          conclusion,
          title,
          summary,
        }) {
          const call = api.context(
            `Updating the ${CHECK_RUN_NAME} check run on ${owner}/${repo}`,
          );
          await api.send(
            call,
            'PATCH',
            `${repoPath(owner, repo)}/check-runs/${String(checkRunId)}`,
            {
              ...(conclusion === undefined
                ? {}
                : { status: 'completed', conclusion }),
              output: { title, summary },
            },
          );
        },

        async readPullRequest({ owner, repo, number }) {
          const call = api.context(
            `Reading ${owner}/${repo}#${String(number)}`,
          );
          const pull = await api.get(
            call,
            `${repoPath(owner, repo)}/pulls/${String(number)}`,
            pullRequestSchema,
          );
          return { headSha: pull.head.sha, open: pull.state === 'open' };
        },

        async defaultBranch({ owner, repo }) {
          const call = api.context(`Reading ${owner}/${repo}`);
          const read = await api.get(
            call,
            repoPath(owner, repo),
            repositoryDefaultBranchSchema,
          );
          return read.default_branch;
        },

        async mergeBase({ owner, repo, baseRef, headSha }) {
          const call = api.context(
            `Reading the merge base of ${owner}/${repo} ${baseRef}...${headSha}`,
          );
          const compared = await api.get(
            call,
            `${repoPath(owner, repo)}/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(headSha)}`,
            compareSchema,
          );
          return {
            sha: compared.merge_base_commit.sha,
            behindBy: compared.behind_by,
          };
        },

        async pullRequestFiles({ owner, repo, number }) {
          const call = api.context(
            `Listing the files of ${owner}/${repo}#${String(number)}`,
          );
          const files = await api.allPages(
            call,
            `${repoPath(owner, repo)}/pulls/${String(number)}/files`,
            (response, body) =>
              parseVendorAnswer(call, response, pullRequestFilesSchema, body),
          );
          return files.map((file) => ({
            filename: file.filename,
            patch: file.patch ?? null,
          }));
        },

        async appReviewedWith({ owner, repo, number, marker }) {
          const call = api.context(
            `Listing the reviews of ${owner}/${repo}#${String(number)}`,
          );
          const botLogin = `${config.slug}[bot]`;
          const reviews = await api.allPages(
            call,
            `${repoPath(owner, repo)}/pulls/${String(number)}/reviews`,
            (response, body) =>
              parseVendorAnswer(call, response, reviewsSchema, body),
          );
          return reviews.some(
            (review) =>
              review.body?.includes(marker) === true &&
              (review.performed_via_github_app?.id === Number(config.appId) ||
                (review.user?.type === 'Bot' &&
                  review.user.login === botLogin)),
          );
        },

        async createReview({ owner, repo, number, commitId, body, comments }) {
          const call = api.context(
            `Writing the diff comments on ${owner}/${repo}#${String(number)}`,
          );
          await api.send(
            call,
            'POST',
            `${repoPath(owner, repo)}/pulls/${String(number)}/reviews`,
            {
              commit_id: commitId,
              event: 'COMMENT',
              body,
              comments: comments.map((comment) => ({
                path: comment.path,
                line: comment.line,
                side: 'RIGHT',
                body: comment.body,
              })),
            },
          );
        },

        listIssueComments({ owner, repo, number }) {
          const call = api.context(
            `Listing the comments of ${owner}/${repo}#${String(number)}`,
          );
          const botLogin = `${config.slug}[bot]`;
          return api.allPages(
            call,
            `${repoPath(owner, repo)}/issues/${String(number)}/comments`,
            (response, body) =>
              parseVendorAnswer(call, response, issueCommentsSchema, body).map(
                (comment) => ({
                  id: comment.id,
                  body: comment.body,
                  byApp:
                    comment.performed_via_github_app?.id ===
                      Number(config.appId) ||
                    (comment.user?.type === 'Bot' &&
                      comment.user.login === botLogin),
                }),
              ),
          );
        },

        async createIssueComment({ owner, repo, number, body }) {
          const call = api.context(
            `Writing the summary comment on ${owner}/${repo}#${String(number)}`,
          );
          const { id } = await api.send(
            call,
            'POST',
            `${repoPath(owner, repo)}/issues/${String(number)}/comments`,
            { body },
          );
          return { id };
        },

        async updateIssueComment({ owner, repo, commentId, body }) {
          const call = api.context(
            `Editing the summary comment on ${owner}/${repo}`,
          );
          await api.send(
            call,
            'PATCH',
            `${repoPath(owner, repo)}/issues/comments/${String(commentId)}`,
            { body },
          );
        },

        async ciRunning({ owner, repo, sha }) {
          const call = api.context(
            `Listing the check suites of ${owner}/${repo}@${sha}`,
          );
          const suites = await api.allPages(
            call,
            `${repoPath(owner, repo)}/commits/${encodeURIComponent(sha)}/check-suites`,
            (response, body) =>
              parseVendorAnswer(call, response, checkSuitesSchema, body)
                .check_suites,
          );
          // The app's own suite runs while the check waits, so it never
          // counts. GitHub also opens a suite for every app with Checks
          // access on each push, and one whose app never adds a run stays
          // queued forever, so a suite counts only once it has a run.
          const suiteRunning = suites.some(
            (suite) =>
              suite.app?.id !== Number(config.appId) &&
              suite.latest_check_runs_count > 0 &&
              suite.status !== 'completed',
          );
          if (suiteRunning) return true;
          // A workflow queued before GitHub creates its first job has a suite
          // with no runs yet, so the suites alone miss it; its workflow run
          // exists from the moment it is queued.
          const runsCall = api.context(
            `Listing the workflow runs of ${owner}/${repo}@${sha}`,
          );
          const runs = await api.allPages(
            runsCall,
            `${repoPath(owner, repo)}/actions/runs`,
            (response, body) =>
              parseVendorAnswer(runsCall, response, workflowRunsSchema, body)
                .workflow_runs,
            { head_sha: sha },
          );
          return runs.some((run) => run.status !== 'completed');
        },

        packageJsonPathsAt({ owner, repo, sha }) {
          // Skipping node_modules.
          return treePathsAt(
            api,
            { owner, repo, sha },
            (path) => path === 'package.json' || path.endsWith('/package.json'),
            (folder) => folder === 'node_modules',
          );
        },

        manifestPathsAt(input) {
          const prefix = input.rootDir ? `${input.rootDir}/` : '';
          const dockerfile =
            input.dockerfilePath === undefined
              ? undefined
              : `${prefix}${input.dockerfilePath}`;
          const ignoredDirectory = (name: string) =>
            HOSTING_IGNORED_DIRECTORIES.has(name);
          return pathsAt(
            input,
            (path) => {
              if (path === dockerfile) return true;
              if (!path.startsWith(prefix)) return false;
              const segments = path.slice(prefix.length).split('/');
              const name = segments.pop();
              return (
                name !== undefined &&
                !segments.some(ignoredDirectory) &&
                (HOSTING_MANIFESTS.has(name) ||
                  /^requirements[^/]*\.txt$/u.test(name) ||
                  /\.(?:py|js|ts|mjs|cjs)$/u.test(name))
              );
            },
            (path) =>
              (dockerfile?.startsWith(`${path}/`) ?? false) ||
              prefix.startsWith(`${path}/`) ||
              (path.startsWith(prefix) &&
                !path.slice(prefix.length).split('/').some(ignoredDirectory)),
          );
        },

        hostedRepositories() {
          const call = api.context(
            "Listing the GitHub installation's repositories",
          );
          return api.allPages(
            call,
            'installation/repositories',
            (response, body) =>
              parseVendorAnswer(
                call,
                response,
                hostedRepositoriesSchema,
                body,
              ).repositories.map((repository) => ({
                id: repository.id,
                fullName: repository.full_name,
                defaultBranch: repository.default_branch,
              })),
          );
        },

        async repository(repository) {
          const path =
            typeof repository === 'number'
              ? `repositories/${String(repository)}`
              : repoPath(...splitFullName(repository));
          const call = api.context(
            `Reading the GitHub repository ${String(repository)}`,
          );
          const response = await api.fetch(path, call);
          // Gone, renamed away, or no longer granted to the installation.
          if (response.status === 404) {
            await response.body?.cancel();
            return undefined;
          }
          if (!response.ok) throw await api.fail(call, response);
          const read = parseVendorAnswer(
            call,
            response,
            hostedRepositorySchema,
            parseVendorJson(await readVendorBody(call, response)),
          );
          return { id: read.id, fullName: read.full_name };
        },

        async commitAt({ owner, repo, ref }) {
          const call = api.context(`Reading ${owner}/${repo}@${ref}`);
          const response = await api.fetch(
            `${repoPath(owner, repo)}/commits/${encodeURIComponent(ref)}`,
            call,
          );
          // 404: no such branch or tag; 422: no commit by that name.
          if (response.status === 404 || response.status === 422) {
            await response.body?.cancel();
            return undefined;
          }
          if (!response.ok) throw await api.fail(call, response);
          const read = parseVendorAnswer(
            call,
            response,
            commitSchema,
            parseVendorJson(await readVendorBody(call, response)),
          );
          return { sha: read.sha, message: read.commit.message };
        },

        async sameRepositoryPullRequestBranches({ owner, repo, repositoryId }) {
          const call = api.context(
            `Listing the open pull requests of ${owner}/${repo}`,
          );
          const pulls = await api.allPages(
            call,
            `${repoPath(owner, repo)}/pulls`,
            (response, body) =>
              parseVendorAnswer(call, response, openPullRequestsSchema, body),
            { state: 'open' },
          );
          // A fork's head repository is another one, or null once deleted.
          return [
            ...new Set(
              pulls
                .filter((pull) => pull.head.repo?.id === repositoryId)
                .map((pull) => pull.head.ref),
            ),
          ];
        },

        async findNamedCheckRun({ owner, repo, name, headSha, externalId }) {
          const call = api.context(
            `Listing the ${name} check runs of ${owner}/${repo}@${headSha}`,
          );
          // Narrowed to this app's runs of this name, every one of them
          // (https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference).
          const runs = await api.allPages(
            call,
            `${repoPath(owner, repo)}/commits/${encodeURIComponent(headSha)}/check-runs`,
            (response, body) =>
              parseVendorAnswer(call, response, checkRunsSchema, body)
                .check_runs,
            { check_name: name, app_id: config.appId, filter: 'all' },
          );
          const ours = runs.find((run) => run.external_id === externalId);
          return ours === undefined ? null : { id: ours.id };
        },

        async createNamedCheckRun({
          owner,
          repo,
          name,
          headSha,
          externalId,
          title,
          summary,
        }) {
          const call = api.context(
            `Creating the ${name} check run on ${owner}/${repo}`,
          );
          return api.send(call, 'POST', `${repoPath(owner, repo)}/check-runs`, {
            name,
            head_sha: headSha,
            external_id: externalId,
            status: 'in_progress',
            output: { title, summary },
          });
        },

        listEnvironments({ owner, repo }) {
          return environmentsOf(api, { owner, repo });
        },

        async latestDeployments({ owner, repo, sha, environment }) {
          const call = api.context(
            `Listing the GitHub deployments of ${owner}/${repo}@${sha} to ${environment}`,
          );
          const deployments = await api.allPages(
            call,
            `${repoPath(owner, repo)}/deployments`,
            (response, body) =>
              parseVendorAnswer(call, response, deploymentsSchema, body),
            { sha, environment },
          );
          return mapInBatches(deployments, STATUS_READS_AT_ONCE, (deployment) =>
            latestStatusOf(api, { owner, repo }, deployment),
          );
        },

        newestLiveDeployment({ owner, repo, environment }) {
          return newestLiveDeploymentOf(api, { owner, repo }, environment);
        },
      };
      return installation;
    },
  };
}

/** The repository a pull request or check run event names, in the port's words. */
function webhookRepository(
  repository: z.infer<typeof webhookRepositorySchema>,
): GithubWebhookRepository {
  return {
    id: repository.id,
    owner: repository.owner.login,
    name: repository.name,
    fullName: repository.full_name,
    defaultBranch: repository.default_branch,
  };
}
