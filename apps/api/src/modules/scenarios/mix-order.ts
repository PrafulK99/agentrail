import {
  mainProductKey,
  topProducts,
  WORKFLOWS_PER_PRODUCT,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type SnapshotFacts,
  type SnapshotProduct,
  type SnapshotSurface,
} from '@agentrail/contracts';

/**
 * The mix: which asks a workspace has, and in what order. Code decides both; a
 * model only writes the words of a slot this file chose. Generation calls
 * `mixOrder` to know which asks to write and which run; discovery calls
 * `attemptOrder` (through the scenarios service) to know which job on which
 * surface to attempt first. Both read the same snapshot, so they agree
 * without handing anything to each other. Pure: nothing here reads the
 * database or a model.
 */

/** One place in the mix: what the ask is about, never its words. */
export type MixSlot =
  | {
      readonly kind: 'getting_started';
      readonly productKey: string;
      /** The account's surface entity key: two accounts under one line are two slots. */
      readonly accountKey: string;
      readonly surface: SimulationSurface;
      readonly ask: 'named' | 'not_named';
    }
  | {
      readonly kind: 'workflow';
      readonly productKey: string;
      readonly capabilityKey: string;
      readonly surface: SimulationSurface;
      readonly ask: 'named' | 'not_named';
    }
  | {
      /** A workflow a person added: keyed by the workflow itself. */
      readonly kind: 'person_workflow';
      readonly productKey: string;
      readonly workflowId: string;
      /** Null for a workflow added in the product, which names no job. */
      readonly capabilityKey: string | null;
      /** Null for a workflow written before workflows had a surface. */
      readonly surface: SimulationSurface | null;
      readonly ask: 'named' | 'not_named';
    }
  | {
      readonly kind: 'standalone';
      readonly productKey: string;
      readonly situationKey: string;
    }
  | {
      readonly kind: 'head_to_head';
      readonly productKey: string;
      readonly competitorKey: string;
    };

export interface PendingJob {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly importance: number | null;
  readonly surfaces: readonly SimulationSurface[];
  /** The situation key the job serves, if any. */
  readonly serves: string | null;
}

export interface PersonWorkflow {
  readonly workflowId: string;
  readonly productKey: string;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
}

export interface MixInput {
  readonly snapshot: BrandVaultSnapshot;
  /**
   * Jobs the inside job lister found in this discovery run, after resolve.
   * They are not facts until the scoped decide, so discovery passes them as
   * plain values; generation passes none.
   */
  readonly pendingJobs: readonly PendingJob[];
  /**
   * Live workflows a person added or moved (`created_by`), oldest first:
   * each is ahead of the generated mix.
   */
  readonly personWorkflows: readonly PersonWorkflow[];
  /**
   * The jobs a person removed from a surface (`<line>\n<job>\n<surface>`):
   * unticked on adding the job, moved off, or archived there. The generated
   * mix gives such a pair no place (decided 2026-11-21).
   */
  readonly removed: ReadonlySet<string>;
  /**
   * The account surfaces (`<kind>:<key>`), oldest first, from the brand
   * entities. The first account filed under a line keeps
   * `<line>/getting-started` for good, whatever the keys of later ones.
   */
  readonly accountOrder: readonly string[];
  /** The live getting-started workflows; a person-edited one keeps its line. */
  readonly gettingStartedWorkflows: readonly GettingStartedWorkflow[];
}

/**
 * What "never twice" is keyed on: one key per slot, readable from the
 * scenario's own columns and its workflow's (line, job, surface). A workflow
 * slot's key names its workflow's place, so the scenarios service can map a
 * stored row to it.
 */
export function slotKeyOf(slot: MixSlot): string {
  switch (slot.kind) {
    case 'getting_started':
      return `getting_started:${slot.productKey}:${slot.accountKey}:${slot.ask}`;
    case 'workflow':
      return `workflow:${slot.productKey}:${slot.capabilityKey}:${slot.surface}:${slot.ask}`;
    case 'person_workflow':
      return `person_workflow:${slot.workflowId}:${slot.ask}`;
    case 'standalone':
      return `standalone:${slot.situationKey}`;
    case 'head_to_head':
      return `head_to_head:${slot.productKey}:${slot.competitorKey}`;
  }
}

/**
 * The workflow key of a line's getting-started workflow for one account: the
 * first account filed under the line (by surface key) keeps
 * `<line>/getting-started`; any other gets `-<its key>` after it, so two
 * accounts under one line are two workflows. A job's key can never take
 * this form: the job lister never lists getting access.
 */
