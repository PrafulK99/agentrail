import { NonRetriableError } from 'inngest';
import type { SnapshotReader } from '../brand-vaults/index.js';
import {
  findAttemptResults,
  findResultsContext,
} from './results-repository.js';
import { visibleResultRows, resultsView } from './results-view.js';
import { evidenceOfStored } from './record-parts.js';
import {
  blobKey,
  BlobNotFoundError,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import type {
  SimulationAttemptListResponse,
  SimulationJourneyResponse,
  SimulationNetworkRow,
  SimulationRunHeader,
  SimulationRunResults,
  SimulationRunStatus,
} from '@agentrail/contracts';
import type { DatabaseRuntime, SimulationArtifactKind } from '@agentrail/db';

import {
  accessContextService,
  type WorkspaceReader,
} from '../../access/access-context-service.js';
import {
  ApplicationError,
  InvariantViolationError,
} from '../../errors/index.js';
import {
  readCodexSessionSearch,
  type SessionWebCall,
} from './codex-session-search.js';
import {
  findArtifactsForReading,
  findExecutionByAttempt,
  findExecutionForReading,
  listPendingRecordingSummaries,
  writeRecordingSummary,
  findStagesForExecutions,
  findStagesForReading,
  listExecutionsForRun,
} from './execution-repository.js';
import {
  modelUsageByExecution,
  usageByExecution,
  usageOf,
} from './usage-reading.js';
import {
  listUsageByModelForExecutions,
  sumUsageByExecution,
} from './usage-repository.js';
import {
  listPatchFiles,
  readPatchFile,
  readPatchFilePage,
  type PatchFile,
} from './patch-parsing.js';
import { NETWORK_RECORDED, readNetworkRecord } from './network-rows.js';
import {
  BrowserLogDamagedError,
  readBrowserInputs,
  readBrowserPages,
  videoStartOf,
} from './browser-part.js';
import {
  buildRecordingSummary,
  type StoredRecordingSummary,
} from './recording-summary.js';
import {
  buildJourney,
  type Journey,
  type JourneyBrowserRecord,
} from './journey-building.js';
import { siteOwnersOf, type SiteOwners } from './journey-sites.js';
import { productMcpServerAt, type ProductMcpServerAt } from './mcp-calls.js';
import { liveFilesToRead, livePrefixOf } from './live-log.js';
import {
  findCompetitorEntityIds,
  findScenarioCompetitorKey,
  findRunForReading,
} from './run-repository.js';
import { runStatusOf } from './run-status.js';
import {
  readArchiveContents,
  readArchivePage,
  type ArchiveContents,
  type ArchivePage,
} from './workspace-archive-reading.js';
import {
  countSession,
  renderSession,
  type RenderedKind,
  type RenderedRow,
  type SessionCounts,
  type StoredLine,
} from './session-rendering.js';

/**
 * Reading a run back: the row from PostgreSQL, the bytes from storage, and
 * the events made legible on the way out.
 *
 * **Nothing rendered is stored.** The record in storage is exactly what the
 * agent emitted, and it is read fresh on every request. That is what makes a
 * wrong interpretation fixable: change the renderer and every past run reads
 * correctly, because nothing was ever written down in the rendered shape.
 *
 * **Every read carries both scope predicates.** A run is workspace-scoped, and
 * a globally unique id is not a reason to drop one.
 */

/** A page of an attempt's network record, paged by the record's own `seq`. */
export interface SimulationNetwork {
  readonly rows: readonly SimulationNetworkRow[];
  readonly total: number;
  readonly nextSeq: number | null;
  readonly recorded: string;
  readonly damagedLines: readonly number[];
}

export interface SimulationLogs {
  readonly rows: readonly RenderedRow[];
  readonly counts: SessionCounts;
  /** The whole run's row count, so a page knows what it is a page of. */
  readonly total: number;
  readonly nextSeq: number | null;
  /**
   * Stored lines that are not a record, by line number in the stored stream:
   * they have no `seq` to cite. Empty when the stream is whole, and never
   * including a partial last line, which a killed container can leave.
   */
  readonly damagedLines: readonly number[];
}

/**
 * A running run's log so far. Rows come only while it runs; once it has ended
 * its log is the stored record's, read through `logs`.
 */
export interface SimulationLiveLog {
  readonly status: SimulationRunStatus;
  readonly attempt: number | null;
  readonly rows: readonly RenderedRow[];
  readonly nextSeq: number | null;
}

export interface SimulationFiles extends ArchiveContents {
  /** How many files the agent left, so a tab can carry a count. */
  readonly fileCount: number;
}

export interface SimulationArchive {
  readonly body: AsyncIterable<Uint8Array>;
  readonly byteCount: string;
  readonly sha256: string;
  readonly filename: string;
}

/** Where a page starts in a stored record, and how much it holds. */
export interface RecordPage {
  readonly from: number;
  readonly limit: number;
}

export type ReadOutcome<T> =
  | { readonly kind: 'read'; readonly value: T }
  | { readonly kind: 'not_found' }
  /**
   * The run exists and there is no record to read: it never started, was
   * swept, lost what it stored, or is still running.
   */
  | { readonly kind: 'no_record'; readonly reason: string };

/**
 * The runner stores an attempt's record once, when the attempt ends. Until
 * then there is nothing to read, and saying so in the present tense keeps a
 * run that is simply unfinished from reading as one with a gap.
 */
const STILL_RUNNING =
  'This attempt is still running, so nothing it records is stored yet. Check again when it finishes.';

const NO_PATCH =
  'The changes this attempt made were not stored, so there are none to show. Run the prompt again to record them.';

/** How many live log files are read at once: as many as the runner stores. */
const LIVE_READS_AT_ONCE = 4;

const MISSING_FROM_STORAGE =
  'A file this attempt stored is no longer available, so it cannot be shown.';

const BROWSER_LOG_DAMAGED =
  'Part of what this attempt’s browser recorded is damaged, so its pages cannot be shown.';

const NOT_CLAIMED =
  'No agent has started this run yet, so there is nothing to show. Check again once it has started.';

/** Codex's session file, the one that holds what its web calls returned. */
export const CODEX_ROLLOUT = /\/rollout-[^/]*\.jsonl$/;

/**
 * An attempt with no network record: one from before runs recorded their
 * network, or one that ended before its proxy was listening. Never an empty
 * list, which would say the agent connected to nothing.
 */
const NETWORK_NOT_RECORDED =
  "This attempt's network was not recorded: it ran before runs recorded their network, or stopped before recording began.";

export interface SimulationRunReadService {
  listPendingRecordingSummaries(
    scope: Parameters<typeof listPendingRecordingSummaries>[1],
  ): ReturnType<typeof listPendingRecordingSummaries>;
  summarizeRecording(
    scope: Pick<RunScope, 'orgId' | 'workspaceId' | 'runId'> & {
      readonly executionId: string;
    },
  ): Promise<boolean>;

  results(
    scope: RunScope,
  ): Promise<
    Exclude<ReadOutcome<SimulationRunResults>, { readonly kind: 'no_record' }>
  >;
  header(scope: RunScope): Promise<ReadOutcome<SimulationRunHeader>>;
  logs(
    scope: RunScope,
    page: {
      readonly fromSeq?: number;
      readonly limit: number;
      readonly kinds?: readonly RenderedKind[];
    },
  ): Promise<ReadOutcome<SimulationLogs>>;
  /** The current attempt's log so far, while the run is going. */
  liveLog(
    scope: RunScope,
    page: {
      readonly fromSeq?: number;
      readonly limit: number;
      readonly kinds?: readonly RenderedKind[];
    },
  ): Promise<ReadOutcome<SimulationLiveLog>>;
  /** What the attempt connected to and looked up, as its proxy wrote it. */
  network(
    scope: RunScope,
    page: { readonly fromSeq?: number; readonly limit: number },
  ): Promise<ReadOutcome<SimulationNetwork>>;
  /**
   * The attempt's steps grouped into stages, worked out from its record each
   * time it is read.
   */
  journey(
    scope: RunScope,
  ): Promise<
    ReadOutcome<Extract<SimulationJourneyResponse, { attempt: number }>>
  >;
  /** The agent's error output as stored, to be streamed rather than held. */
  stderr(scope: RunScope): Promise<ReadOutcome<StoredText>>;
  files(scope: RunScope): Promise<ReadOutcome<SimulationFiles>>;
  archive(scope: RunScope): Promise<ReadOutcome<SimulationArchive>>;
  /** The agent's changes, one entry per file, as the image's patch has them. */
  diff(scope: RunScope): Promise<ReadOutcome<readonly PatchFile[]>>;
  /** One file's part of that patch, exactly as stored. */
  diffFile(scope: RunScope, path: string): Promise<ReadOutcome<string>>;
  /**
   * Pages for an agent, which reads a long record a page at a time: each
   * reads the stored record only as far as its page (see `readArchivePage`
   * and `readPatchFilePage`).
   */
  filesPage(
    scope: RunScope,
    page: RecordPage,
  ): Promise<ReadOutcome<ArchivePage>>;
  diffFilePage(
    scope: RunScope,
    path: string,
    page: RecordPage,
  ): Promise<ReadOutcome<{ text: string; more: boolean }>>;
  /** Every attempt of the run, oldest first. */
  attempts(
    scope: RunScope,
  ): Promise<ReadOutcome<SimulationAttemptListResponse>>;
  /**
   * One stored session file of the attempt, by its path under `session/`,
   * to be streamed rather than held: an offloaded tool result has no ceiling.
   */
  sessionFile(scope: RunScope, path: string): Promise<ReadOutcome<StoredText>>;
  /**
   * One stored file of the attempt's browser part, by its path under
   * `browser/` (its video, a screenshot), to be streamed rather than held.
   */
  browserFile(scope: RunScope, path: string): Promise<ReadOutcome<StoredText>>;
}

/** A stored text file's bytes, as storage hands them over. */
export type StoredText = AsyncIterable<Uint8Array>;

/**
 * The caller, the run it asked for in one of its workspaces, and which
 * attempt's record to read: the run's current one unless it names another.
 */
export type RunScope = WorkspaceReader & {
  readonly workspaceId: string;
  readonly runId: string;
  readonly attempt?: number | undefined;
};

export interface SimulationRunReadDependencies {
  readonly database: DatabaseRuntime['db'];
  /** Absent when `SIMULATION_RECORD_ROOT` could not be used at startup. */
  readonly store: BlobStore | undefined;
  readonly storageProfile: string;
  readonly snapshots?: SnapshotReader | undefined;
}

/**
 * The record store could not be built, which startup reported naming the
 * setting. The rows still read; a stored file cannot, so a route that needs
 * one says the records are unavailable -- not that they are missing, because
 * the record may be whole and it is this process that cannot see it.
 */
class SimulationRecordsUnavailableError extends ApplicationError {
  readonly code = 'SIMULATION_RECORDS_UNAVAILABLE';
  readonly statusCode = 503;

  constructor() {
    super('Simulation records cannot be opened right now. Try again later.');
  }
}

class RecordingSummaryEvidenceError extends NonRetriableError {
  override readonly name = 'RecordingSummaryEvidenceError';

  constructor(
    readonly executionId: string,
    reason: string,
  ) {
    super(`Recording summary evidence unavailable: ${reason}`);
  }
}

export function createSimulationRunReadService(
  deps: SimulationRunReadDependencies,
): SimulationRunReadService {
  const profile = storageProfileId(deps.storageProfile);

  async function load(scope: RunScope) {
    // The workspace must still be live in an active organization, as launch
    // requires. A run in a deleted workspace is as unreadable as the
    // workspace, and answers the same 404 as a run that does not exist.
    await accessContextService.requireWorkspace(
      deps.database,
      scope,
      scope.workspaceId,
    );
    const run = await findRunForReading(deps.database, scope);
    if (!run) return undefined;

    // An attempt the caller named, which must exist: asking for attempt 3 of
    // a run that had two is asking for something that is not there.
    if (scope.attempt !== undefined) {
      const named = await findExecutionByAttempt(deps.database, {
        ...scope,
        attempt: scope.attempt,
      });
      return named ? { run, execution: named } : undefined;
    }

    // A run that has never been claimed has no execution, and that is a
    // readable state rather than a missing one.
    const execution =
      run.current_execution_id === null
        ? undefined
        : await findExecutionForReading(deps.database, {
            ...scope,
            executionId: run.current_execution_id,
          });
    return { run, execution };
  }

  function openObject(key: string): Promise<AsyncIterable<Uint8Array>> {
    if (!deps.store) throw new SimulationRecordsUnavailableError();
    return deps.store.read({
      storageProfileId: profile,
      blobKey: blobKey(key),
    });
  }

  async function readObject(key: string): Promise<string> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of await openObject(key)) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  }

  /**
   * A row says a file exists and storage says it does not.
   *
   * It should not happen and it did: a developer machine cleaned `/tmp` and
   * every stored record went with it, leaving rows pointing at nothing. That
   * is a record which is no longer whole, which we state directly --
   * not a 500 telling an operator the service is broken when the service is
   * working and the evidence is gone.
   */
  async function missingObject<T>(
    work: () => Promise<ReadOutcome<T>>,
  ): Promise<ReadOutcome<T>> {
    try {
      return await work();
    } catch (error: unknown) {
      if (error instanceof BlobNotFoundError) {
        return {
          kind: 'no_record',
          reason: MISSING_FROM_STORAGE,
        };
      }
      throw error;
    }
  }

  /**
   * Finds one stored file of a kind. `record_prefix` is deterministic but is
   * deliberately null when nothing was stored, so the artifact rows are what
   * say a file exists -- a prefix alone would name a location holding nothing.
   */
  async function fileOfKind(
    scope: RunScope,
    executionId: string,
    kind: SimulationArtifactKind,
  ): Promise<string | undefined> {
    const artifacts = await findArtifactsForReading(deps.database, {
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      executionId,
    });
    return artifacts.find((one) => one.kind === kind)?.storage_key;
  }

  /**
   * What the browser's logs say it showed and was sent, each log read a
   * line at a time (`browser-part.ts`), and when its video started. A file
   * storage no longer has, or a damaged log, leaves the browser part
   * unavailable and the rest of the journey whole.
   */
  async function readBrowser(keys: BrowserKeys): Promise<JourneyBrowserRecord> {
    try {
      const [pages, inputs, started] = await Promise.all([
        keys.pages === undefined
          ? []
          : openObject(keys.pages).then(readBrowserPages),
        keys.commands === undefined
          ? []
          : openObject(keys.commands).then(readBrowserInputs),
        keys.video === undefined || keys.videoStarted === undefined
          ? undefined
          : readObject(keys.videoStarted),
      ]);
      const startedAtMs = started === undefined ? null : videoStartOf(started);
      return {
        video: keys.video !== undefined,
        videoStartedAtMs: startedAtMs,
        pages,
        inputs,
      };
    } catch (error: unknown) {
      if (error instanceof BlobNotFoundError)
        return { unavailable: MISSING_FROM_STORAGE };
      if (error instanceof BrowserLogDamagedError)
        return { unavailable: BROWSER_LOG_DAMAGED };
      throw error;
    }
  }

  /**
   * The image computes the patch after the agent exits; an attempt that never
   * got there, or ran before patches were recorded, has none.
   */
  function patchKey(scope: RunScope, executionId: string) {
    return fileOfKind(scope, executionId, 'diff');
  }

  /**
   * Where the workspace's MCP servers are, from the vault version the run
   * ran on, for the rows' kinds (`kindOfCall`); undefined for a run with
   * none.
   */
  async function productServersOf(
    scope: RunScope,
    versionId: string | null,
  ): Promise<ProductMcpServerAt | undefined> {
    const reader = deps.snapshots;
    if (reader === undefined || versionId === null) return undefined;
    return productMcpServerAt(await reader.readVaultSnapshot(scope, versionId));
  }

  async function readAttemptJourney(
    scope: Pick<RunScope, 'orgId' | 'workspaceId'>,
    run: RunRow,
    execution: Pick<
      ExecutionRow,
      'id' | 'attempt' | 'record_prefix' | 'record_parts'
    >,
    knownArtifacts?: Awaited<ReturnType<typeof findArtifactsForReading>>,
  ): Promise<ReadOutcome<Journey>> {
    // One read of the attempt's files for the three a journey reads.
    const artifacts =
      knownArtifacts ??
      (await findArtifactsForReading(deps.database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        executionId: execution.id,
      }));
    const { streamKey, networkKey, sessionKeys } = journeyFiles(
      artifacts,
      run.agent_name,
    );
    const browserKeys = browserFiles(artifacts, execution.record_prefix);
    if (streamKey === undefined) {
      return {
        kind: 'no_record',
        reason:
          evidenceOfStored(execution.record_parts)?.note ??
          'no event stream was stored for this attempt',
      };
    }
    const text = (key: string) =>
      missingObject(async () => ({
        kind: 'read' as const,
        value: await readObject(key),
      }));
    // The browser's logs and the vault are read beside the stream, not
    // after it; an attempt with no browser part reads none of its files.
    const reader = deps.snapshots;
    const versionId = run.brand_vault_version_id;
    const scenarioVersionId = run.scenario_version_id;
    const [stream, network, sessions, browser, vault] = await Promise.all([
      text(streamKey),
      networkKey === undefined ? undefined : text(networkKey),
      Promise.all(sessionKeys.map(text)),
      browserKeys === null ? null : readBrowser(browserKeys),
      reader === undefined || versionId === null
        ? null
        : Promise.all([
            reader.readVaultSnapshot(scope, versionId),
            findCompetitorEntityIds(deps.database, {
              orgId: scope.orgId,
              workspaceId: scope.workspaceId,
            }),
            scenarioVersionId === null
              ? null
              : findScenarioCompetitorKey(deps.database, {
                  orgId: scope.orgId,
                  workspaceId: scope.workspaceId,
                  scenarioVersionId,
                }),
          ]).then(
            ([snapshot, competitorIds, scenarioCompetitor]): {
              owners: SiteOwners;
              serverAt: ProductMcpServerAt;
            } => ({
              owners: siteOwnersOf(snapshot, competitorIds, scenarioCompetitor),
              serverAt: productMcpServerAt(snapshot),
            }),
          ),
    ]);
    if (stream.kind !== 'read') return stream;
    if (network !== undefined && network.kind !== 'read') return network;
    const session = new Map<string, SessionWebCall>();
    for (const one of sessions) {
      if (one.kind !== 'read') return one;
      for (const [id, call] of readCodexSessionSearch(one.value)) {
        session.set(id, call);
      }
    }
    const { lines, damaged } = parseStream(stream.value);
    return {
      kind: 'read',
      value: buildJourney({
        attempt: execution.attempt,
        promptText: run.prompt_text,
        rows: renderSession(lines, run.agent_name, {
          productMcpServerAt: vault?.serverAt,
        }),
        damagedLines: damaged,
        session,
        network:
          network === undefined
            ? null
            : {
                rows: readNetworkRecord(network.value).rows,
                recorded: NETWORK_RECORDED,
              },
        owners: vault?.owners ?? null,
        browser,
      }),
    };
  }

  return {
    async results(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      const context = await findResultsContext(deps.database, scope);
      const rows =
        loaded.execution === undefined
          ? []
          : await findAttemptResults(deps.database, {
              ...scope,
              executionId: loaded.execution.id,
            });
      const reader = deps.snapshots;
      const snapshots = new Map(
        await Promise.all(
          reader === undefined
            ? []
            : [
                ...new Set(
                  visibleResultRows(rows)
                    .filter(
                      (row) =>
                        row.subject_product_kind === 'workspace_product' ||
                        row.subject_product_kind === 'competitor' ||
                        row.chosen_product_kind === 'workspace_product' ||
                        row.chosen_product_kind === 'competitor',
                    )
                    .map((row) => row.vault_version_id),
                ),
              ].map(
                async (versionId) =>
                  [
                    versionId,
                    await reader.readVaultSnapshot(scope, versionId),
                  ] as const,
              ),
        ),
      );

      return {
        kind: 'read',
        value: resultsView({
          attempt: loaded.execution?.attempt ?? null,
          rows,
          context,
          snapshots,
        }),
      };
    },

    async header(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      const { run, execution } = loaded;

      const stages = execution
        ? await findStagesForReading(deps.database, {
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            executionId: execution.id,
          })
        : [];
      const files = execution
        ? await findArtifactsForReading(deps.database, {
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            executionId: execution.id,
          })
        : [];
      const [[usage], modelUsageRows] = execution
        ? await Promise.all([
            sumUsageByExecution(deps.database, {
              orgId: scope.orgId,
              workspaceId: scope.workspaceId,
              executionIds: [execution.id],
            }),
            listUsageByModelForExecutions(deps.database, {
              orgId: scope.orgId,
              workspaceId: scope.workspaceId,
              executionIds: [execution.id],
            }),
          ])
        : [[], []];
      const byModel = execution
        ? modelUsageByExecution(modelUsageRows).get(execution.id)
        : undefined;

      return {
        kind: 'read',
        value: composeHeader(
          run,
          execution,
          stages,
          files,
          usageOf(usage, byModel),
        ),
      };
    },

    async logs(scope, page) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const key = await fileOfKind(scope, loaded.execution.id, 'stream');
      if (key === undefined) {
        // A run that never started stays discoverable and says so, rather
        // than being given a fabricated empty transcript.
        return {
          kind: 'no_record',
          reason:
            evidenceOfStored(loaded.execution.record_parts)?.note ??
            'no event stream was stored for this attempt',
        };
      }

      const [text, productMcpServerAt] = await Promise.all([
        missingObject(async () => ({
          kind: 'read' as const,
          value: await readObject(key),
        })),
        productServersOf(scope, loaded.run.brand_vault_version_id),
      ]);
      if (text.kind !== 'read') return text;

      const { lines, damaged } = parseStream(text.value);
      const rows = renderSession(lines, loaded.run.agent_name, {
        productMcpServerAt,
      });
      // Counted over the whole run before any filter or page is applied, so a
      // number never moves as a reader pages or hides a kind.
      const counts = countSession(rows);

      const selected = page.kinds
        ? rows.filter((row) => page.kinds?.includes(row.kind))
        : rows;
      const from = page.fromSeq ?? 0;
      const after = selected.filter((row) => row.seq >= from);
      const { window, next } = pageOf(after, page.limit);

      return {
        kind: 'read',
        value: {
          rows: window,
          counts,
          total: rows.length,
          nextSeq: next?.seq ?? null,
          damagedLines: damaged,
        },
      };
    },

    async liveLog(scope, page) {
      const loaded = await load({ ...scope, attempt: undefined });
      if (!loaded) return { kind: 'not_found' };
      const { run, execution } = loaded;
      const quiet = (state: typeof run): SimulationLiveLog => ({
        status: runStatusOf(state),
        attempt: execution?.attempt ?? null,
        rows: [],
        nextSeq: null,
      });
      if (run.state !== 'running' || execution === undefined) {
        return { kind: 'read', value: quiet(run) };
      }
      if (!deps.store) throw new SimulationRecordsUnavailableError();

      const from = page.fromSeq ?? 0;
      const folder = livePrefixOf(run.id, execution.id).slice(0, -1);
      let text: string;
      try {
        const files = liveFilesToRead(await deps.store.list(blobKey(folder)));
        const texts: string[] = [];
        // A file per minute of output, so the set grows with the run: read in
        // groups, as the runner stores its record, rather than all at once.
        for (let start = 0; start < files.length; start += LIVE_READS_AT_ONCE) {
          texts.push(
            // eslint-disable-next-line no-await-in-loop -- one group at a time is the bound
            ...(await Promise.all(
              files
                .slice(start, start + LIVE_READS_AT_ONCE)
                .map((key) => readObject(key)),
            )),
          );
        }
        text = texts.join('');
      } catch (error: unknown) {
        if (!(error instanceof BlobNotFoundError)) throw error;
        // The runner removes the files once the ending is accepted, so a
        // file gone between the list and the read is a run that has just
        // ended; its log is now its record's.
        const now = await load({ ...scope, attempt: undefined });
        if (now === undefined) return { kind: 'not_found' };
        if (now.run.state === 'running') throw error;
        return { kind: 'read', value: quiet(now.run) };
      }

      const { lines, damaged } = parseStream(text);
      // The runner writes whole envelope lines, cut at the last newline.
      if (damaged.length > 0) {
        throw new InvariantViolationError(
          `the live log of execution ${execution.id} holds a line that is not a record line`,
        );
      }
      // The agent is still writing: a message it is streaming in pieces
      // shows once its last piece is written, so a row never changes.
      const rows = renderSession(lines, run.agent_name, {
        writing: true,
        productMcpServerAt: await productServersOf(
          scope,
          run.brand_vault_version_id,
        ),
      });
      const selected = page.kinds
        ? rows.filter((row) => page.kinds?.includes(row.kind))
        : rows;
      const after = selected.filter((row) => row.seq >= from);
      return {
        kind: 'read',
        value: {
          status: 'running',
          attempt: execution.attempt,
          rows: after.slice(0, page.limit),
          nextSeq: after[page.limit]?.seq ?? null,
        },
      };
    },

    async network(scope, page) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return { kind: 'no_record', reason: NOT_CLAIMED };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const key = await fileOfKind(scope, loaded.execution.id, 'network');
      if (key === undefined) {
        return { kind: 'no_record', reason: NETWORK_NOT_RECORDED };
      }
      const text = await missingObject(async () => ({
        kind: 'read' as const,
        value: await readObject(key),
      }));
      if (text.kind !== 'read') return text;

      const { rows, damaged } = readNetworkRecord(text.value);
      const from = page.fromSeq ?? 0;
      const after = rows.filter((row) => row.seq >= from);
      const next = after[page.limit];
      return {
        kind: 'read',
        value: {
          rows: after.slice(0, page.limit),
          total: rows.length,
          nextSeq: next?.seq ?? null,
          recorded: NETWORK_RECORDED,
          damagedLines: damaged,
        },
      };
    },

    listPendingRecordingSummaries(scope) {
      return listPendingRecordingSummaries(deps.database, scope);
    },

    async summarizeRecording(scope) {
      const [run, execution] = await Promise.all([
        findRunForReading(deps.database, scope),
        findExecutionForReading(deps.database, scope),
      ]);
      if (
        !run ||
        !execution ||
        execution.ended_at === null ||
        execution.recording_summary !== null
      )
        return false;

      const artifacts = await findArtifactsForReading(deps.database, scope);
      const hasVideo =
        browserFiles(artifacts, execution.record_prefix)?.video !== undefined;
      let summary: StoredRecordingSummary = { status: 'not_applicable' };
      // A sealed attempt without a stream artifact cannot build a Journey.
      if (
        hasVideo &&
        artifacts.some((artifact) => artifact.kind === 'stream')
      ) {
        const journey = await readAttemptJourney(
          scope,
          run,
          execution,
          artifacts,
        );
        if (journey.kind !== 'read') {
          throw new RecordingSummaryEvidenceError(
            scope.executionId,
            'reason' in journey ? journey.reason : journey.kind,
          );
        }
        if (
          journey.value.browser === null ||
          'unavailable' in journey.value.browser
        ) {
          throw new RecordingSummaryEvidenceError(
            scope.executionId,
            'Browser evidence unavailable',
          );
        }
        summary = { status: 'ready', ...buildRecordingSummary(journey.value) };
      }
      return writeRecordingSummary(deps.database, { ...scope, summary });
    },

    async journey(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      const { run, execution } = loaded;
      if (!execution) return { kind: 'no_record', reason: NOT_CLAIMED };
      if (execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      return readAttemptJourney(scope, run, execution);
    },

    async stderr(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const key = await fileOfKind(scope, loaded.execution.id, 'stderr');
      if (key === undefined) {
        return {
          kind: 'no_record',
          reason: 'no error output was stored for this attempt',
        };
      }
      return await missingObject(async () => ({
        kind: 'read' as const,
        value: await openObject(key),
      }));
    },

    async files(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const key = await fileOfKind(scope, loaded.execution.id, 'workspace');
      if (key === undefined) {
        return {
          kind: 'no_record',
          reason:
            evidenceOfStored(loaded.execution.record_parts)?.note ??
            'no workspace archive was stored for this attempt',
        };
      }

      return await missingObject(async () => {
        const contents = await readArchiveContents({
          body: await openObject(key),
          // The run's own frozen input decides whether a baseline exists, not
          // anything the archive contains.
          hadRepository: loaded.run.repository_url !== null,
        });
        return {
          kind: 'read' as const,
          value: { ...contents, fileCount: contents.files.length },
        };
      });
    },

    async filesPage(scope, page) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) return { kind: 'no_record', reason: NOT_CLAIMED };
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }
      const key = await fileOfKind(scope, loaded.execution.id, 'workspace');
      if (key === undefined) {
        return {
          kind: 'no_record',
          reason:
            evidenceOfStored(loaded.execution.record_parts)?.note ??
            'no workspace archive was stored for this attempt',
        };
      }
      return await missingObject(async () => ({
        kind: 'read' as const,
        value: await readArchivePage({
          body: await openObject(key),
          hadRepository: loaded.run.repository_url !== null,
          ...page,
        }),
      }));
    },

    async diffFilePage(scope, path, page) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) return { kind: 'no_record', reason: NOT_CLAIMED };
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }
      const key = await patchKey(scope, loaded.execution.id);
      if (key === undefined) return { kind: 'no_record', reason: NO_PATCH };
      return await missingObject(async () => {
        const read = await readPatchFilePage(await openObject(key), path, page);
        return read === undefined
          ? {
              kind: 'no_record' as const,
              reason: `this attempt's patch does not change ${path}`,
            }
          : { kind: 'read' as const, value: read };
      });
    },

    async archive(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const artifacts = await findArtifactsForReading(deps.database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        executionId: loaded.execution.id,
      });
      const stored = artifacts.find((one) => one.kind === 'workspace');
      if (!stored) {
        return {
          kind: 'no_record',
          reason: 'no workspace archive was stored for this attempt',
        };
      }

      return await missingObject(async () => ({
        kind: 'read' as const,
        value: {
          body: await openObject(stored.storage_key),
          byteCount: stored.byte_count.toString(),
          sha256: stored.sha256,
          // Named for the run rather than the execution: it is what a person
          // downloading it is looking at.
          filename: `simulation-${scope.runId}-workspace.tar`,
        },
      }));
    },

    async diff(scope) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const key = await patchKey(scope, loaded.execution.id);
      if (key === undefined) return { kind: 'no_record', reason: NO_PATCH };
      return await missingObject(async () => ({
        kind: 'read' as const,
        value: await listPatchFiles(await openObject(key)),
      }));
    },

    async diffFile(scope, path) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      const key = await patchKey(scope, loaded.execution.id);
      if (key === undefined) return { kind: 'no_record', reason: NO_PATCH };
      return await missingObject(async () => {
        const patch = await readPatchFile(await openObject(key), path);
        return patch === undefined
          ? {
              kind: 'no_record' as const,
              reason: `this attempt's patch does not change ${path}`,
            }
          : { kind: 'read' as const, value: patch };
      });
    },

    async attempts(scope) {
      await accessContextService.requireWorkspace(
        deps.database,
        scope,
        scope.workspaceId,
      );
      const run = await findRunForReading(deps.database, scope);
      if (!run) return { kind: 'not_found' };

      const executions = await listExecutionsForRun(deps.database, scope);
      const executionIds = executions.map((one) => one.id);
      const [stages, usage, modelUsageRows] =
        executions.length === 0
          ? [[], [], []]
          : await Promise.all([
              findStagesForExecutions(deps.database, {
                orgId: scope.orgId,
                workspaceId: scope.workspaceId,
                executionIds,
              }),
              sumUsageByExecution(deps.database, {
                orgId: scope.orgId,
                workspaceId: scope.workspaceId,
                executionIds,
              }),
              listUsageByModelForExecutions(deps.database, {
                orgId: scope.orgId,
                workspaceId: scope.workspaceId,
                executionIds,
              }),
            ]);
      const usageOfAttempt = usageByExecution(usage);
      const modelUsageOfAttempt = modelUsageByExecution(modelUsageRows);
      return {
        kind: 'read',
        value: {
          attempts: executions.map((one) => ({
            attempt: one.attempt,
            startedAt: one.started_at.toISOString(),
            endedAt: one.ended_at?.toISOString() ?? null,
            ending: one.ending,
            cause: one.ending_cause,
            repositoryCommit: one.repository_commit,
            usage: usageOf(
              usageOfAttempt.get(one.id),
              modelUsageOfAttempt.get(one.id),
            ),
            // As in the header: until an attempt ends there is no finding
            // about its record, only the claim's placeholder.
            evidence: evidenceOfStored(one.record_parts),
            stages: stages
              .filter((stage) => stage.execution_id === one.id)
              .map((stage) => ({
                stage: stage.stage,
                enteredAt: stage.entered_at.toISOString(),
              })),
          })),
        },
      };
    },

    async sessionFile(scope, path) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return {
          kind: 'no_record',
          reason: NOT_CLAIMED,
        };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      // Found only through the row the runner reported for it: a path is
      // never turned into a storage key on its own, so nothing outside this
      // attempt's session files can be named. An attempt that stored nothing
      // has no prefix and no rows.
      const prefix = loaded.execution.record_prefix;
      const artifacts = await findArtifactsForReading(deps.database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        executionId: loaded.execution.id,
      });
      const stored =
        prefix === null
          ? undefined
          : artifacts.find(
              (one) =>
                one.kind === 'session' &&
                one.storage_key === `${prefix}session/${path}`,
            );
      if (!stored) {
        return {
          kind: 'no_record',
          reason: `this attempt stored no session file ${path}`,
        };
      }
      return await missingObject(async () => ({
        kind: 'read' as const,
        value: await openObject(stored.storage_key),
      }));
    },

    async browserFile(scope, path) {
      const loaded = await load(scope);
      if (!loaded) return { kind: 'not_found' };
      if (!loaded.execution) {
        return { kind: 'no_record', reason: NOT_CLAIMED };
      }
      if (loaded.execution.ended_at === null) {
        return { kind: 'no_record', reason: STILL_RUNNING };
      }

      // As a session file is found: only through the row the runner
      // reported for it, so no path names anything outside this attempt's
      // browser part.
      const prefix = loaded.execution.record_prefix;
      const artifacts = await findArtifactsForReading(deps.database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        executionId: loaded.execution.id,
      });
      const stored =
        prefix === null
          ? undefined
          : artifacts.find(
              (one) =>
                one.kind === 'browser' &&
                one.storage_key === `${prefix}browser/${path}`,
            );
      if (!stored) {
        return {
          kind: 'no_record',
          reason: 'This attempt’s browser recorded no such file.',
        };
      }
      return await missingObject(async () => ({
        kind: 'read' as const,
        value: await openObject(stored.storage_key),
      }));
    },
  };
}

