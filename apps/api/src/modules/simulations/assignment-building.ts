import {
  howSuppliedSchema,
  simulationMcpServerSchema,
  simulationTestRulesSchema,
  readWorkflowContent,
  type HowSupplied,
  type BrandVaultSnapshot,
  type SimulationAssignment,
  type SimulationMcpServer,
  type SimulationProxyInput,
  type SnapshotProduct,
  type SnapshotSurface,
  type WorkflowContent,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';
import type { DatabaseRuntime } from '@agentrail/db';
import { byLength } from '@agentrail/simulation-tokens';
import { ZodError } from 'zod';
import { BlobBackendError } from '@agentrail/blob-storage';

import { InvariantViolationError } from '../../errors/index.js';
import {
  isStorageRefusal,
  siteLoginOf,
  siteOfKey,
  type SnapshotReader,
} from '../brand-vaults/index.js';
import {
  findSavedHowSupplied,
  findSavedLoginSurface,
  readManualTestCredentials,
  readTestCredentials,
  TokenDecryptError,
  type ClaimCredential,
  type DecryptedManualTestCredential,
} from '../simulation-credentials/index.js';
import { mcpServerName } from './mcp-server-name.js';
import { placeholderFor } from './placeholder.js';
import {
  authHeader,
  keySecretForms,
  keySwapHosts,
  ProductRequestError,
  productHosts,
  seedRequests,
  stateReadRequests,
  UnsupportedAuthSchemeError,
} from './product-requests.js';
import {
  findBrandEntityIds,
  findLoginHolders,
  findTestRules,
  findWorkflowVersionsForBuild,
  type ClaimableRun,
} from './run-repository.js';

/**
 * The sentences a customer reads for a run whose assignment could not be
 * built, stored as its cause in place of the build's own
 * reason, which is reported. A build's reason names our insides (a vault
 * version, a snapshot, a decryption), so every reason is ours unless it
 * names the customer's test key or test account.
 */
export const ASSIGNMENT_NOT_BUILT =
  'This run could not start because of a problem on our side. Run it again, and contact support if it continues.';
export const TEST_KEY_UNUSABLE =
  'The run could not start: the test key was missing or could not be used.';
export const TEST_ACCOUNT_NOT_SIGNED_IN =
  'The run could not start: the test account could not sign in.';

/**
 * A claimed run whose assignment could not be built: no live test credential,
 * a snapshot that would not read, a seed the snapshot cannot place, an auth
 * scheme with no rule. The run is left out of the claim's answer, reported
 * with this reason, and ended could_not_start with its customer sentence by
 * the claim.
 */
export class AssignmentBuildError extends Error {
  override readonly name = 'AssignmentBuildError';
  /**
   * The cause can pass: the snapshot store's own outage (a
   * `BlobBackendError` with no answer or a 5xx), after which the same build
   * can succeed, so the run is attempted again. Every other cause, a 4xx
   * refusal from the store among them, fails the same build the same way.
   */
  readonly passing: boolean;
  /** What the customer reads as the run's cause: `ASSIGNMENT_NOT_BUILT` unless the reason is the test key's or the test account's. */
  readonly sentence: string;

  constructor(
    readonly runId: string,
    reason: string,
    options?: ErrorOptions & {
      readonly passing?: boolean;
      readonly sentence?: string;
    },
  ) {
    // The run is a field and in the report's correlation, not in the
    // message, so one cause groups as one issue.
    super(`Building a run's assignment failed: ${reason}`, options);
    this.passing = options?.passing === true;
    this.sentence = options?.sentence ?? ASSIGNMENT_NOT_BUILT;
  }
}

/** What the claim's transaction already decided for one run. */
export interface ClaimedRun {
  readonly run: ClaimableRun;
  readonly token: string;
  readonly personaBaseUrl: string;
}

/** The fields the build adds to the assignment the claim already holds. */
export type BuiltParts = Pick<
  SimulationAssignment,
  'overlayKey' | 'mcpConfig' | 'browserSetup' | 'proxy' | 'secretValues'
> & {
  /** Set inside the agent's container beside the run token's variables. */
  readonly keyEnvironment: Readonly<Record<string, string>>;
  /**
   * Whether the run starts signed in -- a saved state restored, or the
   * one-page sign-in -- for the execution's "started signed in".
   */
  readonly startedSignedIn: boolean;
};

/** Each claimed run's built parts, or the named reason it could not be built. */
export type BuildResult = BuiltParts | AssignmentBuildError;

type Scope = { readonly orgId: string; readonly workspaceId: string };
type Version = Awaited<ReturnType<typeof findWorkflowVersionsForBuild>>[number];

/** A run past its loads, before its credentials: what it needs from them. */
interface Planned {
  readonly claimed: ClaimedRun;
  readonly scope: Scope;
  /** Its workflow version and that version's content; none without one. */
  readonly workflow:
    | { readonly version: Version; readonly content: WorkflowContent }
    | undefined;
  readonly product: SnapshotProduct;
  /** The API surface its key works on, when it is given a key. */
  readonly keySurface:
    | { readonly api: SnapshotSurface; readonly variables: readonly string[] }
    | undefined;
  /**
   * The product's web apps, when it starts on a test account with a
   * browser: the one it signs in to is picked once their logins are read
   * (`loginSurfaceOf`). Empty when it does not sign in.
   */
  readonly webApps: readonly SnapshotSurface[];
}

/**
 * Builds a claim's assignments after it commits: the runs' workflow versions, entity ids and credentials in one query
 * each for the whole claim, one snapshot read per distinct vault version, and
 * then each run's links, key, placeholder, MCP config, seeds, state reads,
 * browser setup and secrets from what was loaded. A run whose build fails is
 * answered with its `AssignmentBuildError`; the others are built.
 */
export async function buildAssignments(
  deps: {
    readonly database: DatabaseRuntime['db'];
    /** Absent where the store the vault's snapshots are in is not configured. */
    readonly snapshots: SnapshotReader | undefined;
    readonly testCredentialKey: Buffer;
  },
  claimed: readonly ClaimedRun[],
): Promise<Map<string, BuildResult>> {
  const results = new Map<string, BuildResult>();
  const fail = (runId: string, reason: string, cause?: unknown) => {
    results.set(
      runId,
      new AssignmentBuildError(
        runId,
        reason,
        cause === undefined ? undefined : { cause },
      ),
    );
  };

  // A baseline run is the only one with no product and no vault version
  // (the run table's checks), and nothing of its assignment comes from the
  // vault. Every other run reads its product in its vault version, by the
  // product key it froze at launch: for the hosts its network record keeps
  // bodies on and, when it preinstalls them, its MCP servers. A run with a
  // workflow version also takes its starting state, browser, seeds, state
  // reads, key and sign-in from that version.
  const linked: Linked[] = [];
  for (const one of claimed) {
    const { run } = one;
    if (run.workflow_version_id === null && run.key_placement !== null) {
      fail(
        run.id,
        'it is given a key but links to no workflow version naming its product',
      );
    } else if (run.product_key === null) {
      if (run.mcp_setting === 'preinstalled')
        fail(run.id, 'it preinstalls MCP servers but has no product');
      else results.set(run.id, bareParts(one));
    } else if (run.brand_vault_version_id === null) {
      if (run.workflow_version_id !== null)
        fail(
          run.id,
          'it names a workflow version but links to no vault version',
        );
      else if (run.mcp_setting === 'preinstalled')
        fail(
          run.id,
          'it preinstalls MCP servers but links to no vault version',
        );
      else results.set(run.id, bareParts(one));
    } else {
      linked.push({
        claimed: one,
        productKey: run.product_key,
        vaultVersionId: run.brand_vault_version_id,
      });
    }
  }

  const versions = new Map(
    (
      await findWorkflowVersionsForBuild(
        deps.database,
        linked.flatMap(({ claimed: { run } }) =>
          run.workflow_version_id === null
            ? []
            : [
                {
                  orgId: run.org_id,
                  workspaceId: run.workspace_id,
                  workflowVersionId: run.workflow_version_id,
                },
              ],
        ),
      )
    ).map((version) => [version.id, version]),
  );
  const snapshots = await readSnapshots(
    deps.snapshots,
    linked.map(({ claimed: { run }, vaultVersionId }) => ({
      scope: { orgId: run.org_id, workspaceId: run.workspace_id },
      vaultVersionId,
    })),
  );

  const planned: Planned[] = [];
  for (const one of linked) {
    const plan = planOf(one, versions, snapshots);
    if ('claimed' in plan) planned.push(plan);
    else results.set(one.claimed.run.id, plan);
  }

  // The surfaces' entity ids, then their live credentials: one query each.
  const surfaceRefs = planned.flatMap((one) => [
    ...(one.keySurface
      ? [{ ...one.scope, kind: 'api' as const, key: one.keySurface.api.key }]
      : []),
    ...one.product.surfaces
      .filter((surface) => surface.kind === 'mcp_server')
      .map((surface) => ({
        ...one.scope,
        kind: 'mcp_server' as const,
        key: surface.key,
      })),
    ...one.webApps.map((surface) => ({
      ...one.scope,
      kind: 'web_app' as const,
      key: surface.key,
    })),
  ]);
  const entities = await findBrandEntityIds(deps.database, surfaceRefs);
  const holders = await findLoginHolders(deps.database, [
    ...new Map(
      planned
        .filter((one) => one.webApps.length > 0)
        .map((one) => [
          `${one.scope.orgId}/${one.scope.workspaceId}`,
          one.scope,
        ]),
    ).values(),
  ]);
  const holdersIn = (scope: Scope) =>
    holders.filter(
      (row) =>
        row.org_id === scope.orgId && row.workspace_id === scope.workspaceId,
    );
  const entityOf = (scope: Scope, kind: string, key: string) =>
    entities.find(
      (row) =>
        row.org_id === scope.orgId &&
        row.workspace_id === scope.workspaceId &&
        row.kind === kind &&
        row.key === key,
    )?.id;
  const credentials = await readTestCredentials(
    deps.database,
    deps.testCredentialKey,
    [...entities, ...holders]
      .filter(
        (row, index, all) =>
          all.findIndex((one) => one.id === row.id) === index,
      )
      .map((row) => ({
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        surfaceEntityId: row.id,
      })),
  );
  const tokens = await readSignInTokens(deps.database, planned, credentials, {
    entityOf,
  });

  for (const one of planned) {
    const { run } = one.claimed;
    try {
      let key = one.keySurface
        ? keyOf(
            run,
            one.keySurface,
            one.product,
            credentialFor(
              run,
              credentials,
              entityOf(one.scope, 'api', one.keySurface.api.key),
            ),
          )
        : undefined;
      if (key === undefined && run.mcp_setting === 'preinstalled') {
        const mcpSurface = one.product.surfaces.find(
          (surface) => surface.kind === 'mcp_server',
        );
        const mcpCred = mcpSurface
          ? credentialFor(
              run,
              credentials,
              entityOf(one.scope, 'mcp_server', mcpSurface.key),
            )
          : undefined;
        if (mcpSurface && mcpCred?.kind === 'api_key') {
          const mcpHosts = keySwapHosts(mcpSurface, one.product.surfaces);
          if (mcpHosts.length > 0) {
            const [scheme] = mcpSurface.facts.auth_scheme ?? [];
            key = {
              value: mcpCred.key,
              placeholder: placeholderFor(mcpCred.key),
              variables: (mcpSurface.facts.key_variable ?? []).map(
                (f) => f.value.name,
              ),
              hosts: mcpHosts,
              secretForms: keySecretForms(scheme?.value.scheme, mcpCred.key),
            };
          }
        }
      }
      const login = loginSurfaceOf(
        webAppLogins({
          webApps: one.webApps,
          ownEntityOf: (surface) => entityOf(one.scope, 'web_app', surface.key),
          holders: holdersIn(one.scope),
          credentialOf: (surfaceEntityId) =>
            credentialFor(run, credentials, surfaceEntityId),
        }),
        one.workflow?.content,
      );
      const keyCredential = one.keySurface
        ? credentialFor(
            run,
            credentials,
            entityOf(one.scope, 'api', one.keySurface.api.key),
          )
        : undefined;
      const tokenCheck =
        key && one.keySurface && run.key_placement === 'proxy_swap'
          ? tokenCheckOf(
              run,
              keyCredential && tokens.get(keyCredential.id),
              key,
              one.keySurface.api,
            )
          : undefined;
      results.set(
        run.id,
        assemble(
          one,
          key,
          login === undefined ? undefined : startOf(run, login.credential),
          tokenCheck,
        ),
      );
    } catch (error: unknown) {
      if (error instanceof AssignmentBuildError) {
        results.set(run.id, error);
      } else if (
        error instanceof ProductRequestError ||
        error instanceof UnsupportedAuthSchemeError
      ) {
        fail(run.id, error.message, error);
      } else {
        throw error;
      }
    }
  }
  await applyManualTestCredentials(
    deps.database,
    deps.testCredentialKey,
    claimed,
    results,
  );
  await setTestRules(deps.database, claimed, results);
  return results;
}

/**
 * Merges workspace-wide manual API keys stored in `simulation_test_credentials`
 * (`surface_entity_id IS NULL`) into built scenario/workflow runs (never
 * baseline runs with `product_key === null`).
 *
 * Delivery mode is inferred automatically: keys with `targetHosts` are swapped
 * at the network proxy via a placeholder; keys without hosts are passed via
 * environment variables with log redaction. Existing Brand Vault surface swaps
 * are preserved unless overridden on the exact same environment variable.
 */
async function applyManualTestCredentials(
  database: DatabaseRuntime['db'],
  tokenKey: Buffer,
  claimed: readonly ClaimedRun[],
  results: Map<string, BuildResult>,
): Promise<void> {
  const scopes = claimed
    .filter(
      (one) =>
        one.run.product_key !== null &&
        !(results.get(one.run.id) instanceof AssignmentBuildError),
    )
    .map((one) => ({
      orgId: one.run.org_id,
      workspaceId: one.run.workspace_id,
    }));
  if (scopes.length === 0) return;

  const byWorkspace = await readManualTestCredentials(
    database,
    tokenKey,
    scopes,
  );
  if (byWorkspace.size === 0) return;

  for (const one of claimed) {
    if (one.run.product_key === null) continue;
    const built = results.get(one.run.id);
    if (built === undefined || built instanceof AssignmentBuildError) continue;
    const entries = byWorkspace.get(
      `${one.run.org_id}/${one.run.workspace_id}`,
    );
    if (entries === undefined || entries.length === 0) continue;

    const decryptFailure = entries.find(
      (entry): entry is TokenDecryptError => entry instanceof TokenDecryptError,
    );
    if (decryptFailure !== undefined) {
      results.set(
        one.run.id,
        new AssignmentBuildError(
          one.run.id,
          'its workspace API key could not be decrypted',
          { cause: decryptFailure },
        ),
      );
      continue;
    }

    const matching = entries.filter(
      (entry): entry is DecryptedManualTestCredential =>
        !(entry instanceof TokenDecryptError),
    );
    if (matching.length === 0) continue;

    const nextKeyEnv: Record<string, string> = { ...built.keyEnvironment };
    const extraSecretForms: string[] = [];
    const manualSwaps: {
      placeholder: string;
      value: string;
      hosts: string[];
    }[] = [];
    const overriddenPlaceholders = new Set<string>();
    const extraProductHosts = new Set<string>(built.proxy.productHosts);

    for (const cred of matching) {
      const previousEnvVal = nextKeyEnv[cred.envVar];
      if (previousEnvVal !== undefined) {
        overriddenPlaceholders.add(previousEnvVal);
      }
      extraSecretForms.push(...keySecretForms(undefined, cred.secret));
      if (cred.targetHosts.length === 0) {
        nextKeyEnv[cred.envVar] = cred.secret;
      } else {
        const placeholder = placeholderFor(cred.secret);
        nextKeyEnv[cred.envVar] = placeholder;
        const hosts = [...cred.targetHosts];
        manualSwaps.push({
          placeholder,
          value: cred.secret,
          hosts,
        });
        for (const host of hosts) {
          extraProductHosts.add(host.toLowerCase());
        }
      }
    }

    const allSwaps = [...manualSwaps];
    if (
      built.proxy.keySwap !== undefined &&
      !overriddenPlaceholders.has(built.proxy.keySwap.placeholder)
    ) {
      allSwaps.push(built.proxy.keySwap);
    }

    const [primarySwap] = allSwaps;
    const nextProxy: SimulationProxyInput = {
      ...built.proxy,
      productHosts: [...extraProductHosts],
      ...(primarySwap === undefined ? {} : { keySwap: primarySwap }),
      ...(allSwaps.length > 1 ? { keySwaps: allSwaps } : {}),
    };
    if (primarySwap === undefined) {
      delete nextProxy.keySwap;
    }

    results.set(one.run.id, {
      ...built,
      proxy: nextProxy,
      keyEnvironment: nextKeyEnv,
      secretValues: [...new Set([...built.secretValues, ...extraSecretForms])],
    });
  }
}

/**
 * What a run whose saved sign-in was stale was given, found again by the
 * build's own rules, before its ending's transaction opens: the
 * login whose state to clear, or the sign-in token whose login getting in
 * renews. Both a state and a token: the state's, since it is restored
 * first. Nothing when the state is already gone (another run cleared it)
 * or the run was given neither.
 */
export type StaleSignIn =
  | {
      readonly kind: 'state';
      readonly credentialId: string;
      readonly updatedAt: Date;
      readonly surfaceEntityId: string;
    }
  | {
      readonly kind: 'token';
      readonly credentialId: string;
      readonly updatedAt: Date;
      readonly loginSurfaceEntityId: string;
    }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'unread';
      readonly runId: string;
      readonly reason: string;
      readonly cause?: unknown;
    };

