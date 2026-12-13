import {
  attemptReportEnvelope,
  exploreReportSchema,
  gettingInReportSchema,
  jobReportSchema,
  keysReportSchema,
  type AttemptFound,
  type AttemptSaved,
  type BrandAttribute,
  type BrandVaultSnapshot,
  type ExploreReport,
  type GettingInReport,
  type JobReport,
  type KeysReport,
  type SimulationSurface,
  type SnapshotProduct,
} from '@agentrail/contracts';
import type { BrandAttemptKind, BrandAttemptResult } from '@agentrail/db';

import { attemptChecked } from '../research/decider.js';
import {
  hostPathKey,
  type Candidate,
  type CandidateSource,
  type CompanyContext,
  type EntityRef,
} from '../research/candidate.js';
import { accessPathRef, companyRef } from '../research/extraction.js';

/**
 * What attempts found, as facts:
 * each ended attempt with a result becomes candidates whose source is the
 * attempt, and the attempts that had the chance to see their scope's values
 * become `attemptChecked` keys, so the scoped decide retires what a later
 * attempt of the same scope no longer states. Pure: the caller reads the
 * rows, the record and the cited network lines.
 */

/** One ended attempt with a result, as the scoped decide weighs it. */
export interface WeighedAttempt {
  readonly id: string;
  readonly kind: BrandAttemptKind;
  readonly productKey: string | null;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
  readonly result: BrandAttemptResult;
  readonly endedAt: string;
  /** The stored envelope, parsed again here with the kind's schema. */
  readonly report: unknown;
}

export interface AttemptCandidates {
  readonly candidates: readonly Candidate[];
  /** `attemptChecked` keys of the attempts that could see their scope. */
  readonly checked: readonly string[];
}

const envelopes = {
  getting_in: attemptReportEnvelope(gettingInReportSchema),
  keys: attemptReportEnvelope(keysReportSchema),
  explore: attemptReportEnvelope(exploreReportSchema),
  job: attemptReportEnvelope(jobReportSchema),
} as const;

/** `stoppedReason`s of getting in that the record's `blocker` names. */
const BLOCKERS: Partial<
  Record<
    NonNullable<GettingInReport['stoppedReason']>,
    'captcha' | 'phone' | 'card' | 'waitlist' | 'sales'
  >
> = {
  captcha: 'captcha',
  phone: 'phone',
  card: 'card',
  invite_or_waitlist: 'waitlist',
  sales_only: 'sales',
};

/** Getting in's sign-in methods that the record's `login_method` names. */
const LOGIN_METHODS: Partial<
  Record<
    NonNullable<GettingInReport['method']>,
    'password' | 'email_link' | 'sso'
  >
> = { password: 'password', email_link: 'email_link', sso: 'sso' };

export function attemptCandidates(input: {
  readonly attempts: readonly WeighedAttempt[];
  readonly snapshot: BrandVaultSnapshot;
  readonly company: CompanyContext;
  /** Each surface a keys or getting-in attempt saved a credential for, by its entity id. */
  readonly savedSurfaces: ReadonlyMap<string, EntityRef>;
  /** A done web-app job's outcome request, `POST /emails`, by attempt id. */
  readonly outcomeRequests: ReadonlyMap<string, string>;
  /**
   * The web-app explores whose every line the inside job lister answered in
   * this decide. Only those check their scope: the jobs listed from an
   * explore carry its scope, and a lister that was dropped or failed
   * restated none of them, so it must delete none.
   */
  readonly listedExplores: ReadonlySet<string>;
}): AttemptCandidates {
  // Newest first within each scope: an attempt's values count until a newer
  // attempt of its scope had the chance to see them. An
  // older row not weighed yet (its run failed before its decide) then adds
  // nothing, so it cannot restate what the newer one retired.
  const groups = new Map<string, WeighedAttempt[]>();
  for (const attempt of input.attempts) {
    const key = [
      attempt.kind,
      attempt.productKey,
      attempt.capabilityKey,
      attempt.surface,
    ].join('|');
    groups.set(key, [...(groups.get(key) ?? []), attempt]);
  }
  const candidates: Candidate[] = [];
  const checked = new Set<string>();
  for (const group of groups.values()) {
    const newestFirst = group.toSorted(
      (a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt),
    );
    for (const attempt of newestFirst) {
      const found = foundOf(input, attempt);
      if (found === undefined) continue;
      candidates.push(...found.candidates);
      if (found.checks) {
        checked.add(
          attemptChecked({
            kind: attempt.kind,
            productKey: attempt.productKey,
            capabilityKey: attempt.capabilityKey,
            surface: attempt.surface,
          }),
        );
        break;
      }
    }
  }
  return { candidates, checked: [...checked] };
}

