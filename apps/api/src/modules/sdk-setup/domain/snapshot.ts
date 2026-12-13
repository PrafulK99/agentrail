import {
  SDK_SETUP_LINE_MAX,
  SDK_SETUP_LIST_MAX,
  SDK_SETUP_REPOSITORIES_MAX,
  SDK_SETUP_SERVICES_MAX,
  SDK_SETUP_SUMMARY_MAX,
  type SdkSetupPlanSnapshot,
  type SdkSetupServiceRef,
  sdkSetupPlanSnapshotSchema,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../../errors/index.js';
import { byCodeUnits } from './discovery.js';
import {
  type OrderStep,
  type PlanInput,
  type PlannedService,
  planSetup,
  type ServiceSourceKind,
  stepSentence,
} from './planner.js';

/**
 * The frozen, non-secret plan for one repository, built when an attempt
 * starts: the only input the
 * agent's instructions are built from, in Cloud and locally. It is built
 * from the same rows the page plans from, which never hold a source's
 * secret or the hash key, and parsed with the contract, whose
 * strict schema has no field for either. Pure.
 */

export type SnapshotBuild =
  | { readonly kind: 'built'; readonly snapshot: SdkSetupPlanSnapshot }
  /** The repository is not in the plan, or has no discovered commit yet. */
  | { readonly kind: 'not_discovered' }
  /** No selected service of the repository gets a pull request (Go and Python get guides). */
  | { readonly kind: 'nothing_to_set_up' }
  /**
   * The repository's part of the plan is more than one snapshot holds
   * (`sdkSetupPlanSnapshotSchema`'s bounds): too many contracts or order
   * lines, a sentence or line too long, or a service with more than 32
   * hosts or first-party hosts (a tool proposed every API's hosts). The
   * Admin unticks services, or sets the hosts, to start it.
   */
  | { readonly kind: 'plan_too_large' };

/** The most contracts and order lines one repository's snapshot holds. */
const SNAPSHOT_CONTRACTS_MAX = SDK_SETUP_SERVICES_MAX * 4;
const SNAPSHOT_ORDER_LINES_MAX = SDK_SETUP_REPOSITORIES_MAX;

/** The variables an edge or a server reads; a person sets their values. */
const SERVER_VARIABLES = ['AGENTRAIL_SECRET', 'AGENTRAIL_HASH_KEY'];

/**
 * The browser key's variable when no browser source is linked: the
 * framework's own public prefix, then `AGENTRAIL_KEY`.
 * Vite builds Remix's browser code, so it takes Vite's.
 */
const BROWSER_KEY_VARIABLES: Readonly<Record<string, string>> = {
  'Next.js': 'NEXT_PUBLIC_AGENTRAIL_KEY',
  Vite: 'VITE_AGENTRAIL_KEY',
  Remix: 'VITE_AGENTRAIL_KEY',
  Astro: 'PUBLIC_AGENTRAIL_KEY',
  SvelteKit: 'PUBLIC_AGENTRAIL_KEY',
  Nuxt: 'NUXT_PUBLIC_AGENTRAIL_KEY',
};

function browserKeyVariable(framework: string | null): string {
  const variable =
    framework === null ? undefined : BROWSER_KEY_VARIABLES[framework];
  if (variable === undefined)
    throw new InvariantViolationError(
      'A browser service has a framework discovery does not name',
    );
  return variable;
}

function sourceOf(
  service: PlannedService,
  sources: PlanInput['sources'],
): SdkSetupPlanSnapshot['services'][number]['source'] {
  const planned = service.source;
  if (planned.kind === 'none') return null;
  const sourceKind: ServiceSourceKind = planned.sourceKind;
  const id =
    planned.kind === 'linked' || planned.kind === 'proposed'
      ? planned.sourceId
      : null;
  if (sourceKind !== 'browser')
    return {
      id,
      kind: sourceKind,
      variables: SERVER_VARIABLES,
      publicKey: null,
    };
  // a linked browser source's public key is written into the page;
  // with none linked, the page reads the framework's public variable.
  const publicKey =
    id === null
      ? null
      : (sources.find((source) => source.id === id)?.publicKey ?? null);
  return {
    id,
    kind: sourceKind,
    variables:
      publicKey === null ? [browserKeyVariable(service.framework)] : [],
    publicKey,
  };
}

function refOf(service: PlannedService): SdkSetupServiceRef {
  return {
    repository: service.repository,
    appPath: service.appPath,
    kind: service.kind,
  };
}

export function buildPlanSnapshot(input: {
  readonly planId: string;
  /** The plan repository the attempt is for. */
  readonly planRepositoryId: string;
  readonly plan: PlanInput;
  readonly instructionPackVersion: string;
}): SnapshotBuild {
  const repository = input.plan.repositories.find(
    (one) => one.id === input.planRepositoryId,
  );
  if (repository?.discoveredCommit === null || repository === undefined)
    return { kind: 'not_discovered' };
  const plan = planSetup(input.plan);
  const ours = plan.services.filter(
    (service) =>
      service.repositoryId === repository.id &&
      service.sdk.kind === 'pull_request',
  );
  if (ours.length === 0) return { kind: 'nothing_to_set_up' };

  const byId = new Map(plan.services.map((one) => [one.serviceId, one]));
  const inRepository = new Set(
    plan.services
      .filter((service) => service.repositoryId === repository.id)
      .map((service) => service.serviceId),
  );
  const contracts = plan.contracts.flatMap((contract) => {
    if (!contract.serviceIds.some((id) => inRepository.has(id))) return [];
    const [first, second] = contract.serviceIds.map((id) => byId.get(id));
    if (first === undefined || second === undefined)
      throw new InvariantViolationError(
        'A planned contract names a service the plan does not hold',
      );
    return [
      {
        kind: contract.kind,
        services: [refOf(first), refOf(second)] as [
          SdkSetupServiceRef,
          SdkSetupServiceRef,
        ],
        sentence: contract.sentence,
      },
    ];
  });

  const touches = (step: OrderStep) =>
    step.before.repository === repository.fullName ||
    step.after.repository === repository.fullName;
  const steps = plan.orderSteps.filter(touches);
  // With one order, each pair of repositories once; with none, each step
  // between their services.
  const orderLines =
    plan.mergeOrder.kind === 'ordered'
      ? [
          ...new Set(
            steps.map(
              (step) =>
                `Merge and deploy ${step.before.repository} before ${step.after.repository}.`,
            ),
          ),
        ]
      : steps.map(stepSentence);
  const notes = plan.deployNotes
    .filter((step) => step.before.repository === repository.fullName)
    .map(stepSentence);
  const mergeOrder = [...new Set([...orderLines, ...notes])];
  // Every bound of the snapshot's schema a plan's size can pass: answered,
  // so a start refuses with a reason instead of failing on the schema.
  const tooLarge =
    contracts.length > SNAPSHOT_CONTRACTS_MAX ||
    mergeOrder.length > SNAPSHOT_ORDER_LINES_MAX ||
    mergeOrder.some((entry) => entry.length > SDK_SETUP_LINE_MAX) ||
    contracts.some(
      (contract) => contract.sentence.length > SDK_SETUP_SUMMARY_MAX,
    ) ||
    ours.some(
      (service) =>
        service.hosts.length > SDK_SETUP_LIST_MAX ||
        service.firstParty.length > SDK_SETUP_LIST_MAX,
    );
  if (tooLarge) return { kind: 'plan_too_large' };

  const snapshot = sdkSetupPlanSnapshotSchema.parse({
    planId: input.planId,
    planRepositoryId: repository.id,
    githubRepositoryId: repository.githubRepositoryId,
    fullName: repository.fullName,
    defaultBranch: repository.defaultBranch,
    discoveredCommit: repository.discoveredCommit,
    instructionPackVersion: input.instructionPackVersion,
    services: ours.map((service) => {
      const stored = repository.services.find(
        (one) => one.id === service.serviceId,
      );
      if (stored === undefined || service.sdk.kind !== 'pull_request')
        throw new InvariantViolationError(
          'A planned service is not one of its repository’s services',
        );
      return {
        appPath: service.appPath,
        kind: service.kind,
        framework: service.framework,
        manifestPath: stored.manifestPath,
        sdk: service.sdk.sdk,
        sdkVersion: service.sdk.version,
        existingSdkRange:
          stored.existingSdk?.sdk === service.sdk.sdk
            ? stored.existingSdk.range
            : null,
        serviceName: service.serviceName,
        hosts: service.hosts,
        firstParty: service.firstParty,
        sessionCookieDomain: service.sessionCookieDomain,
        source: sourceOf(service, input.plan.sources),
      };
    }),
    contracts,
    mergeOrder,
    siblingRepositories: input.plan.repositories
      .filter((one) => one.id !== repository.id)
      .map((one) => one.fullName)
      .sort(byCodeUnits),
  });
  return { kind: 'built', snapshot };
}