export function gettingStartedKeyOf(
  productKey: string,
  accountKey: string,
  firstAccountKey: string,
): string {
  return accountKey === firstAccountKey
    ? `${productKey}/getting-started`
    : `${productKey}/getting-started-${accountKey}`;
}

export { isGettingStartedKey } from '@agentrail/contracts';

/** The key of a job on a surface in a mix's removed set. */
export function removedKeyOf(
  productKey: string,
  capabilityKey: string,
  surface: SimulationSurface,
): string {
  return `${productKey}\n${capabilityKey}\n${surface}`;
}

interface Job {
  readonly capabilityKey: string;
  readonly importance: number | null;
  readonly doneOn: readonly { kind: SimulationSurface; key: string }[];
  readonly serves: readonly string[];
}

export interface GettingStartedAccount {
  readonly accountKey: string;
  readonly surface: SimulationSurface;
  readonly productKey: string;
  /** The first account filed under the same line, by surface key. */
  readonly firstAccountKey: string;
  /** Its getting-started workflow's job key (`<line>/getting-started…`). */
  readonly capabilityKey: string;
}

/**
 * A live getting-started workflow. One a person edited (added, moved, or
 * wrote a version of) stays on its line when its account's line changes,
 * so no second one is written; a generated one is moved there (decided
 * 2026-11-21).
 */
export interface GettingStartedWorkflow {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  readonly personEdited: boolean;
}

/** A getting-started key without its line: `getting-started[-<account>]`. */
export function gettingStartedSuffixOf(capabilityKey: string): string {
  return capabilityKey.slice(capabilityKey.indexOf('/') + 1);
}

/** The mix's order. */
export function mixOrder(input: MixInput): readonly MixSlot[] {
  const lines = topProducts(input.snapshot);
  const accounts = gettingStartedAccounts(
    input.snapshot,
    input.accountOrder,
    input.gettingStartedWorkflows,
  );
  const personSlots = input.personWorkflows.flatMap((workflow) =>
    (['named', 'not_named'] as const).map((ask): MixSlot => ({
      kind: 'person_workflow',
      ...workflow,
      ask,
    })),
  );
  // A job on a surface a person's workflow already does is not in the mix twice.
  const personPlaces = new Set(
    input.personWorkflows.map(
      ({ productKey, capabilityKey, surface }) =>
        `${productKey}:${capabilityKey}:${surface}`,
    ),
  );

  const queues = lines.map((line) => {
    const jobs = jobsOf(line, input.pendingJobs);
    return {
      gettingStarted: accounts
        .filter(
          (account) =>
            account.productKey === line.key &&
            !input.removed.has(
              removedKeyOf(
                account.productKey,
                account.capabilityKey,
                account.surface,
              ),
            ),
        )
        .flatMap(({ accountKey, surface }) =>
          (['named', 'not_named'] as const).map((ask): MixSlot => ({
            kind: 'getting_started',
            productKey: line.key,
            accountKey,
            surface,
            ask,
          })),
        ),
      jobs: jobQueue(line.key, jobs, line.surfaces).filter(
        (slot) =>
          slot.kind !== 'workflow' ||
          (!personPlaces.has(
            `${slot.productKey}:${slot.capabilityKey}:${slot.surface}`,
          ) &&
            !input.removed.has(
              removedKeyOf(slot.productKey, slot.capabilityKey, slot.surface),
            )),
      ),
      standalone: standaloneQueue(line, jobs),
      headToHead: headToHeadQueue(input.snapshot, line.key),
    };
  });

  const order: MixSlot[] = [...personSlots];
  for (let round = 0; ; round += 1) {
    let took = false;
    for (const queue of queues) {
      const heads = [
        queue.gettingStarted,
        queue.standalone,
        queue.jobs,
        // Head-to-head joins from the second round on.
        ...(round === 0 ? [] : [queue.headToHead]),
      ];
      for (const each of heads) {
        const head = each.shift();
        if (head === undefined) continue;
        order.push(head);
        took = true;
      }
    }
    if (!took && queues.every((queue) => queue.headToHead.length === 0))
      return order;
  }
}