/** What one attempt's report states, by its kind. */
function foundOf(
  input: Parameters<typeof attemptCandidates>[0],
  attempt: WeighedAttempt,
): Found | undefined {
  const source: CandidateSource = {
    kind: 'attempt',
    attemptId: attempt.id,
    excerpt: null,
  };
  switch (attempt.kind) {
    case 'explore': {
      const agent = envelopes.explore.parse(attempt.report).agent;
      return agent === null
        ? undefined
        : exploreFacts(input, attempt, agent, source);
    }
    case 'job': {
      const agent = envelopes.job.parse(attempt.report).agent;
      return agent === null
        ? undefined
        : jobFacts(input, attempt, agent, source);
    }
    case 'getting_in': {
      const envelope = envelopes.getting_in.parse(attempt.report);
      return envelope.agent === null
        ? undefined
        : gettingInFacts(
            input,
            attempt,
            envelope.agent,
            envelope.saved,
            source,
          );
    }
    case 'keys': {
      const envelope = envelopes.keys.parse(attempt.report);
      return envelope.agent === null
        ? undefined
        : keysFacts(input, envelope.agent, envelope.saved, source);
    }
  }
}

interface Found {
  readonly candidates: readonly Candidate[];
  /** The attempt had the chance to see its scope's values. */
  readonly checks: boolean;
}

function fact(
  entity: EntityRef,
  attribute: BrandAttribute,
  value: Readonly<Record<string, unknown>>,
  link: EntityRef | null,
  source: CandidateSource,
): Candidate {
  return { entity, attribute, value, link, source };
}

/** The line, with the company's surfaces after its own, as every task reads it. */
function lineOf(
  snapshot: BrandVaultSnapshot,
  productKey: string | null,
): SnapshotProduct | undefined {
  if (productKey === null) return snapshot.company;
  const product = snapshot.products.find(({ key }) => key === productKey);
  return (
    product && {
      ...product,
      surfaces: [...product.surfaces, ...snapshot.company.surfaces],
    }
  );
}

/** The first surface of a kind on the line, the company's after the line's. */
function surfaceRef(
  line: SnapshotProduct | undefined,
  kind: SimulationSurface,
): EntityRef | undefined {
  const surface = line?.surfaces.find((one) => one.kind === kind);
  return surface && { kind: surface.kind, key: surface.key };
}

/** The line itself, or the company for a surface filed under it. */
function ownerRef(
  company: CompanyContext,
  productKey: string | null,
): EntityRef {
  return productKey === null
    ? companyRef(company)
    : { kind: 'product', key: productKey };
}

function exploreFacts(
  input: Parameters<typeof attemptCandidates>[0],
  attempt: WeighedAttempt,
  report: ExploreReport,
  source: CandidateSource,
): Found {
  // Covered: every entry of the navigation opened; a report that
  // left some unopened adds what it saw and retires nothing.
  const checks =
    report.result === 'done' &&
    report.notOpened.length === 0 &&
    (attempt.surface !== 'web_app' || input.listedExplores.has(attempt.id));
  if (report.result !== 'done') return { candidates: [], checks };
  const line = lineOf(input.snapshot, attempt.productKey);
  const owner = ownerRef(input.company, attempt.productKey);
  const candidates =
    attempt.surface === 'web_app'
      ? webAppFacts(line, owner, report, source)
      : attempt.surface === 'mcp_server'
        ? mcpFacts(line, report, source)
        : attempt.surface === 'cli'
          ? cliFacts(line, owner, report, source)
          : [];
  return { candidates, checks };
}

/** A section's page per section; a plan limit per section behind a plan. */
function webAppFacts(
  line: SnapshotProduct | undefined,
  owner: EntityRef,
  report: ExploreReport,
  source: CandidateSource,
): Candidate[] {
  const known = surfaceRef(line, 'web_app');
  const webApp = known ?? hostSurface(report.sections[0]?.url);
  if (webApp === undefined) return [];
  // A web app the record did not hold is filed under the explored line.
  const filed =
    known === undefined ? [fact(webApp, 'belongs_to', {}, owner, source)] : [];
  return [
    ...filed,
    ...report.sections.flatMap((section) => [
      fact(
        webApp,
        'key_page',
        { url: section.url, purpose: section.purpose },
        null,
        source,
      ),
      ...(section.needsPlan
        ? [
            fact(
              owner,
              'plan_limit',
              { text: `${section.name} (${section.url})` },
              null,
              source,
            ),
          ]
        : []),
    ]),
  ];
}

/** Each tool the server listed. Resources and prompts have no attribute. */
function mcpFacts(
  line: SnapshotProduct | undefined,
  report: ExploreReport,
  source: CandidateSource,
): Candidate[] {
  const server = surfaceRef(line, 'mcp_server');
  if (server === undefined) return [];
  return report.tools.map((tool) =>
    fact(server, 'tool_name', { name: tool.name }, null, source),
  );
}