export async function findStaleSignIn(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly snapshots: SnapshotReader | undefined;
    readonly testCredentialKey: Buffer;
  },
  run: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly productKey: string | null;
    readonly vaultVersionId: string | null;
    readonly keyPlacement: ClaimableRun['key_placement'];
    readonly content: unknown;
    /** The attempt was handed a sign-in (a state or a password). */
    readonly startedSignedIn: boolean;
  },
): Promise<StaleSignIn> {
  if (run.productKey === null || run.vaultVersionId === null)
    return { kind: 'none' };
  const scope = { orgId: run.orgId, workspaceId: run.workspaceId };
  const read = (
    await readSnapshots(deps.snapshots, [
      { scope, vaultVersionId: run.vaultVersionId },
    ])
  ).get(run.vaultVersionId);
  if (read === undefined)
    throw new InvariantViolationError(
      'Finding a stale sign-in failed: the vault version read for it has no read.',
    );
  if (!('products' in read))
    return {
      kind: 'unread',
      runId: run.runId,
      reason: read.reason,
      cause: read.cause,
    };
  const product = productOf(read, run.productKey);
  if (!product) return { kind: 'none' };
  const content = run.content === null ? undefined : readableSteps(run.content);
  const webApps = product.surfaces.filter(({ kind }) => kind === 'web_app');
  const keySurface =
    run.keyPlacement === 'proxy_swap' ? keySurfaceOf(product) : undefined;
  const entities = await findBrandEntityIds(deps.database, [
    ...webApps.map((surface) => ({
      ...scope,
      kind: 'web_app' as const,
      key: surface.key,
    })),
    ...(keySurface
      ? [{ ...scope, kind: 'api' as const, key: keySurface.api.key }]
      : []),
  ]);
  const holders =
    webApps.length > 0 ? await findLoginHolders(deps.database, [scope]) : [];
  const credentials = await readTestCredentials(
    deps.database,
    deps.testCredentialKey,
    [...new Set([...entities, ...holders].map(({ id }) => id))].map(
      (surfaceEntityId) => ({ ...scope, surfaceEntityId }),
    ),
  );
  const entityOf = (kind: string, key: string) =>
    entities.find((row) => row.kind === kind && row.key === key)?.id;
  const live = (surfaceEntityId: string | undefined) => {
    const credential =
      surfaceEntityId === undefined
        ? undefined
        : credentials.get(surfaceEntityId);
    return credential instanceof Error ? undefined : credential;
  };
  const candidates = webAppLogins({
    webApps,
    ownEntityOf: (surface) => entityOf('web_app', surface.key),
    holders,
    credentialOf: live,
  });
  const login = loginSurfaceOf(candidates, content);
  if (login !== undefined) {
    const surfaceEntityId = candidates.find(
      ({ credential }) => credential.id === login.credential.id,
    )?.surfaceEntityId;
    if (login.credential.state !== undefined && surfaceEntityId !== undefined)
      return {
        kind: 'state',
        credentialId: login.credential.id,
        updatedAt: login.credential.updatedAt,
        surfaceEntityId,
      };
    if (login.credential.madeInAttemptId !== null) return { kind: 'none' };
  }
  // The run was handed a site's login of ours, whose state is now gone
  // (`webAppLogins` leaves it out): another run cleared it and asked, so this
  // one asks nothing, as for a product's own web app. A run never handed one
  // (a login made through the product's API never has a state) keeps the
  // token's renewal below.
  if (
    login === undefined &&
    run.startedSignedIn &&
    webApps.some((surface) => {
      const site = siteOfKey(surface.key);
      return holders.some((holder) => {
        if (siteOfKey(holder.key) !== site) return false;
        const credential = live(holder.id);
        return (
          (credential?.kind === 'login' ||
            credential?.kind === 'emailed_code') &&
          credential.madeInAttemptId !== null &&
          credential.state === undefined
        );
      });
    })
  )
    return { kind: 'none' };
  const apiEntityId = keySurface && entityOf('api', keySurface.api.key);
  const key = live(apiEntityId);
  if (
    apiEntityId === undefined ||
    key?.kind !== 'api_key' ||
    key.madeInAttemptId === null
  )
    return { kind: 'none' };
  const [saved] = await findSavedHowSupplied(deps.database, [
    { ...scope, attemptId: key.madeInAttemptId, surfaceEntityId: apiEntityId },
  ]);
  const supplied = howSuppliedSchema.safeParse(saved?.howSupplied);
  if (!supplied.success || supplied.data.signInToken !== true)
    return { kind: 'none' };
  const loginSurfaceEntityId = await findSavedLoginSurface(deps.database, {
    ...scope,
    attemptId: key.madeInAttemptId,
  });
  return loginSurfaceEntityId === undefined
    ? { kind: 'none' }
    : {
        kind: 'token',
        credentialId: key.id,
        updatedAt: key.updatedAt,
        loginSurfaceEntityId,
      };
}

