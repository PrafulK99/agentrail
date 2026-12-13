import type {
  JourneySourceKind,
  SdkSetupAttemptView,
  SdkSetupPlanView,
  SdkSetupServiceView,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import type {
  OrderStep,
  PlanInput,
  PlannedService,
  SetupPlan,
} from './domain/planner.js';
import { planSetup } from './domain/planner.js';
import type { listLatestAttempts } from './attempt-repository.js';
import {
  listLiveSources,
  listPlanRepositories,
  listServices,
  type Scope,
} from './repository.js';

type RepositoryRow = Awaited<ReturnType<typeof listPlanRepositories>>[number];
type ServiceRow = Awaited<ReturnType<typeof listServices>>[number];
type SourceRow = Awaited<ReturnType<typeof listLiveSources>>[number];
type AttemptRow = Awaited<ReturnType<typeof listLatestAttempts>>[number];

/** What the page shows of the plan's attempts. */
export interface PlanAttempts {
  /** Each repository's latest attempt; a repository never started has none. */
  readonly latest: readonly AttemptRow[];
  readonly cloudAttemptsLeftToday: number;
}

export function attemptViewOf(attempt: AttemptRow): SdkSetupAttemptView {
  return {
    id: attempt.id,
    attemptNumber: attempt.attempt_number,
    mode: attempt.mode,
    status: attempt.status,
    failure: attempt.failure,
    failureSentence: attempt.failure_sentence,
    // All four pull request fields or none (`sdk_setup_attempts_pull_request_check`).
    pullRequest:
      attempt.pr_number === null ||
      attempt.pr_url === null ||
      attempt.pr_state === null
        ? null
        : {
            number: attempt.pr_number,
            url: attempt.pr_url,
            state: attempt.pr_state,
          },
  };
}

/** A plan's rows, as the page and a start read them. */
export interface PlanRows {
  readonly repositories: readonly RepositoryRow[];
  readonly services: readonly ServiceRow[];
  readonly sources: readonly SourceRow[];
}

/**
 * The plan's repositories still in it, their services and the workspace's
 * live sources: everything the planner reads. Pass a transaction
 * that locked the plan's repositories to plan from what it locked.
 */
export async function readPlanRows(
  executor: DatabaseExecutor,
  scope: Scope,
  planId: string,
): Promise<PlanRows> {
  // One query at a time: a transaction's connection runs one statement at
  // a time.
  const repositories = await listPlanRepositories(executor, scope, planId);
  const services = await listServices(
    executor,
    scope,
    repositories.map((repository) => repository.id),
  );
  const sources = await listLiveSources(executor, scope);
  return { repositories, services, sources };
}

/** The planner's input from a plan's rows. */
export function planInputOf(rows: PlanRows): PlanInput {
  return {
    repositories: rows.repositories.map((repository) => ({
      id: repository.id,
      githubRepositoryId: repository.github_repository_id,
      fullName: repository.full_name,
      defaultBranch: repository.default_branch,
      discoveredCommit: repository.discovered_commit,
      services: rows.services
        .filter((service) => service.plan_repository_id === repository.id)
        .map((service) => ({
          id: service.id,
          appPath: service.app_path,
          kind: service.kind,
          runtime: service.runtime,
          framework: service.framework,
          manifestPath: service.manifest_path,
          existingSdk:
            service.existing_sdk === null || service.existing_sdk_range === null
              ? null
              : {
                  sdk: service.existing_sdk,
                  range: service.existing_sdk_range,
                },
          selected: service.selected,
          serviceName: service.service_name,
          hosts: service.hosts,
          journeySourceId: service.journey_source_id,
        })),
    })),
    sources: rows.sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      label: source.label,
      publicKey: source.public_key,
    })),
  };
}

