import {
  type SimulationInspectionAssignment,
  type SimulationInspectionClient,
  type SimulationInspectionCredential,
  type SimulationInspectionHeartbeat,
  type SimulationInspectionReport,
  type SimulationInspectionReportResponse,
  type SimulationLeaseResponse,
  type SimulationPersonaPage,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  decryptToken,
  encryptToken,
  TokenDecryptError,
} from '../integrations/token-cipher.js';
import {
  mcpCredentialKindOf,
  readTestCredential,
  type ReadTestCredential,
} from '../simulation-credentials/index.js';
import type { PersonaOutcome } from '../simulation-persona/index.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { PersonaCallBounds } from '../../ports/simulation-persona.js';
import {
  claimQueuedInspections,
  endInspection,
  endUnclaimedInspections,
  extendInspectionLease,
  findExpiredInspections,
  findOauthClients,
  findRunningInspection,
  insertOauthClient,
  lockRunningInspection,
  takeOauthClientId,
} from './repository.js';
import { publicPagesOf } from './public-pages.js';
import { domainVerificationUrl, toolSnapshots } from './scoring/inspection.js';
import { scoreConnectorInspection } from './scoring/score.js';

/**
 * How long a check may wait for a runner before it is ended: a person is on
 * the plugin page waiting for it.
 */
export const INSPECTION_UNCLAIMED_SECONDS = 30 * 60;

/** Where the hosted client metadata document is served, under the API's address. */
export const CLIENT_METADATA_PATH = '/connector-inspections/client.json';

/**
 * The hosted client metadata document's URL, which is its client id; none
 * where the API has no public address.
 */
export function clientMetadataUrlOf(
  publicUrl: string | undefined,
): string | null {
  return publicUrl === undefined
    ? null
    : new URL(CLIENT_METADATA_PATH, publicUrl).toString();
}

/**
 * A submission check the sweep ended because no runner took it in
 * `INSPECTION_UNCLAIMED_SECONDS`: no runner with a browser image was asking.
 */
export class UnclaimedInspectionError extends Error {
  override readonly name = 'UnclaimedInspectionError';

  constructor() {
    super(
      `A submission check waited ${String(INSPECTION_UNCLAIMED_SECONDS / 60)} minutes and no runner took it, so it was ended.`,
    );
  }
}

/** A submission check the sweep ended because its runner stopped renewing it. */
export class SilentInspectionError extends Error {
  override readonly name = 'SilentInspectionError';

  constructor() {
    super(
      "A submission check's runner stopped answering, so the check was ended.",
    );
  }
}

/** A test credential or registered client that would not decrypt. */
export class InspectionCredentialError extends Error {
  override readonly name = 'InspectionCredentialError';
}

/**
 * Text PostgreSQL can store: each NUL (U+0000) and each half of a surrogate
 * pair becomes U+FFFD, the replacement character. `jsonb` refuses both and a
 * `text` column refuses NUL; the runner's routes do not refuse them as a
 * client's do (`plugins/request-text.ts`), because a report carries what a
 * customer's server sent, word for word.
 */
function storableText(text: string): string {
  return text.toWellFormed().replaceAll('\u0000', '\uFFFD');
}

/**
 * A copy of `value` with every string in it, object keys included, made
 * storable. A loop over what is left to copy, not recursion: a tool's input
 * schema can nest as deep as the request's size limit allows. Two keys that
 * differ only by such a character become one, the earlier kept.
 */
