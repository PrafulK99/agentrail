import type {
  AttemptRecorderInput,
  attemptAgentReportSchemas,
  BrandAttemptKind,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import type { z } from 'zod';

import type { SimulationInbox } from '../../../ports/simulation-inbox.js';
import type { SnapshotReader } from '../snapshot-reader.js';
import type { AttemptRequested } from './attempt-events.js';
import type { AttemptRow } from './attempt-repository.js';
import { exploreKind } from './explore-task.js';
import { gettingInKind } from './getting-in-task.js';
import { jobKind, type JobReads } from './job-task.js';
import { keysKind } from './keys-task.js';

/**
 * What the agent of one attempt is given, built by the piece that owns the
 * attempt's kind. It names
 * no model: the row keeps its role's route, and the start step turns that
 * into the model and its host. Built inside the start step and never
 * returned from it, because a step's return value is stored by Inngest and
 * `secrets` and `environment` hold secrets.
 */
export type AttemptTask = Pick<
  AttemptRecorderInput,
  | 'prompt'
  | 'maxTurns'
  | 'browser'
  | 'productHosts'
  | 'surfaceHosts'
  | 'docsPaths'
  | 'tools'
  | 'secrets'
  | 'browserState'
  | 'stateSurfaceEntityId'
  | 'saveBrowserState'
  | 'environment'
  | 'mcpServers'
  | 'mailWaitMs'
  | 'outcomeFiles'
>;

/** The agent's part of the report for kind `K`, as defines it. */
export type AttemptAgentReport<K extends BrandAttemptKind> = z.infer<
  (typeof attemptAgentReportSchemas)[K]
>;

/** One kind's entry: its budget, its task, and its own check of a report. */
export interface AttemptKindEntry<K extends BrandAttemptKind> {
  /**
   * The agent's time budget. On the entry, not the task, so the overdue rule
   * in `open` reads it without building a task.
   */
  readonly timeBudgetMs: number;
  /** Fields whose words must be in their cited event's text. */
  readonly literalFields: AttemptRecorderInput['literalFields'];
  /**
   * The report's steps must be in the order taken (a job's), as the sandbox
   * and the API's own run of the same check read it; absent for any order.
   */
  readonly stepsInOrder?: true;
  /**
   * The files an outcome may cite on this row's surface, as its task hands
   * them to the sandbox, for the API's own run of the same check; absent for
   * any. Holds no secret.
   */
  outcomeFilesOf?(row: AttemptRow): AttemptRecorderInput['outcomeFiles'];
  /**
   * `request` is the invoke that asked for the attempt, when there was one
   * (the validation command has none); getting in reads its reason.
   */
  build(row: AttemptRow, request?: AttemptRequested): Promise<AttemptTask>;
  /**
   * The product's hosts the attempt's events must be on. Holds no secret, so
   * the report route can read it again when it checks the report.
   */
  productHostsOf(row: AttemptRow): Promise<readonly string[]>;
  /**
   * The kind's own rule over an accepted report, inside the transaction that
   * ends the row: a failure cause ("said done and saved no login"), or null.
   */
  checkReport?(
    row: AttemptRow,
    report: AttemptAgentReport<K>,
    tx: DatabaseExecutor,
    /**
     * What the recorder's part of the report says beside the agent's, the
     * record's page and network logs, and the product's hosts.
     */
    recorded: {
      readonly mailUnreadable: boolean;
      readonly pages: string;
      readonly network: string;
      /** `productHostsOf`, read before the transaction. */
      readonly productHosts: readonly string[];
    },
  ): Promise<string | null>;
}

export type AttemptKinds = {
  readonly [K in BrandAttemptKind]?: AttemptKindEntry<K>;
};

/**
 * The kinds the product runs, each built once from what its task builder
 * reads.
 */
export function attemptKinds(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Decrypts stored logins and browser states. */
  readonly tokenKey: Buffer;
  readonly inbox: SimulationInbox | undefined;
  /**
   * The published record's reader; absent where readiness is not set, and
   * then no explore or job attempt can be built, so neither is registered.
   */
  readonly snapshots: SnapshotReader | undefined;
  /** 's `jobWordsOf` over the record, the one way a job gets its words. */
  readonly jobWords: (snapshots: SnapshotReader) => JobReads['words'];
}): AttemptKinds {
  const { snapshots } = deps;
  return {
    getting_in: gettingInKind(deps),
    keys: keysKind(deps),
    ...(snapshots === undefined
      ? {}
      : {
          explore: exploreKind({ ...deps, snapshots }),
          job: jobKind({ ...deps, snapshots, words: deps.jobWords(snapshots) }),
        }),
  };
}