/** A version's steps, or none when its content does not read. */
function readableSteps(
  content: unknown,
): Pick<WorkflowContent, 'steps'> | undefined {
  try {
    return readWorkflowContent(content);
  } catch (error: unknown) {
    if (!(error instanceof ZodError)) throw error;
    return undefined;
  }
}

/** A run that reads its vault version: its product's key and that version. */
interface Linked {
  readonly claimed: ClaimedRun;
  readonly productKey: string;
  readonly vaultVersionId: string;
}

/** What a run that takes nothing from the vault is handed. */
function bareParts(one: ClaimedRun): BuiltParts {
  return {
    // A scenario with no workflow still has its own browser,
    // not signed in.
    ...(one.run.browser_setup === null
      ? {}
      : { browserSetup: one.run.browser_setup }),
    proxy: {
      personaBaseUrl: one.personaBaseUrl,
      // No workflow names a step, and no product a host.
      productHosts: [],
      seedRequests: [],
      stateReads: [],
      // A test run's rules are set once every run is built.
      rules: [],
    },
    secretValues: [one.token],
    keyEnvironment: {},
    startedSignedIn: false,
  };
}

/**
 * One run's plan from what the claim loaded: its workflow version's content
 * when it has one, its product in its vault version by the key it froze, the
 * API surface its key works on, and the web app it signs in to; its parts at
 * once when the vault holds no product for a run that needs none; or the
 * named reason it cannot be built.
 */
