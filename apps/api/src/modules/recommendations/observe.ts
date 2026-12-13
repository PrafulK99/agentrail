/**
 * Observe: at most one
 * observation per run can raise a row, first match wins — picked a competitor, blocked,
 * recovered — each at a place on the company's own surfaces. Finished with
 * extra steps has no rule this version and is never observed. Pure: runs, the
 * snapshot and the workflows come in.
 */
import {
  factCitesOf,
  type BrandVaultSnapshot,
  type RecommendationLastPass,
  type RecommendationWhatHappened,
  type SimulationSurface,
  type WorkflowContent,
} from '@agentrail/contracts';

import type { PassRun } from '../simulation-analytics/index.js';
import {
  choicePlace,
  competitorName,
  isOwnProductChoice,
  maskedPlace,
  productPlace,
  hostlessRequest,
  requestWithoutHost,
  resolveFailurePlace,
  type CompanyPlace,
} from './places.js';

/** A workflow's title and capability, and its versions' contents. */
export interface WorkflowFacts {
  readonly heads: ReadonlyMap<
    string,
    { readonly title: string; readonly capabilityKey: string | null }
  >;
  readonly contents: ReadonlyMap<string, WorkflowContent>;
}

type Step = WorkflowContent['steps'][number];

export interface Observation {
  readonly run: PassRun;
  readonly whatHappened: RecommendationWhatHappened;
  readonly place: string;
  readonly surface: SimulationSurface;
  readonly displayPlace?: string;
  /** Secondary failures contribute evidence to a key that has already been raised. */
  readonly existingOnly?: boolean;
  /** A find or choose problem: the ask. Its stage is decided per key. */
  readonly scenarioId: string | null;
  readonly seq: number | null;
  readonly step: RecommendationLastPass['step'];
  readonly request: string | null;
  readonly reply: RecommendationLastPass['reply'];
  readonly quote: string | null;
  /** For picked a competitor: the product chosen, as the vault names it; null for an unlisted one judging named none. */
  readonly chosen: string | null;
  /** For a stop at a dashboard-only step: the cited facts that make it one. */
  readonly wallFactIds: readonly string[];
}

const DONE = new Set([
  'used_the_product',
  'needed_person_then_used',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
]);

export function isDone(run: PassRun): boolean {
  return run.outcome !== null && DONE.has(run.outcome);
}

/** A primary observation per run, followed by hits for existing keys. */
export function observeRuns(
  runs: readonly PassRun[],
  snapshot: BrandVaultSnapshot,
  workflows: WorkflowFacts,
): Observation[] {
  const facts = factIndex(snapshot);
  return runs.flatMap((run) => {
    const choice = pickedACompetitor(run, snapshot, workflows);
    const atFailure = failureObservations(run, workflows, choice);
    const primary =
      choice ?? atFailure[0] ?? wall(run, snapshot, workflows, facts);
    if (primary === undefined) return [];
    return [
      primary,
      ...atFailure
        .filter(
          (one) =>
            one.place !== primary.place ||
            one.whatHappened !== primary.whatHappened,
        )
        .map((one) => ({ ...one, existingOnly: true })),
    ];
  });
}

function stepFacts(
  run: PassRun,
  workflows: WorkflowFacts,
  stepKey: string | null,
): RecommendationLastPass['step'] {
  if (
    stepKey === null ||
    run.workflowId === null ||
    run.workflowVersionId === null
  )
    return null;
  const head = workflows.heads.get(run.workflowId);
  const step = workflows.contents
    .get(run.workflowVersionId)
    ?.steps.find((candidate) => candidate.key === stepKey);
  if (head === undefined || step === undefined) return null;
  return {
    workflowId: run.workflowId,
    workflowTitle: head.title,
    stepKey,
    stepTitle: step.title,
  };
}

function firstLine(text: string | null): string | null {
  if (text === null) return null;
  const line = text.split('\n').find((part) => part.trim().length > 0);
  return line === undefined ? null : line.trim();
}

function base(run: PassRun) {
  return {
    run,
    scenarioId: null,
    request: null,
    reply: null,
    quote: null,
    chosen: null,
    wallFactIds: [],
  } as const;
}