/**
 * The distinct (job, surface) pairs of `mixOrder`, in its order, each marked
 * with whether the mix runs its asks: what discovery attempts, and in what
 * order. A pair runs when one of its asks exists and is not held out, or
 * when one of its slots holds no ask yet (generation stores every new ask
 * running). Only a pair whose every slot holds an ask a person held out is
 * held out. Getting started is not a job attempt and a workflow with no
 * surface has no attempt, so neither makes a pair.
 */
export function attemptOrder(
  input: MixInput & {
    /** The slots that already hold an ask (`slotKeyOf`), and whether it is held out. */
    readonly covered: readonly { slotKey: string; heldOut: boolean }[];
  },
): readonly {
  productKey: string;
  capabilityKey: string;
  surface: SimulationSurface;
  asks: 'running' | 'held_out';
}[] {
  const order = mixOrder(input);
  const coveredRunning = new Set(
    input.covered
      .filter(({ heldOut }) => !heldOut)
      .map(({ slotKey }) => slotKey),
  );
  const coveredKeys = new Set(input.covered.map(({ slotKey }) => slotKey));
  const pairs = new Map<
    string,
    {
      productKey: string;
      capabilityKey: string;
      surface: SimulationSurface;
      asks: 'running' | 'held_out';
    }
  >();
  for (const slot of order) {
    if (slot.kind !== 'workflow' && slot.kind !== 'person_workflow') continue;
    if (slot.capabilityKey === null || slot.surface === null) continue;
    const key = slotKeyOf(slot);
    const runs = coveredRunning.has(key) || !coveredKeys.has(key);
    const pairKey = `${slot.productKey}:${slot.capabilityKey}:${slot.surface}`;
    const pair = pairs.get(pairKey);
    if (pair === undefined)
      pairs.set(pairKey, {
        productKey: slot.productKey,
        capabilityKey: slot.capabilityKey,
        surface: slot.surface,
        asks: runs ? 'running' : 'held_out',
      });
    else if (runs) pair.asks = 'running';
  }
  return [...pairs.values()];
}

/**
 * The accounts getting started is written for: each `web_app` surface, or
 * the `sign_up` surface where the company has no web app (decided:
 * one getting-started workflow per kept account). An account serves the
 * line its `belongs_to` names, filed under the most important line it
 * serves; one under the company serves every line and is filed under the
 * company's main line (`mainLineOf`), as Mailer's account belongs under
 * its sending line, never Automations (checkpoint 5, 2026-11-21). An
 * account whose getting-started workflow a person edited stays on that
 * workflow's line, with its key (`ownedGettingStarted` says whose it is).
 */
export function gettingStartedAccounts(
  snapshot: BrandVaultSnapshot,
  accountOrder: readonly string[],
  workflows: readonly GettingStartedWorkflow[],
): readonly GettingStartedAccount[] {
  const position = new Map(accountOrder.map((key, index) => [key, index]));
  const ageOf = (kind: string, key: string) =>
    position.get(`${kind}:${key}`) ?? Number.POSITIVE_INFINITY;
  const lines = topProducts(snapshot);
  const owned = [
    ...snapshot.company.surfaces.map((surface) => ({ surface, owner: null })),
    ...snapshot.products.flatMap((product) =>
      product.surfaces.map((surface) => ({ surface, owner: product.key })),
    ),
  ];
  const webApps = owned.filter(({ surface }) => surface.kind === 'web_app');
  const accounts =
    webApps.length > 0
      ? webApps
      : owned.filter(({ surface }) => surface.kind === 'sign_up');
  const main = mainLineOf(snapshot);
  const filed = accounts
    .flatMap(({ surface, owner }) => {
      const serves = servedLines(surface, owner);
      // A company-wide account: the company's main line, when it is one of
      // the lines; a line's own: `topProducts` is most important first, the
      // first line it serves.
      const line =
        serves === 'every'
          ? (lines.find(({ key }) => key === main) ?? lines[0])
          : lines.find(({ key }) => serves.has(key));
      return line === undefined
        ? []
        : [
            {
              accountKey: surface.key,
              surface: surface.kind,
              productKey: line.key,
              age: ageOf(surface.kind, surface.key),
            },
          ];
    })
    // The oldest account first, so a later one never takes the first key.
    .sort((a, b) => a.age - b.age || a.accountKey.localeCompare(b.accountKey));
  const natural = filed.map(({ accountKey, surface, productKey }) => {
    const firstAccountKey =
      filed.find((other) => other.productKey === productKey)?.accountKey ??
      accountKey;
    return {
      accountKey,
      surface,
      productKey,
      firstAccountKey,
      capabilityKey: gettingStartedKeyOf(
        productKey,
        accountKey,
        firstAccountKey,
      ),
    };
  });
  const ownedWorkflow = ownedGettingStarted(natural, workflows);
  const kept = natural.map((account) => {
    const own = ownedWorkflow.get(account);
    return own === undefined || !own.personEdited
      ? account
      : {
          ...account,
          productKey: own.productKey,
          capabilityKey: own.capabilityKey,
        };
  });
  // An account kept on a person's workflow holds that place: another
  // account whose key would be the same takes the key naming it instead.
  const keptPlaces = new Set(
    kept.filter((account, index) => account !== natural[index]).map(placeOf),
  );
  return kept.map((account, index) =>
    account === natural[index] && keptPlaces.has(placeOf(account))
      ? {
          ...account,
          capabilityKey: `${account.productKey}/getting-started-${account.accountKey}`,
        }
      : account,
  );
}