function planOf(
  linked: Linked,
  versions: ReadonlyMap<string, Version>,
  snapshots: ReadonlyMap<string, SnapshotRead>,
): Planned | BuildResult {
  const { claimed: one, productKey, vaultVersionId } = linked;
  const { run } = one;
  const fail = (reason: string, cause?: unknown) =>
    new AssignmentBuildError(
      run.id,
      reason,
      cause === undefined ? undefined : { cause },
    );
  let workflow: Planned['workflow'];
  if (run.workflow_version_id !== null) {
    const version = versions.get(run.workflow_version_id);
    if (!version) return fail('its workflow version is not in its workspace');
    let content: WorkflowContent;
    try {
      content = readWorkflowContent(version.content);
    } catch (error: unknown) {
      if (!(error instanceof ZodError)) throw error;
      return fail("its workflow version's content does not parse", error);
    }
    workflow = { version, content };
  }
  const snapshot = snapshots.get(vaultVersionId);
  // Every linked run's vault version was read, by this same key.
  if (snapshot === undefined)
    throw new InvariantViolationError(
      "Building a run's assignment failed: its vault version was not read.",
    );
  if (!('products' in snapshot))
    return new AssignmentBuildError(run.id, snapshot.reason, {
      cause: snapshot.cause,
      passing: snapshot.passing === true,
    });
  const product = productOf(snapshot, productKey);
  if (!product) {
    if (workflow)
      return fail('its vault version holds no product its workflow names');
    if (run.mcp_setting === 'preinstalled')
      return fail(
        'its vault version holds no product whose MCP servers it could preinstall',
      );
    // A scenario with no workflow need not have its product in the vault:
    // the schedule launches it on the starter its languages pick anyway.
    // Then the vault names none of its product's hosts, as before.
    return bareParts(one);
  }
  const keySurface =
    run.key_placement === null ? undefined : keySurfaceOf(product);
  if (run.key_placement !== null && !keySurface)
    return fail(
      'it is given a key, but no key variable links to an API surface',
    );
  // A run on a test account with a browser signs in to one of the
  // product's web apps; with none, or none holding a login, it starts not
  // signed in. A sign-up run does the same with the login getting
  // in made: it never makes a second account (2026-11-30: every sign-up run
  // made a new one, 88 on one product in a month).
  const start = workflow?.version.product_start;
  const signsIn =
    (start === 'test_account' ||
      start === 'sign_up' ||
      (workflow === undefined && run.target_surface === 'web_app')) &&
    run.browser_setup !== null;
  return {
    claimed: one,
    scope: { orgId: run.org_id, workspaceId: run.workspace_id },
    workflow,
    product,
    keySurface,
    webApps: signsIn
      ? product.surfaces.filter(({ kind }) => kind === 'web_app')
      : [],
  };
}

type SnapshotRead =
  | BrandVaultSnapshot
  | {
      readonly reason: string;
      readonly cause?: unknown;
      /** The store's own outage, which passes (`AssignmentBuildError.passing`). */
      readonly passing?: boolean;
    };

/** One read per distinct vault version in the claim, side by side. */
async function readSnapshots(
  reader: SnapshotReader | undefined,
  linked: readonly { readonly scope: Scope; readonly vaultVersionId: string }[],
): Promise<Map<string, SnapshotRead>> {
  const versions = new Map<string, Scope>();
  for (const { scope, vaultVersionId } of linked) {
    versions.set(vaultVersionId, scope);
  }
  const reads = await Promise.all(
    [...versions].map(
      async ([versionId, scope]): Promise<[string, SnapshotRead]> => {
        if (!reader) {
          return [
            versionId,
            {
              reason: 'the store the vault snapshots are in is not configured',
            },
          ];
        }
        try {
          return [versionId, await reader.readVaultSnapshot(scope, versionId)];
        } catch (error: unknown) {
          // Whatever the store or the parse refused, it is this version's runs'
          // failure, by name, and never the claim's.
          return [
            versionId,
            {
              reason: "its vault version's snapshot could not be read",
              cause: error,
              // No answer from the store, or a 5xx, passes. A 4xx is the
              // store refusing the read for good (`AccessDenied`,
              // `NoSuchKey`), and a snapshot that will not parse stays that
              // way: neither is attempted again.
              passing:
                error instanceof BlobBackendError && !isStorageRefusal(error),
            },
          ];
        }
      },
    ),
  );
  return new Map(reads);
}

