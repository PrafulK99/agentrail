import type {
  JourneySourceKind,
  SdkSetupContractKind,
  SdkSetupSdkPackage,
  SdkSetupServiceKind,
  SdkSetupServiceRuntime,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { byCodeUnits } from './discovery.js';
import {
  isReceiverSdk,
  JAVASCRIPT_SDK_VERSION,
  type PlannedSdk,
  receiverBelowMinimum,
  receiverMinimumLabel,
  sdkFor,
  serviceNameOption,
} from './sdk-packages.js';

/**
 * The planner: a pure function of a
 * plan's selected services, their hosts and SDK versions, and the
 * workspace's live journey sources. It decides what each service gets, the
 * contracts between services, and the order their repositories merge and
 * deploy in. Nothing it computes is stored: the page runs it on every read,
 * and a start freezes its answer into each repository's snapshot. It reads
 * no secret and returns none.
 */

export interface PlanServiceInput {
  readonly id: string;
  readonly appPath: string;
  readonly kind: SdkSetupServiceKind;
  readonly runtime: SdkSetupServiceRuntime;
  readonly framework: string | null;
  readonly manifestPath: string;
  readonly existingSdk: {
    readonly sdk: SdkSetupSdkPackage;
    readonly range: string;
  } | null;
  readonly selected: boolean;
  readonly serviceName: string;
  readonly hosts: readonly string[];
  readonly journeySourceId: string | null;
}

export interface PlanRepositoryInput {
  /** The plan repository's id. */
  readonly id: string;
  /** GitHub's numeric repository id, as text. */
  readonly githubRepositoryId: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  /** The commit the services were read at; null before the first discovery. */
  readonly discoveredCommit: string | null;
  readonly services: readonly PlanServiceInput[];
}

/** One of the workspace's live journey sources. */
export interface PlanSourceInput {
  readonly id: string;
  readonly kind: JourneySourceKind;
  readonly label: string;
  /** A browser source's public `ajp_…` key, which pages serve. */
  readonly publicKey: string | null;
}

export interface PlanInput {
  /** The plan's repositories still in it, with their services. */
  readonly repositories: readonly PlanRepositoryInput[];
  readonly sources: readonly PlanSourceInput[];
}

/** The source kinds a service sends through. */
export type ServiceSourceKind = 'edge' | 'browser' | 'node';

export type PlannedSource =
  /** The Admin chose this live source. */
  | {
      readonly kind: 'linked';
      readonly sourceId: string;
      readonly sourceKind: ServiceSourceKind;
    }
  /** The workspace's one live source of the kind, until the Admin chooses. */
  | {
      readonly kind: 'proposed';
      readonly sourceId: string;
      readonly sourceKind: ServiceSourceKind;
    }
  /** Several live sources of the kind: the Admin picks one. */
  | { readonly kind: 'choose'; readonly sourceKind: ServiceSourceKind }
  /** None of the kind: the Admin creates one through the source flow. */
  | { readonly kind: 'create'; readonly sourceKind: ServiceSourceKind }
  /** A command-line tool sends through no source. */
  | { readonly kind: 'none' };

export interface PlannedService {
  readonly serviceId: string;
  readonly repositoryId: string;
  readonly repository: string;
  readonly appPath: string;
  readonly kind: SdkSetupServiceKind;
  readonly framework: string | null;
  readonly sdk: PlannedSdk;
  /** The option the SDK takes the name in. */
  readonly nameOption: 'serviceName' | 'service' | 'name';
  readonly serviceName: string;
  /**
   * The hosts it serves; for a command-line tool the origins it calls: its
   * own when the Admin set them, else every selected server's and edge's.
   */
  readonly hosts: readonly string[];
  /** A browser site's `firstParty`: the hosts its `traceparent` goes to. */
  readonly firstParty: readonly string[];
  /** The session cookie's domain, for an edge and a browser site that share one. */
  readonly sessionCookieDomain: string | null;
  readonly source: PlannedSource;
}

export interface PlannedContract {
  readonly kind: SdkSetupContractKind;
  /** The two services, by id: the browser, edge or tool first. */
  readonly serviceIds: readonly [string, string];
  /** What the pull requests say, with the exact line where one is needed. */
  readonly sentence: string;
}

/** One end of an order step. */
export interface OrderEnd {
  readonly serviceId: string;
  readonly repository: string;
  readonly appPath: string;
}

/** "Merge and deploy `before` before `after`", between two services. */
export interface OrderStep {
  readonly before: OrderEnd;
  readonly after: OrderEnd;
}

export type MergeOrder =
  /** Every repository with a selected service, in the order they merge and deploy. */
  | { readonly kind: 'ordered'; readonly repositories: readonly string[] }
  /**
   * The repositories depend on each other both ways, so there is no one
   * order: the steps between their services are the order instead.
   */
  | { readonly kind: 'cycle' };

export interface SetupPlan {
  readonly services: readonly PlannedService[];
  readonly contracts: readonly PlannedContract[];
  readonly mergeOrder: MergeOrder;
  /** Each step between services in two repositories: the edges the order is sorted from. */
  readonly orderSteps: readonly OrderStep[];
  /** Steps between services of one repository: a deploy note in its pull request. */
  readonly deployNotes: readonly OrderStep[];
  /** What a person must still do that no pull request does (a Go or Python receiver too old). */
  readonly warnings: readonly string[];
}

const SOURCE_KIND_OF: Record<SdkSetupServiceKind, ServiceSourceKind | null> = {
  browser: 'browser',
  edge: 'edge',
  server: 'node',
  cli: null,
};

/** A shared registrable domain: `acme.example.com` is its own site, as a platform's tenant. */
function domainOf(host: string): string | null {
  return registrableDomain(host, { privateSuffixes: true });
}

function sourceFor(
  kind: SdkSetupServiceKind,
  chosen: string | null,
  sources: readonly PlanSourceInput[],
): PlannedSource {
  const sourceKind = SOURCE_KIND_OF[kind];
  if (sourceKind === null) return { kind: 'none' };
  const ofKind = sources.filter((source) => source.kind === sourceKind);
  // A chosen source revoked since is no source at all (database design §6).
  if (chosen !== null && ofKind.some((source) => source.id === chosen))
    return { kind: 'linked', sourceId: chosen, sourceKind };
  const only = ofKind[0];
  if (ofKind.length === 1 && only !== undefined)
    return { kind: 'proposed', sourceId: only.id, sourceKind };
  return ofKind.length === 0
    ? { kind: 'create', sourceKind }
    : { kind: 'choose', sourceKind };
}

/** How a service is named in a sentence: its repository, and its folder in a monorepo. */
export function serviceLabel(service: {
  readonly repository: string;
  readonly appPath: string;
}): string {
  return service.appPath === '.'
    ? service.repository
    : `${service.repository} (${service.appPath})`;
}

function sortedUnique(hosts: Iterable<string>): string[] {
  return [...new Set(hosts)].sort(byCodeUnits);
}

interface Draft {
  readonly service: PlanServiceInput;
  readonly repository: PlanRepositoryInput;
  readonly sdk: PlannedSdk;
  readonly source: PlannedSource;
  hosts: readonly string[];
  readonly firstParty: Set<string>;
  sessionCookieDomain: string | null;
}

function labelOf(draft: Draft): string {
  return serviceLabel({
    repository: draft.repository.fullName,
    appPath: draft.service.appPath,
  });
}

/**
 * A browser site sends `traceparent` to every host of an API (a server or
 * edge of a folder with no site) on its own registrable domain that no
 * selected site serves (a page's request to a site, its own or one a
 * Worker fronts, needs no CORS of an API); the API allows it first.
 */
function traceHeaderContract(
  browser: Draft,
  receiver: Draft,
  siteHosts: ReadonlySet<string>,
): { contract: PlannedContract; hosts: string[] } | null {
  if (browser.service.id === receiver.service.id) return null;
  // A host with no registrable domain (`localhost`, an address) shares none.
  const domains = new Set(
    browser.hosts.map(domainOf).filter((domain) => domain !== null),
  );
  // A host some site serves is that site's page, even behind a Worker of
  // its own folder: a page's request to it needs no CORS of an API.
  const hosts = receiver.hosts.filter((host) => {
    const domain = domainOf(host);
    return !siteHosts.has(host) && domain !== null && domains.has(domain);
  });
  if (hosts.length === 0) return null;
  return {
    hosts,
    contract: {
      kind: 'trace_header',
      serviceIds: [browser.service.id, receiver.service.id],
      sentence: `${labelOf(browser)} sends the traceparent header to ${hosts.join(', ')}, so ${labelOf(receiver)} must allow it in CORS before the site ships: add traceparent to Access-Control-Allow-Headers, as in "Access-Control-Allow-Headers: content-type, traceparent".`,
    },
  };
}

function signedHandoffContract(
  edge: Draft,
  server: Draft,
): PlannedContract | null {
  const sameFolder =
    edge.repository.id === server.repository.id &&
    edge.service.appPath === server.service.appPath;
  const serverHosts = new Set(server.hosts);
  if (!sameFolder && !edge.hosts.some((host) => serverHosts.has(host)))
    return null;
  return {
    kind: 'signed_handoff',
    serviceIds: [edge.service.id, server.service.id],
    sentence: `${labelOf(edge)} and ${labelOf(server)} both read AGENTRAIL_HASH_KEY, set to the same value, and their clocks must stay within the 60-second signed handoff (x-agentrail-trace-handoff).`,
  };
}

/**
 * An edge and a browser site on one registrable domain share the session
 * cookie. Across subdomains they also share its domain; on one host the
 * cookie needs none, and the sentence names none.
 */
function sessionCookieContract(
  edge: Draft,
  browser: Draft,
): { contract: PlannedContract; domain: string | null } | null {
  const browserDomains = new Set(browser.hosts.map(domainOf));
  const shared = edge.hosts
    .map(domainOf)
    .find((one) => one !== null && browserDomains.has(one));
  if (shared === undefined || shared === null) return null;
  const domain =
    new Set([...edge.hosts, ...browser.hosts]).size > 1 ? shared : null;
  const same =
    domain === null
      ? 'the same cookie name and idle timeout'
      : `the same sessionCookieDomain (${domain}), cookie name and idle timeout`;
  return {
    domain,
    contract: {
      kind: 'session_cookie',
      serviceIds: [edge.service.id, browser.service.id],
      sentence: `${labelOf(edge)} and ${labelOf(browser)} share the agentrail_session cookie: set ${same} in both.`,
    },
  };
}

function cliMarkContract(
  cli: Draft,
  receiver: Draft,
  warnings: string[],
): PlannedContract | null {
  const receiving = new Set(receiver.hosts);
  const hosts = cli.hosts.filter((host) => receiving.has(host));
  if (hosts.length === 0) return null;
  const sdk = receiver.sdk.sdk;
  // A server's and an edge's SDKs are each a receiver's.
  if (!isReceiverSdk(sdk)) return null;
  const minimum = receiverMinimumLabel(sdk);
  const declared = receiver.service.existingSdk;
  const below =
    declared !== null && declared.sdk === sdk
      ? receiverBelowMinimum(sdk, declared.range)
      : 'unknown';
  const upgrade =
    receiver.sdk.kind === 'pull_request'
      ? ` Its pull request sets ${sdk} up at ${JAVASCRIPT_SDK_VERSION}, so merge and deploy it before ${labelOf(cli)} is released.`
      : ` Set it up with the guide (${receiver.sdk.guideUrl}) and deploy it before ${labelOf(cli)} is released.`;
  if (receiver.sdk.kind === 'guide' && below === 'below' && declared !== null)
    warnings.push(
      `${labelOf(receiver)} declares ${sdk} ${declared.range}, below ${minimum}: upgrade it before ${labelOf(cli)} is released, or its requests' command-line mark is ignored.`,
    );
  return {
    kind: 'cli_mark',
    serviceIds: [cli.service.id, receiver.service.id],
    sentence: `${labelOf(cli)} marks its requests to ${hosts.join(', ')} with x-agentrail-cli, which ${labelOf(receiver)} reads only with ${sdk} ${minimum} or later.${upgrade}`,
  };
}

/**
 * Kahn's topological sort of the repositories by their "before" edges, ties
 * broken by full name; null when the edges form a cycle.
 */
function repositoryOrder(
  repositories: readonly string[],
  edges: readonly (readonly [string, string])[],
): string[] | null {
  const incoming = new Map(repositories.map((name) => [name, 0]));
  const next = new Map<string, Set<string>>();
  for (const [before, after] of edges) {
    const targets = next.get(before) ?? new Set<string>();
    if (targets.has(after)) continue;
    targets.add(after);
    next.set(before, targets);
    incoming.set(after, (incoming.get(after) ?? 0) + 1);
  }
  const ready = repositories
    .filter((name) => incoming.get(name) === 0)
    .sort(byCodeUnits);
  const order: string[] = [];
  while (ready.length > 0) {
    const name = ready.shift();
    if (name === undefined) break;
    order.push(name);
    for (const after of next.get(name) ?? []) {
      const left = (incoming.get(after) ?? 0) - 1;
      incoming.set(after, left);
      if (left === 0) {
        ready.push(after);
        ready.sort(byCodeUnits);
      }
    }
  }
  return order.length === repositories.length ? order : null;
}

export function planSetup(input: PlanInput): SetupPlan {
  const drafts: Draft[] = input.repositories.flatMap((repository) =>
    repository.services
      .filter((service) => service.selected)
      .map((service) => ({
        service,
        repository,
        sdk: sdkFor(service.kind, service.runtime),
        source: sourceFor(service.kind, service.journeySourceId, input.sources),
        hosts: sortedUnique(service.hosts),
        firstParty: new Set<string>(),
        sessionCookieDomain: null,
      })),
  );
  const ofKind = (kind: SdkSetupServiceKind) =>
    drafts.filter((draft) => draft.service.kind === kind);
  const receivers = drafts.filter(
    (draft) => draft.service.kind === 'server' || draft.service.kind === 'edge',
  );
  // A site's own server and edge (a Next.js app's) serve its pages: other
  // sites do not call them, and a tool does not by default. The APIs are
  // the servers and edges of folders with no browser site.
  const folderOf = (draft: Draft) =>
    `${draft.repository.id}\0${draft.service.appPath}`;
  const siteFolders = new Set(ofKind('browser').map(folderOf));
  const apis = receivers.filter((draft) => !siteFolders.has(folderOf(draft)));
  // A Worker of its own folder can front a site (the edge guide's main
  // use): the hosts any selected site serves are never an API's.
  const siteHosts = new Set(ofKind('browser').flatMap((draft) => draft.hosts));
  // A tool with no origins of its own calls every API.
  const reachable = sortedUnique(
    apis.flatMap((draft) => draft.hosts).filter((host) => !siteHosts.has(host)),
  );
  for (const cli of ofKind('cli'))
    if (cli.hosts.length === 0) cli.hosts = reachable;

  const { contracts, warnings, steps } = contractsOf(
    ofKind,
    apis,
    receivers,
    siteHosts,
  );
  const order = orderOf(drafts, steps);

  return {
    services: drafts.map((draft) => ({
      serviceId: draft.service.id,
      repositoryId: draft.repository.id,
      repository: draft.repository.fullName,
      appPath: draft.service.appPath,
      kind: draft.service.kind,
      framework: draft.service.framework,
      sdk: draft.sdk,
      nameOption: serviceNameOption(draft.sdk.sdk),
      serviceName: draft.service.serviceName,
      hosts: draft.hosts,
      firstParty: sortedUnique(draft.firstParty),
      sessionCookieDomain: draft.sessionCookieDomain,
      source: draft.source,
    })),
    contracts,
    ...order,
    warnings,
  };
}

interface DraftStep {
  readonly before: Draft;
  readonly after: Draft;
}

/** Every contract between the selected services, and the "before" steps they set. */
function contractsOf(
  ofKind: (kind: SdkSetupServiceKind) => Draft[],
  apis: readonly Draft[],
  receivers: readonly Draft[],
  siteHosts: ReadonlySet<string>,
): {
  contracts: PlannedContract[];
  warnings: string[];
  steps: DraftStep[];
} {
  const contracts: PlannedContract[] = [];
  const warnings: string[] = [];
  const steps: DraftStep[] = [];
  for (const browser of ofKind('browser'))
    for (const receiver of apis) {
      const found = traceHeaderContract(browser, receiver, siteHosts);
      if (found === null) continue;
      contracts.push(found.contract);
      for (const host of found.hosts) browser.firstParty.add(host);
      steps.push({ before: receiver, after: browser });
    }
  for (const edge of ofKind('edge'))
    for (const server of ofKind('server')) {
      const contract = signedHandoffContract(edge, server);
      if (contract !== null) contracts.push(contract);
    }
  contracts.push(...sessionCookieContracts(ofKind));
  for (const cli of ofKind('cli'))
    for (const receiver of receivers) {
      const contract = cliMarkContract(cli, receiver, warnings);
      if (contract === null) continue;
      contracts.push(contract);
      steps.push({ before: receiver, after: cli });
    }
  return { contracts, warnings, steps };
}

/**
 * Each edge and browser site that share the session cookie; across
 * subdomains each also gets the cookie's domain. One host needs none.
 */
function sessionCookieContracts(
  ofKind: (kind: SdkSetupServiceKind) => Draft[],
): PlannedContract[] {
  const contracts: PlannedContract[] = [];
  for (const edge of ofKind('edge'))
    for (const browser of ofKind('browser')) {
      const found = sessionCookieContract(edge, browser);
      if (found === null) continue;
      contracts.push(found.contract);
      if (found.domain !== null) {
        edge.sessionCookieDomain ??= found.domain;
        browser.sessionCookieDomain ??= found.domain;
      }
    }
  return contracts;
}

/** The merge order from the steps: across repositories sorted, inside one a deploy note. */
function orderOf(
  drafts: readonly Draft[],
  steps: readonly DraftStep[],
): Pick<SetupPlan, 'mergeOrder' | 'orderSteps' | 'deployNotes'> {
  const endOf = (draft: Draft): OrderEnd => ({
    serviceId: draft.service.id,
    repository: draft.repository.fullName,
    appPath: draft.service.appPath,
  });
  const stepOf = (step: DraftStep): OrderStep => ({
    before: endOf(step.before),
    after: endOf(step.after),
  });
  const crossRepository = steps.filter(
    (step) => step.before.repository.id !== step.after.repository.id,
  );
  const order = repositoryOrder(
    sortedUnique(drafts.map((draft) => draft.repository.fullName)),
    crossRepository.map((step) => [
      step.before.repository.fullName,
      step.after.repository.fullName,
    ]),
  );
  return {
    mergeOrder:
      order === null
        ? { kind: 'cycle' }
        : { kind: 'ordered', repositories: order },
    orderSteps: crossRepository.map(stepOf),
    deployNotes: steps
      .filter((step) => step.before.repository.id === step.after.repository.id)
      .map(stepOf),
  };
}

/** "Merge and deploy X before Y": a step as the pull requests write it. */
export function stepSentence(step: OrderStep): string {
  return step.before.repository === step.after.repository
    ? `Inside ${step.before.repository}, deploy ${step.before.appPath} before ${step.after.appPath}.`
    : `Merge and deploy ${serviceLabel(step.before)} before ${serviceLabel(step.after)}.`;
}