function storable<T>(value: T): T {
  const root: { value?: unknown } = {};
  const pending: {
    readonly into: Record<string, unknown> | unknown[];
    readonly key: string | number;
    readonly value: unknown;
  }[] = [{ into: root, key: 'value', value }];
  const put = (
    into: Record<string, unknown> | unknown[],
    key: string | number,
    item: unknown,
  ) => {
    // A key named `__proto__` is the server's text, never a prototype.
    Object.defineProperty(into, key, {
      value: item,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  };
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { into, key, value: item } = next;
    if (typeof item === 'string') put(into, key, storableText(item));
    else if (Array.isArray(item)) {
      const copy: unknown[] = [];
      put(into, key, copy);
      item.forEach((entry, index) => {
        pending.push({ into: copy, key: index, value: entry });
      });
    } else if (item !== null && typeof item === 'object') {
      const copy: Record<string, unknown> = {};
      put(into, key, copy);
      for (const [name, entry] of Object.entries(item)) {
        // Placed now, so the copy keeps the keys' order.
        put(copy, storableText(name), null);
        pending.push({ into: copy, key: storableText(name), value: entry });
      }
    } else put(into, key, item);
  }
  return root.value as T;
}

/**
 * Connector inspections as work a runner host claims,
 * modelled on install probes: handed out under a lease, renewed by a
 * heartbeat, ended by a report or by the sweep. The runner reports what it
 * read, raw; this scores it.
 */
export interface ConnectorInspectionRunnerService {
  claim(input: {
    readonly runnerId: string;
    readonly capacity: number;
  }): Promise<SimulationInspectionAssignment[]>;
  heartbeat(
    input: SimulationInspectionHeartbeat,
  ): Promise<SimulationLeaseResponse>;
  report(
    input: SimulationInspectionReport,
  ): Promise<SimulationInspectionReportResponse>;
  /**
   * Ends inspections nobody renews, and those no runner took, and names
   * each, which the caller logs and reports.
   */
  expireDeadLeases(): Promise<{
    readonly silent: readonly string[];
    readonly unclaimed: readonly string[];
  }>;
  /** The persona's answer to a page of a running inspection's sign-in. */
  answerPage(
    inspectionId: string,
    page: SimulationPersonaPage,
    signal: AbortSignal | undefined,
    bounds: PersonaCallBounds,
  ): Promise<PersonaOutcome | { readonly kind: 'unknown_inspection' }>;
}

export function createConnectorInspectionRunnerService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** The same lease runs and probes get. */
  readonly leaseSeconds: number;
  /** `INTEGRATION_TOKEN_KEY`: test credentials and client secrets. */
  readonly tokenKey: Buffer;
  /** Our hosted client metadata document; absent where the API has no public address. */
  readonly clientMetadataUrl: string | null;
  /** The persona's page answers; absent where it is not configured. */
  readonly answerPage:
    | ((
        page: SimulationPersonaPage,
        signal: AbortSignal | undefined,
        bounds: PersonaCallBounds,
      ) => Promise<PersonaOutcome>)
    | undefined;
  /** Logs and reports a failure that ends an inspection here. */
  readonly reportFailure: (error: Error) => void;
  readonly sweepBatchSize?: number;
  readonly now?: () => Date;
}): ConnectorInspectionRunnerService {
  const now = deps.now ?? (() => new Date());
  const leaseFrom = (at: Date): Date =>
    new Date(at.getTime() + deps.leaseSeconds * 1000);

  const credentialOf = (
    read: ReadTestCredential,
  ): SimulationInspectionCredential => {
    if (read.kind === 'api_key') return { kind: 'api_key', key: read.key };
    if (read.kind === 'login')
      return { kind: 'login', login: read.login, password: read.password };
    throw new InvariantViolationError(
      'an MCP surface holds an emailed-code login, which it never takes',
    );
  };

  /** One claimed row's assignment, built after the claim committed. */
  async function assignmentOf(
    row: Awaited<ReturnType<typeof claimQueuedInspections>>[number],
    leaseExpiresAt: Date,
  ): Promise<SimulationInspectionAssignment> {
    const scope = { orgId: row.org_id, workspaceId: row.workspace_id };
    let credential: SimulationInspectionCredential = { kind: 'none' };
    if (row.credential !== null && row.surface_id !== null) {
      const read = await readTestCredential(deps.database, deps.tokenKey, {
        ...scope,
        surfaceEntityId: row.surface_id,
      });
      if (read === undefined || read.kind !== row.credential)
        throw new InspectionCredentialError(
          'Reading the submission check’s test credential failed: it was removed or replaced after the check was claimed',
        );
      credential = credentialOf(read);
    }
    const clients: SimulationInspectionClient[] = (
      await findOauthClients(deps.database, {
        ...scope,
        pluginId: row.plugin_id,
      })
    ).map((client) => ({
      issuer: client.issuer,
      clientId: client.client_id,
      clientSecret:
        client.client_secret === null
          ? null
          : decryptToken(client.client_secret, deps.tokenKey, client.id),
    }));
    const pages = await publicPagesOf(deps.database, scope);
    return {
      inspectionId: row.id,
      serverUrl: row.server_url,
      credential,
      clients,
      clientMetadataUrl: deps.clientMetadataUrl,
      pages: [
        ...Object.values(pages).filter((url): url is string => url !== null),
        ...(row.platform === 'chatgpt'
          ? [domainVerificationUrl(row.server_url)]
          : []),
      ],
      leaseExpiresAt: leaseExpiresAt.toISOString(),
    };
  }

  /** Ends one inspection without a runner's report. */
  async function endWithout(
    id: string,
    outcome: 'runner_silent' | 'credential_unavailable',
  ): Promise<boolean> {
    return deps.database.transaction().execute(async (tx) => {
      const row = await lockRunningInspection(tx, id);
      if (!row) return false;
      if (
        outcome === 'runner_silent' &&
        (row.lease_expires_at === null || row.lease_expires_at >= now())
      )
        return false;
      await endInspection(tx, {
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        id,
        outcome,
        results: null,
        tools: null,
        now: now(),
      });
      return true;
    });
  }

  return {
    async claim(input) {
      const at = now();
      const leaseExpiresAt = leaseFrom(at);
      const claimed = await deps.database.transaction().execute((tx) =>
        claimQueuedInspections(tx, {
          runnerId: input.runnerId,
          limit: input.capacity,
          leaseExpiresAt,
          now: at,
        }),
      );
      // Built after the claim commits, never inside it:
      // the build decrypts, and one that fails ends only its own check.
      const assignments: SimulationInspectionAssignment[] = [];
      for (const row of claimed) {
        try {
          // eslint-disable-next-line no-await-in-loop -- a claim holds a few rows at most
          assignments.push(await assignmentOf(row, leaseExpiresAt));
        } catch (error: unknown) {
          if (
            !(error instanceof TokenDecryptError) &&
            !(error instanceof InspectionCredentialError)
          )
            throw error;
          deps.reportFailure(error);
          // eslint-disable-next-line no-await-in-loop -- one ending per failed build
          await endWithout(row.id, 'credential_unavailable');
        }
      }
      return assignments;
    },

    heartbeat: (input) =>
      deps.database.transaction().execute(async (tx) => {
        const row = await lockRunningInspection(tx, input.inspectionId);
        if (!row) return { kind: 'lost' as const };
        const at = now();
        const leaseExpiresAt = leaseFrom(at);
        await extendInspectionLease(tx, {
          orgId: row.org_id,
          workspaceId: row.workspace_id,
          id: row.id,
          leaseExpiresAt,
          now: at,
        });
        return {
          kind: 'held' as const,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        };
      }),

    report: (input) =>
      deps.database.transaction().execute(async (tx) => {
        const row = await lockRunningInspection(tx, input.inspectionId);
        if (!row) return { kind: 'lost' as const };
        const scope = { orgId: row.org_id, workspaceId: row.workspace_id };
        // Scored and kept as text PostgreSQL can hold: a tool listed with a
        // NUL in its description shows U+FFFD there, rather than failing
        // the report on every retry while the check holds its runner.
        const report = storable(input);
        // The pages the vault names now; one the runner did not read (out
        // of time, or added since the claim) is scored as not read.
        const pages = await publicPagesOf(tx, scope);
        const results = scoreConnectorInspection({
          platform: row.platform,
          serverUrl: row.server_url,
          credential:
            row.credential === null
              ? 'none'
              : mcpCredentialKindOf(row.credential),
          report,
          pages,
          capturedAt: now().toISOString(),
        });
        if (input.registeredClient) {
          const { issuer, clientId, clientSecret } = input.registeredClient;
          const id = await takeOauthClientId(tx);
          await insertOauthClient(tx, {
            ...scope,
            id,
            pluginId: row.plugin_id,
            issuer: storableText(issuer),
            clientId: storableText(clientId),
            // The secret as the server issued it: it is stored encrypted,
            // never as text, and a changed one would not be the client's.
            clientSecret:
              clientSecret === null
                ? null
                : encryptToken(clientSecret, deps.tokenKey, id),
          });
        }
        await endInspection(tx, {
          ...scope,
          id: row.id,
          outcome: report.outcome,
          results,
          tools: toolSnapshots(report.mcp),
          now: now(),
        });
        return { kind: 'recorded' as const };
      }),

    async expireDeadLeases() {
      const expired = await findExpiredInspections(deps.database, {
        now: now(),
        limit: deps.sweepBatchSize ?? 100,
      });
      const silent: string[] = [];
      for (const { id } of expired) {
        // One transaction each, as the probe sweep does.
        // eslint-disable-next-line no-await-in-loop
        if (await endWithout(id, 'runner_silent')) silent.push(id);
      }
      const unclaimed = await endUnclaimedInspections(deps.database, {
        now: now(),
        seconds: INSPECTION_UNCLAIMED_SECONDS,
      });
      return { silent, unclaimed: unclaimed.map((row) => row.id) };
    },

    async answerPage(inspectionId, page, signal, bounds) {
      if (!(await findRunningInspection(deps.database, inspectionId)))
        return { kind: 'unknown_inspection' };
      if (!deps.answerPage)
        return {
          kind: 'unavailable',
          reason: 'The persona is not configured here.',
        };
      return deps.answerPage(page, signal, bounds);
    },
  };
}