/**
 * The product as a run sees it: its own surfaces and the company's. A surface
 * sits once in the vault, under what its `belongs_to` fact names, so a
 * company's API that every one of its products uses is on the company, and a
 * product that looked only at its own surfaces would have no API, no key and no
 * sign-in.
 */
export function productOf(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): SnapshotProduct | undefined {
  const product = snapshot.products.find(({ key }) => key === productKey);
  return (
    product && {
      ...product,
      surfaces: [...product.surfaces, ...snapshot.company.surfaces],
    }
  );
}

/**
 * The API surface the product's key works on: the `key_variable` facts name
 * the variables and link to it. Gates read it too, so a gate run and a
 * scheduled run put the key in the same place.
 */
export function keySurfaceOf(product: SnapshotProduct) {
  // A key variable on an API surface works on that API (research writes it
  // with no link there); one on an SDK or MCP server links to its API.
  const variables = product.surfaces.flatMap((surface) =>
    (surface.facts.key_variable ?? []).map((fact) => ({
      name: fact.value.name,
      api:
        fact.entity ??
        (surface.kind === 'api'
          ? { kind: surface.kind, key: surface.key }
          : undefined),
    })),
  );
  const apiKey = variables.find(({ api }) => api?.kind === 'api')?.api;
  const api = product.surfaces.find(
    (surface) => surface.kind === 'api' && surface.key === apiKey?.key,
  );
  // Only the selected API's variables: another API's variable would be filled
  // with this API's key.
  return api
    ? {
        api,
        variables: [
          ...new Set(
            variables
              .filter(({ api: of }) => of?.kind === 'api' && of.key === api.key)
              .map(({ name }) => name),
          ),
        ],
      }
    : undefined;
}

type Credentials = Awaited<ReturnType<typeof readTestCredentials>>;

function credentialFor(
  run: ClaimableRun,
  credentials: Credentials,
  surfaceEntityId: string | undefined,
): ClaimCredential | undefined {
  const credential =
    surfaceEntityId === undefined
      ? undefined
      : credentials.get(surfaceEntityId);
  if (credential instanceof TokenDecryptError) {
    // A key rotated, a row copied: this run's failure, never the claim's.
    throw new AssignmentBuildError(
      run.id,
      'its test credential could not be decrypted',
      {
        cause: credential,
      },
    );
  }
  if (credential instanceof ZodError) {
    throw new AssignmentBuildError(
      run.id,
      "its test login's saved browser state is not a state getting in saves",
      { cause: credential },
    );
  }
  return credential;
}

function keyOf(
  run: ClaimableRun,
  surface: {
    readonly api: SnapshotSurface;
    readonly variables: readonly string[];
  },
  product: SnapshotProduct,
  credential: ClaimCredential | undefined,
) {
  if (credential?.kind !== 'api_key') {
    throw new AssignmentBuildError(
      run.id,
      'its API surface has no live test key',
      { sentence: TEST_KEY_UNUSABLE },
    );
  }
  const hosts = keySwapHosts(surface.api, product.surfaces);
  if (hosts.length === 0) {
    throw new AssignmentBuildError(
      run.id,
      'its API surface names no host to swap the key on',
    );
  }
  const [scheme] = surface.api.facts.auth_scheme ?? [];
  return {
    value: credential.key,
    placeholder: placeholderFor(credential.key),
    variables: surface.variables,
    hosts,
    secretForms: keySecretForms(scheme?.value.scheme, credential.key),
  };
}

/**
 * The product's web apps with the login each would sign in with: their own,
 * else, when none holds one, the login on the web app's site. Getting in
 * signs one account in per site, so a dashboard on `app.mailer.example.com` holds no
 * login of its own and signs in with the one on `sign_up:mailer.example.com`, as an
 * attempt on it does (`attemptAccess`). As there, a site's login of ours
 * counts only while it holds a saved state: the claim waits only for the
 * product's own web apps (`waitsForSignIn`), so while getting in renews the
 * site's login a run starts not signed in rather than failing its build.
 */
function webAppLogins<
  Credential extends {
    readonly kind: string;
    readonly madeInAttemptId: string | null;
    readonly state: unknown;
  },
>(input: {
  readonly webApps: readonly SnapshotSurface[];
  readonly ownEntityOf: (surface: SnapshotSurface) => string | undefined;
  /** The workspace's web apps and sign-up pages holding a login, oldest first. */
  readonly holders: readonly { readonly id: string; readonly key: string }[];
  readonly credentialOf: (
    surfaceEntityId: string | undefined,
  ) => Credential | undefined;
}): {
  readonly surface: SnapshotSurface;
  readonly credential: Credential;
  readonly surfaceEntityId: string;
}[] {
  const isLogin = (credential: Credential | undefined) =>
    credential?.kind === 'login' || credential?.kind === 'emailed_code';
  const own = input.webApps.flatMap((surface) => {
    const surfaceEntityId = input.ownEntityOf(surface);
    const credential = input.credentialOf(surfaceEntityId);
    return surfaceEntityId === undefined || credential === undefined
      ? []
      : [{ surface, credential, surfaceEntityId }];
  });
  if (own.some(({ credential }) => isLogin(credential))) return own;
  return input.webApps.flatMap((surface) => {
    const holder = siteLoginOf(
      siteOfKey(surface.key),
      input.holders,
      (one) => {
        const credential = input.credentialOf(one.id);
        return credential !== undefined && isLogin(credential)
          ? {
              ours: credential.madeInAttemptId !== null,
              hasState: credential.state !== undefined,
            }
          : undefined;
      },
      { passwordSignIn: true },
    );
    const credential = holder && input.credentialOf(holder.id);
    return holder === undefined || credential === undefined
      ? []
      : [{ surface, credential, surfaceEntityId: holder.id }];
  });
}

type LoginKind = Extract<ClaimCredential, { kind: 'login' | 'emailed_code' }>;

/**
 * The web app a run signs in to: of the product's web apps that
 * hold a live login, the one whose host a step of the workflow names; else
 * the one whose login was made most recently. Undefined when none holds a
 * login: the run starts not signed in.
 */
export function loginSurfaceOf<
  Credential extends { readonly kind: string; readonly createdAt: Date },
