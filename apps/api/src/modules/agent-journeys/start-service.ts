import type { AgentJourneyStart, AgentJourneyTask } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import { AGENT_JOURNEY_WAITING, type AgentJourneyPublisher } from './events.js';
import {
  endFailed,
  endLongWaiting,
  findActiveJourney,
  insertWaitingJourneys,
  listCompaniesWithNoShownJourney,
  listTopRankedCompanies,
  listWaitingJourneys,
  lockListedCompanyByDomain,
} from './repository.js';
import { FEATURED_TASK, JOURNEY_AGENT } from './tasks.js';

/**
 * How journeys start (decided 2026-10-12): the waiting row is written in the
 * transaction of whatever asked for it, and the start event is sent after
 * that commits. A send that fails ends those journeys failed, in its own
 * words, and reaches the caller.
 */

/** The cause a journey ends with when its start event could not be sent. */
const NOT_ANNOUNCED = 'The journey could not be started.';

/** The cause a journey ends with when its start was never acted on. */
const NEVER_STARTED = 'The journey never started.';

/**
 * How long a journey may wait before the hourly job ends it: the job's own
 * hour (decided 2026-10-12), long past any start that is merely slow.
 */
const LONGEST_WAIT_MS = 60 * 60 * 1000;

/**
 * The leaderboard's ranks whose companies get the featured journey each
 * month.
 */
const MONTHLY_RANKS = 100;

/**
 * The featured journey beside a visitor's scan of a site, and
 * beside any other scan of a company with none to show; and the hourly job's
 * sweep: what the scans' writers call, in their transaction and then after it.
 */
export interface ScanJourneys {
  /** A waiting featured journey per company, beside its new scan. */
  queue(
    tx: DatabaseExecutor,
    input: {
      readonly companyIds: readonly string[];
      readonly trigger: 'visitor_scan';
      readonly now: Date;
    },
  ): Promise<string[]>;
  /**
   * A waiting featured journey beside a scheduled scan or an operator's
   * rescan, for each of these companies with no featured journey anyone may
   * see (decided 2026-11-03): so every company on the board gets one, while a
   * company that has one starts no other on each weekly scan.
   */
  queueIfNoneShown(
    tx: DatabaseExecutor,
    input: {
      readonly companyIds: readonly string[];
      readonly trigger: 'scheduled' | 'operator_rescan';
      readonly now: Date;
    },
  ): Promise<string[]>;
  /** After the commit: starts them. A send that fails ends them failed. */
  announce(journeyIds: readonly string[]): Promise<void>;
  /**
   * After the commit, for a caller whose retry sends them again: starts
   * them, and a send that fails leaves them waiting -- for that retry, or
   * else the hourly sweep. A journey sent twice starts once.
   */
  send(journeyIds: readonly string[]): Promise<void>;
  /**
   * The hourly job's sweep: ends failed every journey still waiting an hour
   * after it was written. How many it ended.
   */
  endLongWaiting(now: Date): Promise<number>;
}

type StartOutcome =
  | { readonly kind: 'done'; readonly value: AgentJourneyStart }
  /** No listed company has this domain. */
  | { readonly kind: 'not_found' };

/** A visitor's choice of task on a company's page. */
export interface JourneyStartService extends ScanJourneys {
  /**
   * The task's journey already waiting or running on the company, joined at
   * no cost to the visitor; or a new one, for which `spendStart` takes one
   * of the visitor's daily starts first (and throws when they are used). The
   * company's row is locked throughout, so two visitors asking at once take
   * turns: the second joins the first's journey and spends nothing.
   */
  start(
    domain: string,
    task: AgentJourneyTask,
    spendStart: () => Promise<void>,
  ): Promise<StartOutcome>;
  /**
   * The monthly job's: the featured journey of every company the
   * leaderboard ranks in its top 100, written in one transaction and started
   * after it. A company whose featured journey is already waiting or running
   * keeps that one; one of this job's still waiting is sent again. How many
   * it sent.
   */
  startMonthly(): Promise<number>;
}

