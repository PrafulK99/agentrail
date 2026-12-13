import { databaseHooks } from '../../ports/database-hooks.js';
import { ConfigurationError } from '../../errors/index.js';
import type {
  AgentJourneyTask,
  AGENT_JOURNEY_ENDINGS,
  AGENT_JOURNEY_TRIGGERS,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
type AgentJourneyEnding = (typeof AGENT_JOURNEY_ENDINGS)[number];
type AgentJourneyTrigger = (typeof AGENT_JOURNEY_TRIGGERS)[number];
export interface JourneyRow {
  id: string;
  company_id: string;
  task: AgentJourneyTask;
  trigger: AgentJourneyTrigger;
  state: 'ended' | 'running' | 'waiting';
  ending: AgentJourneyEnding | null;
  prompt: string | null;
  created_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
}
export type JourneyWithCompany = JourneyRow & {
  readonly company_domain: string;
};
export interface PublicJourneys {
  listTopRankedCompanies(
    executor: DatabaseExecutor,
    input: {
      readonly ranks: number;
    },
  ): Promise<string[]>;
  insertWaitingJourneys(
    executor: DatabaseExecutor,
    input: {
      readonly companyIds: readonly string[];
      readonly task: AgentJourneyTask;
      readonly trigger: AgentJourneyTrigger;
      readonly model: string;
      readonly now: Date;
    },
  ): Promise<string[]>;
  listCompaniesWithNoShownJourney(
    executor: DatabaseExecutor,
    input: {
      readonly companyIds: readonly string[];
      readonly task: AgentJourneyTask;
    },
  ): Promise<string[]>;
  listWaitingJourneys(
    executor: DatabaseExecutor,
    input: {
      readonly companyIds: readonly string[];
      readonly task: AgentJourneyTask;
      readonly trigger: AgentJourneyTrigger;
    },
  ): Promise<string[]>;
  findActiveJourney(
    executor: DatabaseExecutor,
    input: {
      readonly companyId: string;
      readonly task: AgentJourneyTask;
    },
  ): Promise<JourneyRow | undefined>;
  lockWaitingJourney(
    executor: DatabaseExecutor,
    journeyId: string,
  ): Promise<
    | {
        readonly task: AgentJourneyTask;
        readonly company: {
          readonly name: string;
          readonly domain: string;
          readonly removed: boolean;
        };
      }
    | undefined
  >;
  markRunning(
    executor: DatabaseExecutor,
    input: {
      readonly journeyId: string;
      readonly prompt: string;
      readonly now: Date;
    },
  ): Promise<void>;
  endJourney(
    executor: DatabaseExecutor,
    input: {
      readonly journeyId: string;
      readonly ending: AgentJourneyEnding;
      readonly cause: string | null;
      readonly agentVersion: string | null;
      readonly costUsd: number | null;
      readonly now: Date;
    },
  ): Promise<boolean>;
  endFailed(
    executor: DatabaseExecutor,
    input: {
      readonly journeyIds: readonly string[];
      readonly cause: string;
      readonly now: Date;
    },
  ): Promise<void>;
  endLongWaiting(
    executor: DatabaseExecutor,
    input: {
      readonly before: Date;
      readonly cause: string;
      readonly now: Date;
    },
  ): Promise<number>;
  findJourneyState(
    executor: DatabaseExecutor,
    journeyId: string,
  ): Promise<
    | {
        readonly state: JourneyRow['state'];
        readonly domain: string;
      }
    | undefined
  >;

  findShownJourney(
    executor: DatabaseExecutor,
    journeyId: string,
  ): Promise<JourneyWithCompany | undefined>;
  listShownJourneys(
    executor: DatabaseExecutor,
    companyId: string,
  ): Promise<JourneyRow[]>;
  lockListedCompanyByDomain(
    executor: DatabaseExecutor,
    domain: string,
  ): Promise<
    | {
        readonly id: string;
      }
    | undefined
  >;
  findListedCompanyByDomain(
    executor: DatabaseExecutor,
    domain: string,
  ): Promise<
    | {
        readonly id: string;
      }
    | undefined
  >;
}
function required(executor: DatabaseExecutor): PublicJourneys {
  const repo = databaseHooks(executor)?.publicJourneys;
  if (!repo)
    throw new ConfigurationError('The public repository is not registered');
  return repo;
}
export const listTopRankedCompanies: PublicJourneys['listTopRankedCompanies'] =
  (executor, ...args) =>
    databaseHooks(executor)?.publicJourneys.listTopRankedCompanies(
      executor,
      ...args,
    ) ?? Promise.resolve([]);
export const insertWaitingJourneys: PublicJourneys['insertWaitingJourneys'] = (
  executor,
  ...args
) => required(executor).insertWaitingJourneys(executor, ...args);
export const listCompaniesWithNoShownJourney: PublicJourneys['listCompaniesWithNoShownJourney'] =
  (executor, ...args) =>
    required(executor).listCompaniesWithNoShownJourney(executor, ...args);
export const listWaitingJourneys: PublicJourneys['listWaitingJourneys'] = (
  executor,
  ...args
) => required(executor).listWaitingJourneys(executor, ...args);
export const findActiveJourney: PublicJourneys['findActiveJourney'] = (
  executor,
  ...args
) => required(executor).findActiveJourney(executor, ...args);
export const lockWaitingJourney: PublicJourneys['lockWaitingJourney'] = (
  executor,
  ...args
) => required(executor).lockWaitingJourney(executor, ...args);
export const markRunning: PublicJourneys['markRunning'] = (executor, ...args) =>
  required(executor).markRunning(executor, ...args);
export const endJourney: PublicJourneys['endJourney'] = (executor, ...args) =>
  required(executor).endJourney(executor, ...args);
export const endFailed: PublicJourneys['endFailed'] = (executor, ...args) =>
  required(executor).endFailed(executor, ...args);
export const endLongWaiting: PublicJourneys['endLongWaiting'] = (
  executor,
  ...args
) =>
  databaseHooks(executor)?.publicJourneys.endLongWaiting(executor, ...args) ??
  Promise.resolve(0);
export const findJourneyState: PublicJourneys['findJourneyState'] = (
  executor,
  ...args
) => required(executor).findJourneyState(executor, ...args);
export const findShownJourney: PublicJourneys['findShownJourney'] = (
  executor,
  ...args
) => required(executor).findShownJourney(executor, ...args);
export const listShownJourneys: PublicJourneys['listShownJourneys'] = (
  executor,
  ...args
) => required(executor).listShownJourneys(executor, ...args);
export const lockListedCompanyByDomain: PublicJourneys['lockListedCompanyByDomain'] =
  (executor, ...args) =>
    required(executor).lockListedCompanyByDomain(executor, ...args);
export const findListedCompanyByDomain: PublicJourneys['findListedCompanyByDomain'] =
  (executor, ...args) =>
    required(executor).findListedCompanyByDomain(executor, ...args);