>(
  candidates: readonly {
    readonly surface: SnapshotSurface;
    readonly credential: Credential;
  }[],
  content: Pick<WorkflowContent, 'steps'> | undefined,
):
  | {
      readonly surface: SnapshotSurface;
      readonly credential: Extract<
        Credential,
        { readonly kind: 'login' | 'emailed_code' }
      >;
    }
  | undefined {
  const logins = candidates.flatMap((candidate) =>
    candidate.credential.kind === 'login' ||
    candidate.credential.kind === 'emailed_code'
      ? [
          candidate as {
            readonly surface: SnapshotSurface;
            readonly credential: Extract<
              Credential,
              { readonly kind: 'login' | 'emailed_code' }
            >;
          },
        ]
      : [],
  );
  const named = new Set(
    (content?.steps ?? []).flatMap((step) =>
      step.alternatives.flatMap(({ match }) =>
        match.kind === 'browser' || match.kind === 'request'
          ? (hostOf(match.host) ?? [])
          : [],
      ),
    ),
  );
  const newestFirst = [...logins].sort(
    (a, b) =>
      b.credential.createdAt.getTime() - a.credential.createdAt.getTime(),
  );
  return (
    newestFirst.find(({ surface }) =>
      webAppHosts(surface).some((host) => named.has(host)),
    ) ?? newestFirst[0]
  );
}

/** A web app's hosts (`hostOf`): its `host` facts and its key's own host. */
function webAppHosts(surface: SnapshotSurface): string[] {
  return [
    ...(surface.facts.host ?? []).map(({ value }) => value.host),
    surface.key,
  ].flatMap((address) => hostOf(address) ?? []);
}

/** How a run gets in: a saved state, the one-page sign-in, or neither. */
type Start =
  | { readonly browserState: NonNullable<SimulationProxyInput['browserState']> }
  | { readonly signIn: NonNullable<SimulationProxyInput['signIn']> };

/**
 * How the run gets in to the login it signs in with: its saved
 * state when getting in has saved one; a person's login with none the
 * one-page way; our own login with none never by its password (getting in
 * renews it, and the claim holds such runs back, `waitsForSignIn`).
 */
function startOf(run: ClaimableRun, credential: LoginKind): Start {
  if (credential.state !== undefined) {
    const { signedInUrl, cookies, origins } = credential.state;
    return {
      browserState: {
        login: credential.login,
        signedInUrl,
        cookies,
        origins,
      },
    };
  }
  if (credential.madeInAttemptId !== null) {
    // Only between the claim and this read (a state cleared in between):
    // the run is left out, its lease runs out, the sweep requeues it, and
    // the claim then holds it until the state is saved again.
    throw new AssignmentBuildError(
      run.id,
      "its web app's test login is ours and has no saved state: getting in renews it",
      { sentence: TEST_ACCOUNT_NOT_SIGNED_IN },
    );
  }
  if (credential.kind === 'emailed_code') {
    throw new AssignmentBuildError(
      run.id,
      "the product's web app signs in by an emailed code, which a run cannot type",
      { sentence: TEST_ACCOUNT_NOT_SIGNED_IN },
    );
  }
  return {
    signIn: {
      url: credential.signInUrl,
      login: credential.login,
      password: credential.password,
    },
  };
}

/**
 * How each key made by brand discovery is supplied, from the report of the
 * attempt that made it: one read per such key in the
 * claim. A key a person stored has no mark.
 */
async function readSignInTokens(
  database: DatabaseRuntime['db'],
  planned: readonly Planned[],
  credentials: Credentials,
  lookup: {
    readonly entityOf: (
      scope: Scope,
      kind: string,
      key: string,
    ) => string | undefined;
  },
): Promise<Map<string, HowSupplied | ZodError>> {
  const made = new Map<
    string,
    Scope & { readonly attemptId: string; readonly surfaceEntityId: string }
  >();
  for (const one of planned) {
    if (one.keySurface === undefined) continue;
    const surfaceEntityId = lookup.entityOf(
      one.scope,
      'api',
      one.keySurface.api.key,
    );
    const credential =
      surfaceEntityId === undefined
        ? undefined
        : credentials.get(surfaceEntityId);
    if (
      surfaceEntityId === undefined ||
      credential === undefined ||
      credential instanceof Error ||
      credential.madeInAttemptId === null
    )
      continue;
    made.set(credential.id, {
      ...one.scope,
      attemptId: credential.madeInAttemptId,
      surfaceEntityId,
    });
  }
  const saved = await findSavedHowSupplied(database, [...made.values()]);
  const marks = new Map<string, HowSupplied | ZodError>();
  for (const [credentialId, ref] of made) {
    const entry = saved.find(
      (row) =>
        row.attemptId === ref.attemptId &&
        row.surfaceEntityId === ref.surfaceEntityId,
    );
    if (entry === undefined || entry.howSupplied === null) continue;
    const parsed = howSuppliedSchema.safeParse(entry.howSupplied);
    marks.set(credentialId, parsed.success ? parsed.data : parsed.error);
  }
  return marks;
}

/**
 * The sign-in token's check: the harmless call the key was
 * accepted with when it was saved, carrying the placeholder the proxy swaps
 * for the key. Only for a key marked as a sign-in token whose check goes to
 * a host the key is swapped on: anywhere else the placeholder would reach
 * the product as it is, and the refusal would read as a stale token.
 */
function tokenCheckOf(
  run: ClaimableRun,
  supplied: HowSupplied | ZodError | undefined,
  key: NonNullable<ReturnType<typeof keyOf>>,
  api: SnapshotSurface,
): SimulationProxyInput['tokenCheck'] {
  if (supplied instanceof ZodError)
    throw new AssignmentBuildError(
      run.id,
      "its key's saved way of being supplied does not read",
      { cause: supplied },
    );
  if (supplied?.signInToken !== true || supplied.check === undefined)
    return undefined;
  if (!URL.canParse(supplied.check.url)) return undefined;
  const url = new URL(supplied.check.url);
  const host = hostOf(supplied.check.url);
  if (host === null || !key.hosts.includes(host)) return undefined;
  const headers: Record<string, string> = {};
  if (supplied.as === 'header') {
    headers[supplied.name] =
      supplied.scheme === undefined
        ? key.placeholder
        : `${supplied.scheme} ${key.placeholder}`;
  } else if (supplied.as === 'query') {
    url.searchParams.set(supplied.name, key.placeholder);
  } else {
    // A variable or a flag is how an SDK or a CLI takes it; a request
    // takes it as the API's own auth scheme does, as seeds send it.
    const scheme = supplied.scheme ?? api.facts.auth_scheme?.[0]?.value.scheme;
    if (scheme === undefined) return undefined;
    const [name, value] = authHeader(scheme, key.placeholder);
    headers[name] = value;
  }
  return { method: supplied.check.method, url: url.toString(), headers };
}