/** The browser part's files a journey reads, by their storage keys. */
interface BrowserKeys {
  readonly pages: string | undefined;
  readonly commands: string | undefined;
  readonly video: string | undefined;
  readonly videoStarted: string | undefined;
}

/**
 * The attempt's browser files a journey reads; null for an attempt that
 * stored no browser part, whose journey has no browser.
 */
function browserFiles(
  artifacts: readonly ArtifactRow[],
  prefix: string | null,
): BrowserKeys | null {
  const browser = artifacts.filter((one) => one.kind === 'browser');
  if (prefix === null || browser.length === 0) return null;
  const key = (path: string) =>
    browser.find((one) => one.storage_key === `${prefix}browser/${path}`)
      ?.storage_key;
  return {
    pages: key('pages.jsonl'),
    commands: key('cdp-commands.jsonl'),
    video: key('video.mp4'),
    videoStarted: key('video-started.txt'),
  };
}

/**
 * The attempt's files a journey reads: its stream, its network record, and
 * for Codex, which keeps its web results out of its stream, its session file.
 */
function journeyFiles(artifacts: readonly ArtifactRow[], agent: string) {
  return {
    streamKey: artifacts.find((one) => one.kind === 'stream')?.storage_key,
    networkKey: artifacts.find((one) => one.kind === 'network')?.storage_key,
    sessionKeys:
      agent === 'codex'
        ? artifacts
            .filter(
              (one) =>
                one.kind === 'session' && CODEX_ROLLOUT.test(one.storage_key),
            )
            .map((one) => one.storage_key)
        : [],
  };
}