function plannedViewOf(
  planned: PlannedService,
): NonNullable<SdkSetupServiceView['planned']> {
  return {
    sdk: planned.sdk.sdk,
    sdkVersion:
      planned.sdk.kind === 'pull_request' ? planned.sdk.version : null,
    guideUrl: planned.sdk.kind === 'guide' ? planned.sdk.guideUrl : null,
    nameOption: planned.nameOption,
    hosts: [...planned.hosts],
    firstParty: [...planned.firstParty],
    sessionCookieDomain: planned.sessionCookieDomain,
    source:
      planned.source.kind === 'none'
        ? { kind: 'none' }
        : planned.source.kind === 'linked' || planned.source.kind === 'proposed'
          ? {
              kind: planned.source.kind,
              sourceId: planned.source.sourceId,
              sourceKind: planned.source.sourceKind,
            }
          : {
              kind: planned.source.kind,
              sourceKind: planned.source.sourceKind,
            },
  };
}

function stepViewOf(step: OrderStep) {
  return {
    beforeServiceId: step.before.serviceId,
    afterServiceId: step.after.serviceId,
  };
}

/** A source a service can send through; the query reads only these. */
function isServiceSourceKind(
  kind: JourneySourceKind,
): kind is 'edge' | 'browser' | 'node' {
  return kind === 'edge' || kind === 'browser' || kind === 'node';
}

/** The page's view of a plan: its rows, and what the planner made of them. */
export function planViewOf(
  planId: string,
  rows: PlanRows,
  attempts: PlanAttempts,
  plan: SetupPlan = planSetup(planInputOf(rows)),
): SdkSetupPlanView {
  const planned = new Map(plan.services.map((one) => [one.serviceId, one]));
  const latest = new Map(
    attempts.latest.map((one) => [one.plan_repository_id, one]),
  );
  const latestAttemptOf = (planRepositoryId: string) => {
    const attempt = latest.get(planRepositoryId);
    return attempt === undefined ? null : attemptViewOf(attempt);
  };
  return {
    id: planId,
    repositories: rows.repositories.map((repository) => ({
      id: repository.id,
      githubRepositoryId: repository.github_repository_id,
      fullName: repository.full_name,
      defaultBranch: repository.default_branch,
      discovery: {
        status: repository.status,
        failure: repository.discovery_failure,
        scannedAt: repository.status_changed_at.toISOString(),
      },
      unsupportedManifests: repository.unsupported_manifests,
      services: rows.services
        .filter((service) => service.plan_repository_id === repository.id)
        .map((service) => {
          const ofService = planned.get(service.id);
          return {
            id: service.id,
            appPath: service.app_path,
            kind: service.kind,
            runtime: service.runtime,
            framework: service.framework,
            manifestPath: service.manifest_path,
            existingSdk:
              service.existing_sdk === null ||
              service.existing_sdk_range === null
                ? null
                : {
                    sdk: service.existing_sdk,
                    range: service.existing_sdk_range,
                  },
            selected: service.selected,
            serviceName: service.service_name,
            hosts: service.hosts,
            hostsFrom: service.hosts_from,
            planned: ofService === undefined ? null : plannedViewOf(ofService),
          };
        }),
      latestAttempt: latestAttemptOf(repository.id),
    })),
    sources: rows.sources.flatMap((source) =>
      isServiceSourceKind(source.kind)
        ? [{ id: source.id, kind: source.kind, label: source.label }]
        : [],
    ),
    contracts: plan.contracts.map((contract) => ({
      kind: contract.kind,
      serviceIds: [contract.serviceIds[0], contract.serviceIds[1]],
      sentence: contract.sentence,
    })),
    mergeOrder:
      plan.mergeOrder.kind === 'ordered'
        ? {
            kind: 'ordered',
            repositories: [...plan.mergeOrder.repositories],
          }
        : { kind: 'cycle' },
    orderSteps: plan.orderSteps.map(stepViewOf),
    deployNotes: plan.deployNotes.map(stepViewOf),
    warnings: [...plan.warnings],
    cloudAttemptsLeftToday: attempts.cloudAttemptsLeftToday,
  };
}