function assemble(
  one: Planned,
  key: ReturnType<typeof keyOf> | undefined,
  start: Start | undefined,
  tokenCheck: SimulationProxyInput['tokenCheck'],
): BuiltParts {
  const { run, token, personaBaseUrl } = one.claimed;
  const { workflow, product } = one;
  const needsKey = () => requireKey(run, key).placeholder;
  // What the agent's side holds: the placeholder the proxy swaps, or, for a
  // product that signs its own requests, the real key itself (no swap).
  const agentKeyOf = (held: NonNullable<typeof key>) =>
    run.key_placement === 'environment' ? held.value : held.placeholder;
  return {
    ...(workflow === undefined ? {} : workflowSetupOf(workflow.version)),
    ...(run.browser_setup === null ? {} : { browserSetup: run.browser_setup }),
    ...(run.mcp_setting === 'preinstalled'
      ? { mcpConfig: mcpConfigOf(product, key && agentKeyOf(key)) }
      : {}),
    proxy: {
      personaBaseUrl,
      ...(key && run.key_placement === 'proxy_swap'
        ? {
            keySwap: {
              placeholder: key.placeholder,
              value: key.value,
              hosts: key.hosts,
            },
          }
        : {}),
      ...start,
      ...(tokenCheck === undefined ? {} : { tokenCheck }),
      ...(workflow === undefined
        ? // No workflow names a step or sends a request: the record keeps
          // bodies on the product's own hosts alone.
          {
            productHosts: productHosts(undefined, product.surfaces),
            seedRequests: [],
            stateReads: [],
          }
        : workflowRequestsOf(workflow.content, product, needsKey)),
      // A test run's rules are set once every run is built.
      rules: [],
    },
    secretValues: [
      token,
      ...(key ? key.secretForms : []),
      ...(start && 'signIn' in start ? [start.signIn.password] : []),
      ...(start && 'browserState' in start
        ? stateSecrets(start.browserState)
        : []),
    ],
    keyEnvironment: key
      ? Object.fromEntries(key.variables.map((name) => [name, agentKeyOf(key)]))
      : {},
    startedSignedIn: start !== undefined,
  };
}

/** What a run takes from its workflow version itself. */
function workflowSetupOf(version: Version): Pick<BuiltParts, 'overlayKey'> {
  return version.overlay_files_key === null
    ? {}
    : { overlayKey: version.overlay_files_key };
}

/**
 * The values of a saved state that the run's record replaces, as
 * a password is: only those the marker may replace everywhere
 * (`byLength`'s global list, 14 bytes or more). A shorter one would rewrite
 * unrelated text in every file; an empty one is never a secret.
 */
function stateSecrets(
  state: NonNullable<SimulationProxyInput['browserState']>,
): string[] {
  return byLength([
    ...state.cookies.map(({ value }) => value),
    ...state.origins.flatMap(({ localStorage }) =>
      localStorage.map(({ value }) => value),
    ),
  ]).global;
}

/**
 * The hosts the record keeps bodies on, and the seed and state-read requests
 * its workflow sends, each with the placeholder `needsKey` gives.
 */
function workflowRequestsOf(
  content: WorkflowContent,
  product: SnapshotProduct,
  needsKey: () => string,
): Pick<BuiltParts['proxy'], 'productHosts' | 'seedRequests' | 'stateReads'> {
  const hasStateRead = content.results.some((result) =>
    result.signals.some((signal) => signal.kind === 'state_read'),
  );
  return {
    productHosts: productHosts(content, product.surfaces),
    seedRequests:
      content.seed.length === 0
        ? []
        : seedRequests({
            seed: content.seed,
            surfaces: product.surfaces,
            placeholder: needsKey(),
          }),
    stateReads: hasStateRead
      ? stateReadRequests({
          content,
          surfaces: product.surfaces,
          placeholder: needsKey(),
        })
      : [],
  };
}

function requireKey<Key>(run: ClaimableRun, key: Key | undefined): Key {
  if (key === undefined) {
    throw new AssignmentBuildError(
      run.id,
      'its workflow sends seeds or state reads, but the run is given no key',
    );
  }
  return key;
}

/**
 * Why the product's MCP servers cannot be preinstalled. Running a scenario
 * now refuses on it before it writes the run, and the claim fails a run on
 * it, so both decide by this one rule. `server` is the surface's key; `name`
 * is the name the agent's configuration gives it.
 */
export type McpPreinstallProblem =
  /** The product has no MCP server surface. */
  | { readonly kind: 'no_server' }
  /** A server signs in by OAuth, which is not preinstalled in this version. */
  | { readonly kind: 'oauth'; readonly server: string; readonly name: string }
  /** A server has no transport fact: no address and no command. */
  | {
      readonly kind: 'no_transport';
      readonly server: string;
      readonly name: string;
    }
  /** A server signs in with a header or a variable, and the run has no key. */
  | { readonly kind: 'no_key'; readonly server: string; readonly name: string }
  /**
   * A server signs in with an `Authorization` header in an auth scheme the
   * run has no rule for (`authHeader`).
   */
  | {
      readonly kind: 'unknown_scheme';
      readonly server: string;
      readonly name: string;
    }
  /**
   * A server's entry is not one the agent can start: an empty command, an
   * address that is not a URL, or an empty sign-in name.
   */
  | {
      readonly kind: 'unusable';
      readonly server: string;
      readonly name: string;
    }
  /**
   * A server's name comes out empty (`mcpServerName`): its `server_name`
   * holds no ASCII letter or digit. The agent cannot name it.
   */
  | { readonly kind: 'unnamed'; readonly server: string }
  /**
   * Two servers have the same name, and an agent's configuration holds one
   * server per name.
   */
  | { readonly kind: 'same_name'; readonly name: string };

type McpServers =
  | {
      readonly kind: 'built';
      readonly config: { mcpServers: Record<string, SimulationMcpServer> };
    }
  | McpPreinstallProblem;

/**
 * The product's MCP servers as the agent's configuration names them, each
 * taking the agent's key (the placeholder, or the real key for `environment`
 * placement) where it signs in with a header or a variable; or the first
 * reason one of them cannot be preinstalled.
 */
export function mcpServersOf(
  product: SnapshotProduct,
  agentKey: string | undefined,
): McpServers {
  const servers = product.surfaces.filter(({ kind }) => kind === 'mcp_server');
  if (servers.length === 0) return { kind: 'no_server' };
  const mcpServers: Record<string, SimulationMcpServer> = {};
  for (const surface of servers) {
    const name = mcpServerName(surface);
    // The configuration is a map by name: an empty one is refused on the
    // wire, and a second server of the same name would replace the first.
    if (name === '') return { kind: 'unnamed', server: surface.key };
    const server = serverOf(surface, agentKey);
    if ('kind' in server) return { ...server, server: surface.key, name };
    // The entry the runner is handed is parsed with the assignment's own
    // schema, so one the agent could not start is refused here, by name.
    if (!simulationMcpServerSchema.safeParse(server).success)
      return { kind: 'unusable', server: surface.key, name };
    const first = mcpServers[name];
    if (first === undefined) mcpServers[name] = server;
    else {
      const kept = oneServer(first, server);
      if (kept === undefined) return { kind: 'same_name', name };
      mcpServers[name] = kept;
    }
  }
  return { kind: 'built', config: { mcpServers } };
}

/**
 * One server reached two ways, as one MCP card lists it: the same host over
 * streamable HTTP and over SSE (`/mcp` and `/sse`). The agent takes the
 * streamable HTTP one (parent's decision, 2026-11-21); any other pair of the
 * same name is two servers, which the configuration cannot hold.
 */