type RunRow = NonNullable<Awaited<ReturnType<typeof findRunForReading>>>;
type ExecutionRow = NonNullable<
  Awaited<ReturnType<typeof findExecutionForReading>>
>;
type StageRow = Awaited<ReturnType<typeof findStagesForReading>>[number];
type ArtifactRow = Awaited<ReturnType<typeof findArtifactsForReading>>[number];

/**
 * The header, assembled. One mapping and no decisions, kept out of the method
 * that does the reading so each is legible on its own.
 *
 * Every `execution?.` here is the same fact: a run that has not been claimed
 * has no attempt, so what an attempt would have recorded is absent rather than
 * defaulted. A zero would be a claim about a run nobody has worked on.
 */
function composeHeader(
  run: RunRow,
  execution: ExecutionRow | undefined,
  stages: readonly StageRow[],
  files: readonly ArtifactRow[],
  usage: SimulationRunHeader['usage'],
): SimulationRunHeader {
  return {
    runId: run.id,
    agentModelId: run.agent_model_id,
    scenarioId: run.scenario_id,
    promptText: run.prompt_text,
    agent: run.agent_name,
    agentImageDigest: run.agent_image_digest,
    agentReportedVersion: execution?.agent_reported_version ?? null,
    testSide: run.test_side,
    provider: run.provider,
    model: run.model,
    repository:
      run.repository_url !== null && run.repository_revision !== null
        ? {
            url: run.repository_url,
            revision: run.repository_revision,
            // Frozen at launch: every attempt starts from it.
            commit: run.repository_commit,
          }
        : null,
    timeBudgetSeconds: run.time_budget_seconds,
    execution: executionOf(run, execution, stages),
    evidence: evidenceOf(execution, files),
    evaluation: {
      state: 'not_available',
      reason: 'Read Results for the selected attempt’s judgments and evidence.',
    },
    usage,
    createdAt: run.created_at.toISOString(),
  };
}