/** A getting started's place: its line, job key and surface. */
function placeOf(each: {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
}): string {
  return `${each.productKey}\n${each.capabilityKey}\n${each.surface}`;
}

/**
 * The getting-started workflows that belong to an account whose own is not
 * at their place (line, key, surface) now: the moves `gettingStartedOwners`
 * implies. Mailer's company web app that shared Automations with
 * `automations.mailer.example.com` keeps its old `automations/getting-started`
 * when it moves to Emails, though Automations' own account now sits first
 * there.
 */
export function ownedGettingStarted<
  Workflow extends {
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly surface: SimulationSurface;
  },
>(
  accounts: readonly GettingStartedAccount[],
  workflows: readonly Workflow[],
): Map<GettingStartedAccount, Workflow> {
  return new Map(
    [...gettingStartedOwners(accounts, workflows)]
      .filter(([workflow, account]) => placeOf(workflow) !== placeOf(account))
      .map(([workflow, account]) => [account, workflow]),
  );
}

/**
 * Which account each getting-started workflow belongs to. In order:
 * `<line>/getting-started-<key>` is the account it names; then a workflow
 * at an account's own place is that account's, unless the account already
 * has the one its key names; then `<line>/getting-started`, the first
 * account's on its line, goes to the oldest account still without one on
 * the same surface. The Workflows list names each one's sign-up from this.
 */
export function gettingStartedOwners<
  Workflow extends {
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly surface: SimulationSurface;
  },
>(
  accounts: readonly GettingStartedAccount[],
  workflows: readonly Workflow[],
): Map<Workflow, GettingStartedAccount> {
  const place = placeOf;
  // By place, so every reader breaks a tie the same way whatever order it
  // listed the workflows in.
  workflows = [...workflows].sort((a, b) =>
    place(a).localeCompare(place(b), 'en'),
  );
  const ownerOf = new Map<Workflow, GettingStartedAccount>();
  const owns = (account: GettingStartedAccount) =>
    [...ownerOf.values()].includes(account);
  for (const workflow of workflows) {
    const named = accounts.find(
      (account) =>
        account.surface === workflow.surface &&
        gettingStartedSuffixOf(workflow.capabilityKey) ===
          `getting-started-${account.accountKey}`,
    );
    if (named !== undefined && !owns(named)) ownerOf.set(workflow, named);
  }
  for (const workflow of workflows) {
    if (ownerOf.has(workflow)) continue;
    const at = accounts.find((account) => place(account) === place(workflow));
    if (at !== undefined && !owns(at)) ownerOf.set(workflow, at);
  }
  // Accounts are oldest first, as `gettingStartedAccounts` returns them.
  for (const account of accounts) {
    if (owns(account)) continue;
    const plain = workflows.find(
      (workflow) =>
        !ownerOf.has(workflow) &&
        workflow.surface === account.surface &&
        gettingStartedSuffixOf(workflow.capabilityKey) === 'getting-started',
    );
    if (plain !== undefined) ownerOf.set(plain, account);
  }
  return ownerOf;
}

/**
 * The company's main line, for what serves the whole company: the line
 * named for the company (its name is the company's, or its key the
 * company's name as a key), else the line research wrote first, by its
 * earliest fact (fact ids are time-ordered). Not the most important line:
 * Mailer's five lines all carry importance 4, and the key order between
 * them put Getting started under Automations rather than Emails.
 */