/**
 * How the CLI is installed, its binary and its commands; a CLI the record
 * did not hold is keyed by its binary and filed under the explored line.
 * Its login stays in the report: the explorer writes it in its own words,
 * and `login_method` takes only a closed value.
 */
function cliFacts(
  line: SnapshotProduct | undefined,
  owner: EntityRef,
  report: ExploreReport,
  source: CandidateSource,
): Candidate[] {
  const known = surfaceRef(line, 'cli');
  const cli: EntityRef | undefined =
    known ??
    (report.cli === null
      ? undefined
      : { kind: 'cli', key: report.cli.binary.trim() });
  if (cli === undefined) return [];
  return [
    ...(known === undefined
      ? [fact(cli, 'belongs_to', {}, owner, source)]
      : []),
    ...(report.cli === null
      ? []
      : [
          fact(
            cli,
            'install_command',
            { command: report.cli.install },
            null,
            source,
          ),
          fact(cli, 'binary', { name: report.cli.binary }, null, source),
        ]),
    ...report.commands.map((command) =>
      fact(cli, 'cli_command', { command: command.command }, null, source),
    ),
  ];
}

/** A web app the record did not name, keyed by the host it was explored on. */
function hostSurface(url: string | undefined): EntityRef | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined;
  const key = hostPathKey(new URL(url).origin);
  return key === null ? undefined : { kind: 'web_app', key };
}

/** The last step's path of the kind the surface takes. */
function lastFound(
  report: JobReport,
  surface: SimulationSurface,
): AttemptFound | undefined {
  const kind = FOUND_KIND[surface];
  return report.steps
    .flatMap(({ found }) => (found === null ? [] : [found]))
    .filter((found) => found.kind === kind)
    .at(-1);
}

const FOUND_KIND: Partial<Record<SimulationSurface, AttemptFound['kind']>> = {
  web_app: 'browser',
  api: 'request',
  cli: 'command',
  mcp_server: 'mcp_call',
};

/** The `operation` value a path is written as. */
function operationOf(
  found: AttemptFound,
  request: string | undefined,
): Readonly<Record<string, string>> {
  switch (found.kind) {
    case 'request':
      return { op: `${found.method.toUpperCase()} ${found.path}` };
    case 'command':
      return { op: [found.binary, ...found.args].join(' ') };
    case 'mcp_call':
      return { op: found.tool };
    case 'browser':
      return {
        page: `${found.host}${found.path}`,
        action: found.control,
        request: request ?? '',
      };
  }
}

function jobFacts(
  input: Parameters<typeof attemptCandidates>[0],
  attempt: WeighedAttempt,
  report: JobReport,
  source: CandidateSource,
): Found | undefined {
  const { productKey, capabilityKey, surface } = attempt;
  if (productKey === null || capabilityKey === null || surface === null)
    return undefined;
  const line = lineOf(input.snapshot, productKey);
  // A pair whose job has no `job` fact writes no facts: a job a person
  // added in a sentence lives on its workflow only.
  const job = line?.capabilities.find(({ key }) => key === capabilityKey);
  if (job === undefined || (job.facts.job ?? []).length === 0) return undefined;
  const capability: EntityRef = { kind: 'capability', key: capabilityKey };
  const checks =
    report.result === 'done' ||
    report.result === 'located' ||
    (report.result === 'not_made' &&
      report.notMadeReason === 'not_offered_here');
  const out: Candidate[] = [];
  const onSurface = surfaceRef(line, surface);
  if (
    onSurface !== undefined &&
    (report.result === 'done' || report.result === 'located')
  ) {
    const found = lastFound(report, surface);
    if (found !== undefined)
      out.push(
        fact(
          capability,
          'operation',
          operationOf(
            found,
            report.result === 'done'
              ? input.outcomeRequests.get(attempt.id)
              : undefined,
          ),
          onSurface,
          source,
        ),
      );
    out.push(fact(capability, 'done_on', {}, onSurface, source));
  }
  if (report.neededFirst !== null)
    out.push(
      fact(
        capability,
        'needs_first',
        { text: report.neededFirst },
        null,
        source,
      ),
    );
  if (
    report.result === 'stopped' &&
    report.stoppedReason === 'paid_plan' &&
    report.stoppedBy !== null
  )
    out.push(
      fact(
        { kind: 'product', key: productKey },
        'plan_limit',
        { text: report.stoppedBy },
        null,
        source,
      ),
    );
  return { candidates: out, checks };
}

