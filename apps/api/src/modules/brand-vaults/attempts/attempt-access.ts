import {
  type AttemptAccess,
  type HowSupplied,
  type SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { readBrowserState } from '../../simulation-credentials/attempt-credentials.js';
import { readTestCredential } from '../../simulation-credentials/service.js';
import {
  keySurfaceOf,
  mcpServersOf,
  productOf,
} from '../../simulations/assignment-building.js';
import { mcpServerName } from '../../simulations/mcp-server-name.js';
import type { SnapshotReader } from '../snapshot-reader.js';
import type { AttemptScope } from './attempt-repository.js';
import {
  readGettingInRecord,
  siteLoginOf,
  siteOfKey,
} from './getting-in-task.js';
import {
  findAttemptReport,
  findLiveCredentialStamp,
  findSurfaceId,
  storedSavedSchema,
} from './keys-repository.js';

/**
 * How a later attempt (exploring, a job attempt) gets into one surface of a
 * product: a signed-in browser, a
 * key in a named variable, or an MCP server with its header. Called by those
 * kinds' task builders inside the runner's start step, so nothing it returns
 * leaves that step; nothing here is logged.
 *
 * The product and its surfaces are read from the published snapshot as a
 * run reads them (`productOf`, `keySurfaceOf`, `mcpServersOf`), so an
 * attempt and a run find the same API, the same web app and the same
 * header. The credential values come from the live rows.
 */

/**
 * Where a key sent in a header or a query parameter is put for the agent
 * (never the prompt).
 */
const SENT_KEY_VARIABLE = 'PRODUCT_KEY';

/** A key the attempt that made it proved in a request: a header or a query. */
type SentKey = HowSupplied & { readonly as: 'header' | 'query' };

function isSent(saved: HowSupplied | undefined): saved is SentKey {
  return saved?.as === 'header' || saved?.as === 'query';
}

/** How a sent key goes in a request, as its attempt proved: no secret. */
function sentSentence(sent: SentKey): string {
  const hosts = sent.hosts.join(', ');
  if (sent.as === 'query')
    return `Send it as the ${sent.name} query parameter on requests to ${hosts}.`;
  const value =
    sent.scheme === undefined
      ? 'the key alone'
      : `"${sent.scheme} " followed by the key`;
  return `Send it in the ${sent.name} header, as ${value}, on requests to ${hosts}.`;
}

/**
 * The variable a key goes in: the one it was saved for, else the docs'
 * name; a key sent in a header (JobBoard's `Authorization: members
 * API-Key …`) or a query parameter with neither goes in PRODUCT_KEY, the
 * name the key maker was handed it in.
 */
function keyVariable(
  saved: HowSupplied | undefined,
  docsName: string | undefined,
): string | undefined {
  if (saved?.as === 'variable') return saved.name;
  if (docsName !== undefined) return docsName;
  return isSent(saved) ? SENT_KEY_VARIABLE : undefined;
}

export type AttemptAccessRead = (
  scope: AttemptScope,
  /** The line, or null for a surface filed under the company itself. */
  productKey: string | null,
  surface: SimulationSurface,
) => Promise<AttemptAccess>;

export function createAttemptAccess(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Decrypts stored keys, logins and browser states. */
  readonly tokenKey: Buffer;
  readonly snapshots: SnapshotReader;
}): AttemptAccessRead {
  const { database, tokenKey } = deps;

  async function surfaceRow(
    scope: AttemptScope,
    surface: { readonly kind: string; readonly key: string },
  ) {
    const id = await findSurfaceId(database, { ...scope, ...surface });
    if (id === undefined) return undefined;
    const stamp = await findLiveCredentialStamp(database, {
      ...scope,
      surfaceEntityId: id,
    });
    return stamp && { id, stamp };
  }

  /**
   * How a key of ours was saved to be supplied: the `saved[]` entry, for this
   * surface, of whichever attempt made the credential, of any kind (AcmeBot's
   * token was saved by getting in).
   */
  async function savedHowSupplied(
    scope: AttemptScope,
    surfaceEntityId: string,
    attemptId: string | null,
  ): Promise<HowSupplied | undefined> {
    if (attemptId === null) return undefined;
    const report = await findAttemptReport(database, { ...scope, attemptId });
    // An attempt that ended without a report (a failure of ours) kept no
    // `saved[]`; every stored report was parsed with its envelope.
    if (report === null) return undefined;
    return (
      storedSavedSchema
        .parse(report)
        .saved.findLast((one) => one.surfaceEntityId === surfaceEntityId)
        ?.howSupplied ?? undefined
    );
  }

  type Product = NonNullable<ReturnType<typeof productOf>>;

  /**
   * A web app holding no login of its own, on a site whose login is held
   * elsewhere: getting in signs one account in per site (`targetsOf`), so
   * `app.mailer.example.com`, found after our sign-up saved the login on
   * `sign_up:mailer.example.com`, is entered with that login's browser.
   */
  async function siteLoginRow(
    scope: AttemptScope,
    webApp: { readonly key: string },
  ) {
    const record = await readGettingInRecord(database, scope);
    const site = siteOfKey(webApp.key);
    const holder = siteLoginOf(
      site,
      record.surfaces,
      (surface) => {
        const login = record.credentials.find(
          (one) => one.surfaceEntityId === surface.id && one.kind !== 'api_key',
        );
        return (
          login && {
            ours: login.madeInAttemptId !== null,
            hasState: login.hasBrowserState,
          }
        );
      },
      // An attempt starts only from a signed-in browser.
      { passwordSignIn: false },
    );
    if (holder === undefined) return undefined;
    const stamp = await findLiveCredentialStamp(database, {
      ...scope,
      surfaceEntityId: holder.id,
    });
    return stamp && { id: holder.id, stamp };
  }

  async function webAppAccess(
    scope: AttemptScope,
    product: Product,
  ): Promise<AttemptAccess> {
    // The line's own web app, else the company's, as a run picks it; its
    // own login, else the one on its site.
    const webApp = product.surfaces.find(({ kind }) => kind === 'web_app');
    if (webApp === undefined) return 'none';
    const row =
      (await surfaceRow(scope, webApp)) ?? (await siteLoginRow(scope, webApp));
    if (row === undefined || row.stamp.kind === 'api_key') return 'none';
    const state = await readBrowserState(database, tokenKey, {
      ...scope,
      surfaceEntityId: row.id,
    });
    // A login with no state is `none`: a run that cleared a stale state
    // moved `updated_at`, and that is not a renewal (§17.8, 2).
    if (state === undefined) return 'none';
    return {
      browserState: state,
      secrets: state.cookies
        .filter((cookie) => cookie.httpOnly && cookie.value !== '')
        .map((cookie) => cookie.value),
      howSupplied: 'The browser is already signed in.',
      accessAt: row.stamp.updatedAt.toISOString(),
    };
  }

  async function keyAccess(
    scope: AttemptScope,
    product: Product,
    surface: SimulationSurface,
  ): Promise<AttemptAccess> {
    const linked = keySurfaceOf(product);
    // An API asked for directly is the product's API even when no
    // `key_variable` links one (§17.2).
    const api =
      linked?.api ??
      (surface === 'api'
        ? product.surfaces.find(({ kind }) => kind === 'api')
        : undefined);
    if (api === undefined) return 'none';
    const row = await surfaceRow(scope, api);
    if (row === undefined || row.stamp.kind !== 'api_key') return 'none';
    const saved = await savedHowSupplied(
      scope,
      row.id,
      row.stamp.madeInAttemptId,
    );
    const sent = isSent(saved) ? saved : undefined;
    const name = keyVariable(
      saved,
      linked?.api.key === api.key ? linked.variables[0] : undefined,
    );
    // No variable to put it in: a run fails the same way (parent's
    // decision a known limit).
    if (name === undefined) return 'none';
    const credential = await readTestCredential(database, tokenKey, {
      ...scope,
      surfaceEntityId: row.id,
    });
    if (credential?.kind !== 'api_key') return 'none';
    return {
      environment: { [name]: credential.key },
      secrets: [credential.key],
      howSupplied:
        sent === undefined
          ? `The key is in ${name}.`
          : `The key is in ${name}. ${sentSentence(sent)}`,
      accessAt: row.stamp.updatedAt.toISOString(),
    };
  }

  async function mcpAccess(
    scope: AttemptScope,
    product: Product,
  ): Promise<AttemptAccess> {
    // One MCP server per line, the first as a run lists them (parent's
    // decision ).
    const server = product.surfaces.find(({ kind }) => kind === 'mcp_server');
    if (server === undefined) return 'none';
    const row = await surfaceRow(scope, server);
    if (row === undefined || row.stamp.kind !== 'api_key') return 'none';
    const credential = await readTestCredential(database, tokenKey, {
      ...scope,
      surfaceEntityId: row.id,
    });
    if (credential?.kind !== 'api_key') return 'none';
    // With the same server's other endpoints (`/sse` beside `/mcp`), which
    // `mcpServersOf` folds into one, preferring streamable HTTP.
    const built = mcpServersOf(
      {
        ...product,
        surfaces: product.surfaces.filter(
          (one) =>
            one.kind === 'mcp_server' &&
            mcpServerName(one) === mcpServerName(server),
        ),
      },
      credential.key,
    );
    // OAuth or a server no agent could start.
    if (built.kind !== 'built') return 'none';
    const [entry] = Object.entries(built.config.mcpServers);
    // A local server: the shape takes a URL and headers only (parent's
    // decision ).
    if (entry === undefined || entry[1].type === 'stdio') return 'none';
    const [name, config] = entry;
    // A sign-in with no header name, or a variable a remote server cannot
    // read: the key has nowhere to go, as a run finds.
    if (
      config.headers === undefined ||
      Object.keys(config.headers).length === 0
    )
      return 'none';
    return {
      mcpServers: [{ name, url: config.url, headers: config.headers }],
      secrets: [credential.key],
      howSupplied: `The MCP server ${name} is set up with the key.`,
      accessAt: row.stamp.updatedAt.toISOString(),
    };
  }

  return async (scope, productKey, surface) => {
    const versionId = await deps.snapshots.currentVersionId(scope);
    if (versionId === undefined) return 'none';
    const snapshot = await deps.snapshots.readVaultSnapshot(scope, versionId);
    // A surface filed under the company is read from the company's own
    // surfaces, as `productOf` adds them to every line (parent's ruling
    // 2026-11-21).
    const product =
      productKey === null ? snapshot.company : productOf(snapshot, productKey);
    if (product === undefined) return 'none';
    switch (surface) {
      case 'web_app':
        return webAppAccess(scope, product);
      case 'api':
      case 'cli':
      case 'sdk':
      case 'api_via_sdk':
        return keyAccess(scope, product, surface);
      case 'mcp_server':
        return mcpAccess(scope, product);
      case 'website':
      case 'docs':
      case 'sign_up':
      case 'platform_app':
      case 'agent_skill':
      case 'extension':
      case 'other':
        return 'none';
    }
  };
}