/** How the run went: the run's own ending, and how far its attempt got. */
function executionOf(
  run: RunRow,
  execution: ExecutionRow | undefined,
  stages: readonly StageRow[],
): SimulationRunHeader['execution'] {
  return {
    state: run.state,
    ending: run.ending,
    cause: run.ending_cause,
    endedAt: run.ended_at?.toISOString() ?? null,
    attempt: execution?.attempt ?? null,
    startedAt: execution?.started_at.toISOString() ?? null,
    stages: stages.map((one) => ({
      stage: one.stage,
      enteredAt: one.entered_at.toISOString(),
    })),
  };
}

/**
 * Whether the record says everything that happened, and what exists of it.
 * Reported apart from the ending: a recording problem is never an agent
 * failure and never changes how a run ended.
 */
function evidenceOf(
  execution: ExecutionRow | undefined,
  files: readonly ArtifactRow[],
): SimulationRunHeader['evidence'] {
  // Until the attempt ends there is no finding about its record.
  if (execution?.ended_at === null) return null;
  const evidence =
    execution === undefined ? null : evidenceOfStored(execution.record_parts);
  return {
    complete: evidence?.complete ?? null,
    note: evidence?.note ?? null,
    files: files.map((one) => ({
      kind: one.kind,
      storageKey: one.storage_key,
      byteCount: one.byte_count.toString(),
      sha256: one.sha256,
    })),
  };
}