function gettingInFacts(
  input: Parameters<typeof attemptCandidates>[0],
  attempt: WeighedAttempt,
  report: GettingInReport,
  saved: readonly AttemptSaved[],
  source: CandidateSource,
): Found {
  const company = companyRef(input.company);
  const out: Candidate[] = [];
  // The surfaces the attempt saved its credential on: its facts go there,
  // the entity the login is read from. A sign-up page's URL keys an entity
  // unless something was saved and none of it on a web app: a product that
  // signs up over its API (JobBoard's `jobboard.example/api/members`, its key
  // saved on the API) would otherwise get a sign-up surface with no
  // credential, a getting-in target, since getting in targets sign-up
  // surfaces only when no web app is held. There the URL is dropped:
  // `sign_up_url` lives on a sign-up surface only (brand-vault design fact
  // table). A login saved on a web app (Mailer) keeps its sign-up page.
  const savedOn = (kind: 'sign_up' | 'web_app') =>
    saved
      .map(({ surfaceEntityId }) => input.savedSurfaces.get(surfaceEntityId))
      .find((entity) => entity?.kind === kind);
  const signUpKey =
    report.signUpUrl === null ? null : hostPathKey(report.signUpUrl);
  const savedElsewhere = saved.length > 0 && savedOn('web_app') === undefined;
  const signUp: EntityRef | undefined =
    savedOn('sign_up') ??
    (signUpKey === null || savedElsewhere
      ? undefined
      : { kind: 'sign_up', key: signUpKey });
  if (report.result === 'done') {
    if (signUp !== undefined && report.signUpUrl !== null)
      out.push(
        fact(signUp, 'belongs_to', {}, company, source),
        fact(signUp, 'sign_up_url', { url: report.signUpUrl }, null, source),
      );
    const signedIn =
      report.signedIn?.surface === 'web_app' &&
      URL.canParse(report.signedIn.url)
        ? new URL(report.signedIn.url)
        : undefined;
    // Filed under the line when the record does not hold it, whether the
    // entity came from the saved login or from the signed-in page: a web app
    // with no `belongs_to` is in no snapshot.
    const knownWebApp = surfaceRef(
      lineOf(input.snapshot, attempt.productKey),
      'web_app',
    );
    const webApp =
      savedOn('web_app') ??
      knownWebApp ??
      (signedIn === undefined ? undefined : hostSurface(signedIn.origin));
    if (webApp !== undefined && signedIn !== undefined)
      out.push(
        fact(webApp, 'host', { host: signedIn.hostname }, null, source),
        // A web app the record did not hold is filed under its line.
        ...(knownWebApp === undefined
          ? [
              fact(
                webApp,
                'belongs_to',
                {},
                ownerRef(input.company, attempt.productKey),
                source,
              ),
            ]
          : []),
      );
    const method =
      report.method === null ? undefined : LOGIN_METHODS[report.method];
    if (webApp !== undefined && method !== undefined)
      out.push(fact(webApp, 'login_method', { method }, null, source));
  }
  const blocker =
    report.result === 'stopped' && report.stoppedReason !== null
      ? BLOCKERS[report.stoppedReason]
      : undefined;
  if (blocker !== undefined && signUp !== undefined)
    out.push(
      fact(signUp, 'belongs_to', {}, company, source),
      fact(signUp, 'blocker', { kind: blocker }, null, source),
    );
  // Only a sign-up restates the sign-up page, the host and the method: a
  // sign-in with a stored login (every weekly run) sees none of them, so
  // checking it would retire what the sign-up found.
  return {
    candidates: out,
    checks: report.result === 'done' && report.mode === 'signed_up',
  };
}

function keysFacts(
  input: Parameters<typeof attemptCandidates>[0],
  report: KeysReport,
  saved: readonly AttemptSaved[],
  source: CandidateSource,
): Found {
  const out: Candidate[] = [];
  if (report.result === 'done') {
    for (const entry of saved) {
      const surface = input.savedSurfaces.get(entry.surfaceEntityId);
      const how = entry.howSupplied;
      if (surface === undefined || how === null) continue;
      if (how.as === 'variable')
        out.push(
          fact(surface, 'key_variable', { name: how.name }, null, source),
        );
      if (how.as === 'header' && how.scheme !== undefined)
        out.push(
          fact(surface, 'auth_scheme', { scheme: how.scheme }, null, source),
        );
    }
    const madeAt = report.madeAt;
    const step =
      madeAt === null
        ? undefined
        : report.steps.findLast(({ where }) => where.includes(madeAt));
    if (madeAt !== null && step !== undefined) {
      const access = accessPathRef(input.company);
      out.push(
        fact(access, 'belongs_to', {}, companyRef(input.company), source),
        fact(
          access,
          'key_location',
          { url: madeAt, text: step.saw },
          null,
          source,
        ),
      );
    }
  }
  // Only a key made now restates how it is supplied and where it was made;
  // a stored key that still works states neither.
  return {
    candidates: out,
    checks: report.result === 'done' && report.mode === 'key_made',
  };
}