function mainLineOf(snapshot: BrandVaultSnapshot): string | undefined {
  const companyName = snapshot.company.facts.name?.[0]?.value.text;
  const named =
    companyName === undefined
      ? undefined
      : snapshot.products.find(
          (product) =>
            product.key === mainProductKey(companyName) ||
            (product.facts.name ?? []).some(
              ({ value }) =>
                value.text.toLowerCase() === companyName.toLowerCase(),
            ),
        );
  if (named !== undefined) return named.key;
  // The line with no fact sorts last.
  const firstFact = (product: SnapshotProduct): string =>
    Object.values(product.facts)
      .flatMap((list) => (list ?? []).map(({ id }) => id))
      .sort()[0] ?? '\uffff';
  return [...snapshot.products].sort((a, b) =>
    firstFact(a).localeCompare(firstFact(b), 'en'),
  )[0]?.key;
}

function servedLines(
  surface: SnapshotSurface,
  owner: string | null,
): ReadonlySet<string> | 'every' {
  const named = (surface.facts.belongs_to ?? []).flatMap(({ entity }) =>
    entity?.kind === 'product' ? [entity.key] : [],
  );
  if (named.length > 0) return new Set(named);
  return owner === null ? 'every' : new Set([owner]);
}

function importanceOf(facts: SnapshotFacts): number | null {
  const levels = (facts.importance ?? []).map(({ value }) => value.level);
  return levels.length === 0 ? null : Math.max(...levels);
}

/** More important first; a scored job before an unscored one; then by key (as `topCapabilities`). */
function byImportance(
  a: { readonly importance: number | null; readonly key: string },
  b: { readonly importance: number | null; readonly key: string },
): number {
  if (a.importance !== b.importance) {
    if (a.importance === null) return 1;
    if (b.importance === null) return -1;
    return b.importance - a.importance;
  }
  return a.key.localeCompare(b.key);
}

const JOB_SURFACE_KINDS: ReadonlySet<string> = new Set([
  'web_app',
  'api',
  'cli',
  'mcp_server',
]);

/** Every job the line's record holds: each capability with a job fact. */
function storedJobsOf(line: SnapshotProduct): readonly Job[] {
  return line.capabilities
    .filter(({ facts }) => (facts.job ?? []).length > 0)
    .map(({ key, facts }) => ({
      capabilityKey: key,
      importance: importanceOf(facts),
      doneOn: (facts.done_on ?? []).flatMap(({ entity }) =>
        entity !== undefined && JOB_SURFACE_KINDS.has(entity.kind)
          ? [{ kind: entity.kind as SimulationSurface, key: entity.key }]
          : [],
      ),
      serves: (facts.serves ?? []).flatMap(({ entity }) =>
        entity?.kind === 'situation' ? [entity.key] : [],
      ),
    }));
}

/** A line's five most important jobs, a pending job ranked in among them. */
function jobsOf(
  line: SnapshotProduct,
  pendingJobs: readonly PendingJob[],
): readonly Job[] {
  const stored = storedJobsOf(line);
  const storedKeys = new Set(stored.map(({ capabilityKey }) => capabilityKey));
  const pending = pendingJobs
    .filter(
      ({ productKey, capabilityKey }) =>
        productKey === line.key && !storedKeys.has(capabilityKey),
    )
    .map((job) => ({
      capabilityKey: job.capabilityKey,
      importance: job.importance,
      // A pending job's surfaces are kinds only; its key sorts it among them.
      doneOn: job.surfaces.map((kind) => ({ kind, key: kind })),
      serves: job.serves === null ? [] : [job.serves],
    }));
  return [...stored, ...pending]
    .sort((a, b) =>
      byImportance(
        { importance: a.importance, key: a.capabilityKey },
        { importance: b.importance, key: b.capabilityKey },
      ),
    )
    .slice(0, WORKFLOWS_PER_PRODUCT);
}

/**
 * A line's surfaces, ordered by surface key (no surface kind is named
 * here), and the surface a job done nowhere takes: the one most of the
 * line's jobs are done on; with none on the line, the company's website.
 */