function oneServer(
  one: SimulationMcpServer,
  other: SimulationMcpServer,
): SimulationMcpServer | undefined {
  if (one.type === 'stdio' || other.type === 'stdio') return undefined;
  if (new URL(one.url).host !== new URL(other.url).host) return undefined;
  if (one.type === 'http' && other.type === 'sse') return one;
  if (one.type === 'sse' && other.type === 'http') return other;
  return undefined;
}

/**
 * The run's MCP servers at claim, failing the run, by name, on any reason
 * they cannot be preinstalled.
 */
export function mcpConfigOf(
  product: SnapshotProduct,
  agentKey: string | undefined,
): { mcpServers: Record<string, SimulationMcpServer> } {
  const built = mcpServersOf(product, agentKey);
  if (built.kind === 'built') return built.config;
  throw new ProductRequestError(mcpProblemReason(built));
}

/** A reason in the build's own words, for the report. */
function mcpProblemReason(problem: McpPreinstallProblem): string {
  switch (problem.kind) {
    case 'no_server':
      return 'its product has no MCP server to preinstall';
    case 'oauth':
      return `the MCP server ${problem.server} signs in by OAuth, which is not preinstalled in this version`;
    case 'no_transport':
      return `the MCP server ${problem.server} has no transport to preinstall`;
    case 'no_key':
      return `the MCP server ${problem.server} takes a key, but the run is given none`;
    case 'unknown_scheme':
      return `the MCP server ${problem.server} signs in with an auth scheme that has no rule`;
    case 'unusable':
      return `the MCP server ${problem.server} has an entry no agent can start`;
    case 'unnamed':
      return `the MCP server ${problem.server} has a server name with no letter or digit an agent can use`;
    case 'same_name':
      return `two of its product's MCP servers are named ${problem.name}`;
  }
}

/**
 * The vault keeps a local server's command line as one string; an agent
 * starts a program with its arguments apart: `npx -y @ledgerline/mcp` is
 * `npx` and `-y @ledgerline/mcp`. An empty line gives an empty command,
 * which the entry's schema refuses.
 */
function localCommandOf(line: string): {
  type: 'stdio';
  command: string;
  args?: string[];
} {
  const [command = '', ...args] = line.trim().split(/\s+/);
  return { type: 'stdio', command, ...(args.length === 0 ? {} : { args }) };
}

type ServerProblem = {
  readonly kind: 'oauth' | 'no_transport' | 'no_key' | 'unknown_scheme';
};

/** Where a server's sign-in puts the agent's key, when it takes one. */
interface KeyTo {
  readonly method: 'header' | 'variable';
  readonly name: string;
  readonly key: string;
}

function serverOf(
  surface: SnapshotSurface,
  agentKey: string | undefined,
): SimulationMcpServer | ServerProblem {
  const [transport] = surface.facts.transport ?? [];
  if (!transport) return { kind: 'no_transport' };
  const [signIn] = surface.facts.sign_in ?? [];
  const method = signIn?.value.method ?? 'none';
  if (method === 'oauth') return { kind: 'oauth' };
  const name = signIn?.value.name;
  // A header or a variable with no name has nowhere to take the key.
  if (method === 'none' || name === undefined)
    return entryOf(surface, transport.value, undefined);
  if (agentKey === undefined) return { kind: 'no_key' };
  return entryOf(surface, transport.value, { method, name, key: agentKey });
}

function entryOf(
  surface: SnapshotSurface,
  transport: NonNullable<
    SnapshotSurface['facts']['transport']
  >[number]['value'],
  keyTo: KeyTo | undefined,
): SimulationMcpServer | ServerProblem {
  if (transport.kind === 'local') {
    return {
      ...localCommandOf(transport.command),
      ...(keyTo?.method === 'variable'
        ? { env: { [keyTo.name]: keyTo.key } }
        : {}),
    };
  }
  const header =
    keyTo?.method === 'header' ? headerOf(surface, keyTo) : undefined;
  if (header && 'kind' in header) return header;
  return {
    type: transport.transport.toLowerCase().includes('sse') ? 'sse' : 'http',
    url: transport.url,
    ...(header === undefined ? {} : { headers: header.headers }),
  };
}

/**
 * The header a remote server takes the key in: `Authorization` in the
 * surface's auth scheme when it names one, the key as it is otherwise.
 */
function headerOf(
  surface: SnapshotSurface,
  keyTo: KeyTo,
): { readonly headers: Record<string, string> } | ServerProblem {
  const [scheme] = surface.facts.auth_scheme ?? [];
  if (keyTo.name.toLowerCase() !== 'authorization' || !scheme)
    return { headers: { [keyTo.name]: keyTo.key } };
  try {
    return {
      headers: { [keyTo.name]: authHeader(scheme.value.scheme, keyTo.key)[1] },
    };
  } catch (error: unknown) {
    // The one failure `authHeader` raises: a scheme with no rule.
    if (error instanceof UnsupportedAuthSchemeError)
      return { kind: 'unknown_scheme' };
    throw error;
  }
}

/**
 * A test run runs under its test's proxy rules, each in its own mode. Side
 * B runs `rules` as they are; side A runs `side_a_rules` when the test has
 * them (a PR check's base build) and otherwise `rules` in mark mode, so it
 * records which exchanges they match. Read once for the whole claim, each
 * test by the run row's own organization and workspace. Every other run keeps
 * none.
 */
async function setTestRules(
  database: DatabaseRuntime['db'],
  claimed: readonly ClaimedRun[],
  results: Map<string, BuildResult>,
): Promise<void> {
  const testRuns = claimed.flatMap(({ run }) =>
    run.test_id === null || run.test_side === null
      ? []
      : [{ run, testId: run.test_id, side: run.test_side }],
  );
  if (testRuns.length === 0) return;
  const tests = new Map(
    (
      await findTestRules(
        database,
        testRuns.map(({ run, testId }) => ({
          orgId: run.org_id,
          workspaceId: run.workspace_id,
          testId,
        })),
      )
    ).map((test) => [test.id, test]),
  );
  for (const { run, testId, side } of testRuns) {
    const built = results.get(run.id);
    if (built === undefined || built instanceof AssignmentBuildError) continue;
    const test = tests.get(testId);
    if (test === undefined) {
      results.set(
        run.id,
        new AssignmentBuildError(run.id, 'its test is not in its workspace'),
      );
      continue;
    }
    // A Recheck has no rules: its side A runs the live product as it is.
    if (test.rules === null) {
      if (side === 'b')
        results.set(
          run.id,
          new AssignmentBuildError(run.id, 'its test has no side b'),
        );
      continue;
    }
    const rules = simulationTestRulesSchema.parse(test.rules);
    results.set(run.id, {
      ...built,
      proxy: {
        ...built.proxy,
        rules:
          side === 'b'
            ? rules
            : test.side_a_rules === null
              ? rules.map((rule) => ({ ...rule, mode: 'mark' as const }))
              : simulationTestRulesSchema.parse(test.side_a_rules),
      },
    });
  }
}