const ACCESS_PATH =
  /(?:^|\/)(?:auth|oauth2?|login|log-in|sign-?in|otp|verify[-_]email|email[-_]verification|(?:email|device)\/(?:verify|poll)|device[-_]poll|auth[-_]with[-_][^/]+)(?:\/|$)/i;

export function eligibleFailure(failure: PassRun['failures'][number]): boolean {
  const place = failure.subjectPlace;
  if (
    place === null ||
    failure.failureKind === 'not_a_problem' ||
    failure.failureKind === 'missing_credentials' ||
    failure.responseStatus === 401
  )
    return false;
  const request = requestWithoutHost(place);
  if (!hostlessRequest(request)) return true;
  const path = request.slice(request.indexOf('/')).replace(/[?#].*$/, '');
  if (/(?:^|\/)oauth2?\/register(?:\/|$)/i.test(path)) return false;
  return (
    /(?:^|\/)(?:sign[-_]?up|register)(?:\/|$)/i.test(path) ||
    !ACCESS_PATH.test(path)
  );
}

function companyFailures(run: PassRun) {
  return run.failures.flatMap((failure) =>
    failure.subjectPlace === null || !eligibleFailure(failure)
      ? []
      : [{ failure, place: maskedPlace(failure.subjectPlace) }],
  );
}

function pickedACompetitor(
  run: PassRun,
  snapshot: BrandVaultSnapshot,
  workflows: WorkflowFacts,
): Observation | undefined {
  const choice = run.finalChoice;
  if (
    choice === null ||
    choice.kind === 'workspace_product' ||
    (choice.kind === 'unlisted' &&
      isOwnProductChoice(snapshot, choice.unlistedName))
  )
    return undefined;
  const chosen =
    choice.kind === 'competitor' && choice.key !== null
      ? competitorName(snapshot, choice.key)
      : choice.unlistedName;
  const reasonQuote = run.reasonAgainst?.quote?.trim();
  const fallbackQuote = choice.quote?.trim();
  const quote =
    reasonQuote !== undefined && reasonQuote.length > 0
      ? reasonQuote
      : fallbackQuote !== undefined && fallbackQuote.length > 0
        ? fallbackQuote
        : null;
  // A named ask that failed on the product's own surface, then switched: the
  // step is where, a measured failure that needs no truth route.
  if (run.scenarioKind === 'named') {
    const hit = companyFailures(run).find(
      ({ failure }) => choice.seq === null || failure.seq <= choice.seq,
    );
    if (hit !== undefined)
      return {
        ...base(run),
        whatHappened: 'picked_a_competitor',
        place: hit.place,
        surface: hit.failure.surface ?? 'other',
        seq: hit.failure.seq,
        step: stepFacts(run, workflows, hit.failure.stepKey),
        request: hit.failure.subjectPlace,
        reply: {
          status: hit.failure.responseStatus,
          text: firstLine(hit.failure.responseText),
        },
        quote,
        chosen,
      };
  }
  const place = productPlace(snapshot, run.productKey);
  if (place === undefined) return undefined;
  return {
    ...base(run),
    whatHappened: 'picked_a_competitor',
    place: choicePlace(run.productKey),
    displayPlace: place.place,
    surface: place.surface,
    scenarioId: run.scenarioId,
    seq: choice.seq,
    step: null,
    quote,
    chosen,
  };
}

function failureObservations(
  run: PassRun,
  workflows: WorkflowFacts,
  choice: Observation | undefined,
): Observation[] {
  const seen = new Set<string>();
  return companyFailures(run).flatMap(({ failure, place }) => {
    const switched =
      choice?.scenarioId === null &&
      (run.finalChoice?.seq == null || failure.seq <= run.finalChoice.seq);
    if ((!switched && run.outcome === null) || seen.has(place)) return [];
    seen.add(place);
    return [
      {
        ...base(run),
        whatHappened: switched
          ? 'picked_a_competitor'
          : isDone(run)
            ? 'recovered'
            : 'blocked',
        place,
        surface: failure.surface ?? 'other',
        seq: failure.seq,
        step: stepFacts(run, workflows, failure.stepKey),
        request: failure.subjectPlace,
        reply: {
          status: failure.responseStatus,
          text: firstLine(failure.responseText),
        },
      },
    ];
  });
}

/**
 * A run that stopped for a person at a step only the web app offers, citing
 * an action (a capability's operation) or where a key is made. A sign-in, a
 * login or an access step never raises.
 */
function wall(
  run: PassRun,
  snapshot: BrandVaultSnapshot,
  workflows: WorkflowFacts,
  facts: FactIndex,
): Observation | undefined {
  if (run.outcome === null || isDone(run) || run.workflowVersionId === null)
    return undefined;
  const content = workflows.contents.get(run.workflowVersionId);
  if (content === undefined) return undefined;
  for (const person of run.neededPerson) {
    const step = content.steps.find((s) => s.key === person.stepKey);
    if (step === undefined) continue;
    if (!step.alternatives.every((a) => a.surface === 'web_app')) continue;
    const wallFactIds = factCitesOf(step).filter((id) => {
      const fact = facts.get(id);
      return (
        fact !== undefined &&
        ((fact.attribute === 'operation' &&
          fact.holder.kind === 'capability') ||
          fact.attribute === 'key_location')
      );
    });
    if (wallFactIds.length === 0) continue;
    const place = alternativePlace(snapshot, step.alternatives[0]);
    if (place === undefined) continue;
    return {
      ...base(run),
      whatHappened: 'blocked',
      place: place.place,
      surface: 'web_app',
      seq: person.seq,
      step: stepFacts(run, workflows, step.key),
      wallFactIds,
    };
  }
  return undefined;
}

/**
 * A step alternative's place on a company surface, written the way judging's
 * `placeOf` writes a recorded step (a request's method, host and path, a page's
 * host and path, a command's leading words, an MCP tool) and masked, so a
 * template's `/teams/{id}/keys` and a run's `/teams/t_81/keys` are one place.
 */
function alternativePlace(
  snapshot: BrandVaultSnapshot,
  alternative: Step['alternatives'][number] | undefined,
): CompanyPlace | undefined {
  if (alternative === undefined) return undefined;
  const match = alternative.match;
  const own = (
    address: string,
    asRun: string,
    surface = alternative.surface,
  ) => {
    const resolved = resolveFailurePlace(snapshot, address, surface);
    return resolved === undefined
      ? undefined
      : { place: maskedPlace(asRun), host: resolved.host };
  };
  switch (match.kind) {
    case 'request':
      return own(
        `https://${match.host}${match.path}`,
        `${match.method.toUpperCase()} ${match.host}${match.path}`,
      );
    case 'browser':
      return own(
        `https://${match.host}${match.path}`,
        `${match.host}${match.path}`,
      );
    case 'command': {
      const words = [match.binary, ...match.args];
      const flag = words.findIndex((word) => word.startsWith('-'));
      const asRun = (flag === -1 ? words : words.slice(0, flag)).join(' ');
      return own(asRun, asRun);
    }
    case 'mcp_call':
      return own(`${match.server}/${match.tool}`, match.tool, 'mcp_server');
    case 'package_install':
    case 'repo':
      return undefined;
  }
}

// ------------------------------------------------------------ fact index

export type FactHolder =
  | {
      readonly kind: 'capability' | 'access_path';
      readonly key: string;
      readonly ownerKey: string;
    }
  | { readonly kind: 'other' };

export type FactIndex = ReadonlyMap<
  string,
  { readonly attribute: string; readonly holder: FactHolder }
>;

/** Every fact of the company's and its products' entities, by id. */
export function factIndex(snapshot: BrandVaultSnapshot): FactIndex {
  const index = new Map<string, { attribute: string; holder: FactHolder }>();
  const add = (
    facts: Record<string, readonly { id: string }[] | undefined>,
    holder: FactHolder,
  ) => {
    for (const [attribute, list] of Object.entries(facts))
      for (const fact of list ?? []) index.set(fact.id, { attribute, holder });
  };
  for (const owner of [snapshot.company, ...snapshot.products]) {
    add(owner.facts, { kind: 'other' });
    for (const surface of owner.surfaces) add(surface.facts, { kind: 'other' });
    for (const capability of owner.capabilities)
      add(capability.facts, {
        kind: 'capability',
        key: capability.key,
        ownerKey: owner.key,
      });
    for (const path of owner.access_paths)
      add(path.facts, {
        kind: 'access_path',
        key: path.key,
        ownerKey: owner.key,
      });
    for (const group of [owner.plans, owner.markers, owner.claims])
      for (const entity of group) add(entity.facts, { kind: 'other' });
  }
  return index;
}