function lineSurfaces(
  jobs: readonly Job[],
  surfaces: readonly SnapshotSurface[],
): {
  readonly lineOrder: readonly SimulationSurface[];
  readonly doneNowhere: SimulationSurface;
} {
  const firstKeyOf = new Map<SimulationSurface, string>();
  for (const { doneOn } of jobs)
    for (const { kind, key } of doneOn) {
      const seen = firstKeyOf.get(kind);
      if (seen === undefined || key.localeCompare(seen) < 0)
        firstKeyOf.set(kind, key);
    }
  const lineOrder = [...firstKeyOf]
    .sort(([, a], [, b]) => a.localeCompare(b))
    .map(([kind]) => kind);
  const counts = new Map<SimulationSurface, number>();
  for (const { doneOn } of jobs)
    for (const kind of new Set(doneOn.map(({ kind }) => kind)))
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const most = lineOrder.reduce<SimulationSurface | undefined>(
    (best, kind) =>
      best === undefined || (counts.get(kind) ?? 0) > (counts.get(best) ?? 0)
        ? kind
        : best,
    undefined,
  );
  const lineFallback = surfaces
    .filter(({ kind }) => JOB_SURFACE_KINDS.has(kind))
    .sort((a, b) => a.key.localeCompare(b.key))[0]?.kind as
    SimulationSurface | undefined;
  return { lineOrder, doneNowhere: most ?? lineFallback ?? 'website' };
}

/**
 * Every job of every line on each surface the mix gives it, as
 * `line\njob\nsurface` (`removedKeyOf`): the surfaces its `done_on` facts
 * name or, for a job done nowhere, the surface `jobQueue` gives it. Rank
 * does not matter: a job outside its line's top five is still the line's
 * job. Generation archives a generated workflow at no such place: its job
 * left the record, or no longer names its surface.
 */
export function jobPlaces(snapshot: BrandVaultSnapshot): ReadonlySet<string> {
  const places = new Set<string>();
  for (const line of snapshot.products) {
    const { doneNowhere } = lineSurfaces(jobsOf(line, []), line.surfaces);
    for (const job of storedJobsOf(line)) {
      const own = new Set(job.doneOn.map(({ kind }) => kind));
      for (const surface of own.size === 0 ? [doneNowhere] : own)
        places.add(removedKeyOf(line.key, job.capabilityKey, surface));
    }
  }
  return places;
}

/**
 * Pass p holds each job on its p-th surface: the named asks first, most
 * important job first, then the pass's unnamed asks. A job's surfaces are
 * listed in the line's surface order starting one further along for each
 * job, so the first pass does not put every job on one surface.
 */
function jobQueue(
  productKey: string,
  jobs: readonly Job[],
  surfaces: readonly SnapshotSurface[],
): MixSlot[] {
  const { lineOrder, doneNowhere } = lineSurfaces(jobs, surfaces);
  const surfacesOf = jobs.map((job, index) => {
    const own = new Set(job.doneOn.map(({ kind }) => kind));
    if (own.size === 0) return [doneNowhere];
    const start = lineOrder.length === 0 ? 0 : index % lineOrder.length;
    return [...lineOrder.slice(start), ...lineOrder.slice(0, start)].filter(
      (kind) => own.has(kind),
    );
  });
  const passes = Math.max(0, ...surfacesOf.map((each) => each.length));
  const queue: MixSlot[] = [];
  for (let pass = 0; pass < passes; pass += 1)
    for (const ask of ['named', 'not_named'] as const)
      jobs.forEach((job, index) => {
        const surface = surfacesOf[index]?.[pass];
        if (surface !== undefined)
          queue.push({
            kind: 'workflow',
            productKey,
            capabilityKey: job.capabilityKey,
            surface,
            ask,
          });
      });
  return queue;
}

/**
 * One standalone ask per situation of the line: by the importance of the
 * most important job that serves it, a situation no job serves after those,
 * then by key.
 */
function standaloneQueue(
  line: SnapshotProduct,
  jobs: readonly Job[],
): MixSlot[] {
  const servedBy = (situationKey: string) => {
    const levels = jobs
      .filter(({ serves }) => serves.includes(situationKey))
      .map(({ importance }) => importance ?? -1);
    return levels.length === 0 ? null : Math.max(...levels);
  };
  return line.situations
    .map(({ key }) => ({ key, importance: servedBy(key) }))
    .sort(byImportance)
    .map(({ key }) => ({
      kind: 'standalone',
      productKey: line.key,
      situationKey: key,
    }));
}

/** One head-to-head per alternative whose `competes_with` names the line, in outside research's order. */
function headToHeadQueue(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): MixSlot[] {
  return snapshot.competitors
    .filter(({ competes_with }) =>
      competes_with.some(({ entity }) => entity?.key === productKey),
    )
    .map(({ key }) => ({
      kind: 'head_to_head',
      productKey,
      competitorKey: key,
    }));
}