export function createJourneyStartService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly publisher: AgentJourneyPublisher;
  readonly now?: () => Date;
}): JourneyStartService {
  const now = deps.now ?? (() => new Date());

  async function send(journeyIds: readonly string[]): Promise<void> {
    if (journeyIds.length === 0) return;
    await deps.publisher.publish(
      journeyIds.map((journeyId) => ({
        name: AGENT_JOURNEY_WAITING,
        data: { schemaVersion: 1 as const, journeyId },
      })),
    );
  }

  async function announce(journeyIds: readonly string[]): Promise<void> {
    try {
      await send(journeyIds);
    } catch (error) {
      await endFailed(deps.database, {
        journeyIds,
        cause: NOT_ANNOUNCED,
        now: now(),
      });
      throw error;
    }
  }

  async function running(
    executor: DatabaseExecutor,
    companyId: string,
    task: AgentJourneyTask,
  ): Promise<AgentJourneyStart | undefined> {
    const active = await findActiveJourney(executor, { companyId, task });
    return active
      ? { started: false, journey: { id: active.id, state: active.state } }
      : undefined;
  }

  return {
    queue: (tx, input) =>
      insertWaitingJourneys(tx, {
        ...input,
        task: FEATURED_TASK,
        model: JOURNEY_AGENT.model,
      }),

    async queueIfNoneShown(tx, input) {
      const companyIds = await listCompaniesWithNoShownJourney(tx, {
        companyIds: input.companyIds,
        task: FEATURED_TASK,
      });
      return insertWaitingJourneys(tx, {
        ...input,
        companyIds,
        task: FEATURED_TASK,
        model: JOURNEY_AGENT.model,
      });
    },

    async startMonthly() {
      const at = now();
      const journeyIds = await deps.database
        .transaction()
        .execute(async (tx) => {
          const companyIds = await listTopRankedCompanies(tx, {
            ranks: MONTHLY_RANKS,
          });
          const month = {
            companyIds,
            task: FEATURED_TASK,
            trigger: 'scheduled' as const,
          };
          await insertWaitingJourneys(tx, {
            ...month,
            model: JOURNEY_AGENT.model,
            now: at,
          });
          // Every one still waiting, not only those written now: an attempt
          // that stopped between its commit and its send (a deploy) left its
          // journeys waiting, and its retry writes none of them again. Sent
          // twice, a journey still starts once: the run claims it.
          return listWaitingJourneys(tx, month);
        });
      await announce(journeyIds);
      return journeyIds.length;
    },

    announce,

    send,

    endLongWaiting: (at) =>
      endLongWaiting(deps.database, {
        before: new Date(at.getTime() - LONGEST_WAIT_MS),
        cause: NEVER_STARTED,
        now: at,
      }),

    async start(domain, task, spendStart) {
      const asked = await deps.database.transaction().execute(async (tx) => {
        // Locked, so a removal cannot slip in between, and two starts on
        // this company take turns.
        const company = await lockListedCompanyByDomain(tx, domain);
        if (!company) {
          // A refused start counts, as a refused scan does.
          await spendStart();
          return undefined;
        }
        const active = await running(tx, company.id, task);
        if (active) return active;
        // The visitor's limit is kept in this process's memory: no network
        // call runs inside the transaction.
        await spendStart();
        const insert = async () => {
          const [journeyId] = await insertWaitingJourneys(tx, {
            companyIds: [company.id],
            task,
            trigger: 'visitor_task',
            model: JOURNEY_AGENT.model,
            now: now(),
          });
          return journeyId === undefined
            ? undefined
            : {
                started: true,
                journey: { id: journeyId, state: 'waiting' as const },
              };
        };
        const first = await insert();
        if (first) return first;
        // The one-active index refused it: join the journey it met, or, if
        // that ended between the insert and the read, take its place.
        const joined = await running(tx, company.id, task);
        if (joined) return joined;
        const second = await insert();
        if (second) return second;
        throw new InvariantViolationError(
          `a journey on ${domain} conflicted twice with none active`,
        );
      });
      if (!asked) return { kind: 'not_found' };
      if (asked.started) await announce([asked.journey.id]);
      return { kind: 'done', value: asked };
    },
  };
}