/**
 * The stored envelope back into lines. This is a boundary -- the bytes come
 * from storage, not from this process -- so the envelope is checked and the
 * event inside it is not: the event is whatever the agent emitted, and
 * narrowing it here would be this file claiming knowledge the renderer owns.
 *
 * A trailing partial line is tolerated rather than fatal. A container killed
 * mid-write can leave one, which was observed once and is not a reason to
 * refuse the whole record. Only the last line can be one, being the only line
 * with no newline after it. Any other line that is not an envelope is damage:
 * it is not dropped in silence, its line number is returned for the read to
 * report, and every line that does read still renders.
 */
export function parseStream(text: string | readonly string[]): {
  lines: StoredLine[];
  damaged: number[];
} {
  const lines: StoredLine[] = [];
  const damaged: number[] = [];
  const stored = typeof text === 'string' ? text.split('\n') : text;
  for (const [index, line] of stored.entries()) {
    if (line.length === 0) continue;
    try {
      // Valid JSON is not necessarily an object: `null` is a line too.
      const parsed = JSON.parse(line) as {
        seq?: unknown;
        t?: unknown;
        event?: unknown;
        raw?: unknown;
      } | null;
      if (
        parsed !== null &&
        typeof parsed.seq === 'number' &&
        typeof parsed.t === 'string'
      ) {
        lines.push({
          seq: parsed.seq,
          at: parsed.t,
          event: parsed.event,
          ...(typeof parsed.raw === 'string' ? { raw: parsed.raw } : {}),
        });
        continue;
      }
    } catch (error) {
      // Not JSON at all. The envelope is ours and we always write it, so a
      // line that will not parse is a write cut short rather than content.
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (index < stored.length - 1) damaged.push(index + 1);
  }
  return { lines, damaged };
}

/**
 * A page of rows from `rows`, at least `limit` long when there are that
 * many. A page never ends between rows of one step, or the next page,
 * starting at that number, would repeat the step's line.
 */
function pageOf<Row extends { readonly seq: number }>(
  rows: readonly Row[],
  limit: number,
): { window: Row[]; next: Row | undefined } {
  let end = Math.min(limit, rows.length);
  while (
    end > 0 &&
    end < rows.length &&
    rows[end]?.seq === rows[end - 1]?.seq
  ) {
    end += 1;
  }
  return { window: rows.slice(0, end), next: rows[end] };
}
