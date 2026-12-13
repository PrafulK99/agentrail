import { randomInt } from 'node:crypto';
import {
  GETTING_IN_STOPPED_REASONS,
  gettingInReportSchema,
  type AttemptRecorderInput,
  type GettingInReport,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import type { BrandDiscoveryRole } from '../../../plugins/config.js';
import {
  AgentMailUnavailableError,
  type SimulationInbox,
} from '../../../ports/simulation-inbox.js';
import { InvariantViolationError } from '../../../errors/index.js';
import { signInStepPrompt } from '../../../prompts/brand-vaults/sign-in-step.js';
import { signUpAgentPrompt } from '../../../prompts/brand-vaults/sign-up-agent.js';
import {
  deleteLoginFromAttempt,
  readBrowserState,
  readTestCredential,
} from '../../simulation-credentials/index.js';
import type { AttemptRow, AttemptScope } from './attempt-repository.js';
import { hostOfKey } from './keys-repository.js';
import type { AttemptKindEntry, AttemptTask } from './attempt-tasks.js';
import {
  gettingInRequestedEvent,
  type GettingInRequested,
  type GettingInRequestedEvent,
} from './attempt-events.js';
import {
  findWebsite,
  hasSurfaceWithoutCredential,
  listGettingInRows,
  listGettingInSurfaces,
  listLiveCredentialKinds,
  type GettingInCredential,
  type GettingInRow,
  type GettingInSurface,
} from './getting-in-repository.js';

/**
 * Getting in: which surfaces it targets, and for
 * each one the first line of the ladder that matches. Code decides; a model
 * never chooses between signing up, signing in and recovering. Pure, except
 * the task builder at the end, which reads the rows and the secrets inside
 * the attempt's start step and returns them only to that step.
 */

/**
 * Where getting in tries to be signed in: the website, while the record holds
 * no surface an account can live on; else a web app or a sign-up surface.
 */
export type GettingInTarget =
  | { readonly kind: 'website'; readonly url: string }
  | {
      readonly kind: 'web_app' | 'sign_up';
      readonly surface: GettingInSurface;
    };

/**
 * How an attempt row names its target: `surface` is
 * the target's kind and `product_key` the line the surface belongs to, so
 * the row needs no column of its own.
 */
export function rowNameOf(target: GettingInTarget): {
  readonly surface: 'website' | 'web_app' | 'sign_up';
  readonly productKey: string | null;
} {
  return target.kind === 'website'
    ? { surface: 'website', productKey: null }
    : { surface: target.kind, productKey: target.surface.productKey };
}

/** The target a row was opened for, as the record holds it now. */
export function targetOfRow(
  row: Pick<GettingInRow, 'surface' | 'productKey'>,
  website: string | null,
  surfaces: readonly GettingInSurface[],
): GettingInTarget | undefined {
  if (row.surface === 'website')
    return website === null ? undefined : { kind: 'website', url: website };
  const surface = surfaces.find(
    (one) => one.kind === row.surface && one.productKey === row.productKey,
  );
  return surface === undefined ? undefined : { kind: surface.kind, surface };
}

/**
 * The getting-in rows that speak for a target, newest first: those opened for
 * it, and those opened at the website before any surface existed (a sign-up
 * at website entry saved the login this surface now holds).
 */
export function rowsFor(
  target: GettingInTarget,
  rows: readonly GettingInRow[],
): GettingInRow[] {
  const name = rowNameOf(target);
  return rows.filter(
    (row) =>
      row.surface === 'website' ||
      (row.surface === name.surface && row.productKey === name.productKey),
  );
}

const storedAgentSchema = z.object({ agent: gettingInReportSchema.nullable() });

/** The agent's part of an ended row's report; null when it never reported. */
export function agentOf(row: GettingInRow): GettingInReport | null {
  if (row.report === null) return null;
  const parsed = storedAgentSchema.safeParse(row.report);
  // Every stored report was parsed with this schema before it was written.
  if (!parsed.success)
    throw new InvariantViolationError(
      `getting-in attempt ${row.id} holds a report that is not its shape`,
    );
  return parsed.data.agent;
}

/** The refusals after which an invitation to our address can follow. */
export const INVITE_REASONS = [
  'network_blocked',
  'invite_or_waitlist',
  'work_email',
  'plus_rejected',
  'mail_domain_rejected',
  'sso_only',
  'sales_only',
  'mail_not_arrived',
  'account_gone',
  'no_sign_up',
] as const satisfies readonly (
  (typeof GETTING_IN_STOPPED_REASONS)[number] | 'no_sign_up'
)[];

/** Why an ended row was refused, or null when it was not. */
export function refusalOf(
  row: GettingInRow,
): (typeof GETTING_IN_STOPPED_REASONS)[number] | 'no_sign_up' | null {
  if (row.result === 'stopped') return agentOf(row)?.stoppedReason ?? null;
  if (row.result === 'not_made') return agentOf(row)?.notMadeReason ?? null;
  return null;
}

/**
 * The targets, in turn: one surface when the event names it; the
 * website at website entry; for an invitation the refused targets; otherwise
 * the web apps, else the sign-up surfaces, one per site (`oneAccountPerSite`),
 * else the website again unless it already ended "no account to make".
 */
export function targetsOf(input: {
  readonly reason: GettingInRequested['reason'];
  readonly surfaceEntityId: string | undefined;
  readonly website: string | null;
  readonly surfaces: readonly GettingInSurface[];
  readonly credentials: readonly GettingInCredential[];
  readonly rows: readonly GettingInRow[];
}): GettingInTarget[] {
  const website: GettingInTarget[] =
    input.website === null ? [] : [{ kind: 'website', url: input.website }];
  if (input.surfaceEntityId !== undefined) {
    const named = input.surfaces.find(
      (one) => one.id === input.surfaceEntityId,
    );
    return named === undefined ? [] : [{ kind: named.kind, surface: named }];
  }
  if (input.reason === 'website_saved') return website;
  const webApps = input.surfaces.filter((one) => one.kind === 'web_app');
  const signUps = input.surfaces.filter((one) => one.kind === 'sign_up');
  const found: GettingInTarget[] = oneAccountPerSite(
    webApps.length > 0 ? webApps : signUps,
    input.surfaces,
    input.credentials,
  ).map((surface) => ({ kind: surface.kind, surface }));
  if (input.reason === 'invite_sent') {
    const refused = (found.length > 0 ? found : website).filter((target) => {
      const newest = rowsFor(target, input.rows).find((row) => row.endedAt);
      return newest !== undefined && refusalOf(newest) !== null;
    });
    return refused;
  }
  if (found.length > 0) return found;
  // "No account to make" holds while it is the website's newest ending
  // (rows are newest first): a later attempt that ended with a failure of
  // ours is tried again, as the access read's `could_not_check` says.
  const newestWebsite = input.rows.find(
    (row) => row.surface === 'website' && row.endedAt !== null,
  );
  return newestWebsite?.result === 'not_made' ? [] : website;
}

/**
 * One target per site, the surface holding a login there (ours or a
 * person's) when one does, else the first. A site is a registrable domain,
 * read with the Public Suffix List's private section (`registrableDomain`,
 * as the web-app job's product hosts): a sign-up on `mailer.example.com` and the
 * dashboard at `app.mailer.example.com` are one account, while `acme.example.com` and
 * `other.example.com` are two. A product is one account wherever research
 * files its pages: JobBoard's login lives on `sign_up:gigs.example.org`, and its
 * `gigs.example.org/api/members` and `gigs.example.org/docs/getting-started` sign-up
 * surfaces give that one target, which signs in and never makes a second
 * account. With no login on the site yet, the first surface signs up and
 * the rest wait for the next run, which finds the login it saved. Every
 * later read (the access state, keys' and the explorer's line login,
 * `account_gone`'s delete) sees the surface that holds the login.
 */
function oneAccountPerSite(
  candidates: readonly GettingInSurface[],
  surfaces: readonly GettingInSurface[],
  credentials: readonly GettingInCredential[],
): GettingInSurface[] {
  const holders = new Set(
    credentials
      .filter((one) => one.kind !== 'api_key')
      .map((one) => one.surfaceEntityId),
  );
  const bySite = new Map<string, GettingInSurface>();
  for (const surface of candidates) {
    const site = siteOfKey(surface.key);
    if (bySite.has(site)) continue;
    bySite.set(
      site,
      holders.has(surface.id)
        ? surface
        : (surfaces.find(
            (one) => holders.has(one.id) && siteOfKey(one.key) === site,
          ) ?? surface),
    );
  }
  return [...bySite.values()];
}

/** A surface key's site; its host when it has no registrable domain (an IP). */
export function siteOfKey(key: string): string {
  const host = hostOfKey(key);
  return registrableDomain(host, { privateSuffixes: true }) ?? host;
}

/** What a site's login holder holds, for `siteLoginOf`. */
export interface SiteLogin {
  /** Made by one of our attempts; false for a person's. */
  readonly ours: boolean;
  readonly hasState: boolean;
}

/**
 * The login a surface with none of its own signs in with on its site
 * (getting in signs one account in per site), the same for an attempt
 * (`attemptAccess`) and a run (`assignment-building`): a person's login
 * holding a state, else ours holding one, as a person's credential wins;
 * then, only where a password signs in (a run's one-page sign-in), a
 * person's with no state. Ours with no state is never picked: getting in
 * is renewing it.
 */
export function siteLoginOf<Holder extends { readonly key: string }>(
  site: string,
  holders: readonly Holder[],
  loginOf: (holder: Holder) => SiteLogin | undefined,
  options: { readonly passwordSignIn: boolean },
): Holder | undefined {
  const onSite = holders.flatMap((holder) => {
    if (siteOfKey(holder.key) !== site) return [];
    const login = loginOf(holder);
    return login === undefined ? [] : [{ holder, login }];
  });
  const pick = (ours: boolean, hasState: boolean) =>
    onSite.find(
      ({ login }) => login.ours === ours && login.hasState === hasState,
    )?.holder;
  return (
    pick(false, true) ??
    pick(true, true) ??
    (options.passwordSignIn ? pick(false, false) : undefined)
  );
}

export type GettingInChoice =
  /** The product's own "try again later" has not passed: no task. */
  | { readonly kind: 'waiting'; readonly until: string }
  /**
   * No login is held and this getting in may not make an account (only
   * workspace creation, the first research and a person's ask may), or the
   * target was refused and only a person's "I've sent the invite" tries a
   * refusal again: no task.
   */
  | { readonly kind: 'skipped' }
  | {
      readonly kind: 'sign_in';
      readonly role: Extract<BrandDiscoveryRole, 'signInStep'>;
      readonly surfaceEntityId: string;
      /** Only for our login on this workspace's address. */
      readonly recovery: boolean;
      /** The inbox-owned address to read sign-in codes from, or null for an external email. */
      readonly mailAddress: string | null;
      readonly tools: AttemptRecorderInput['tools'];
    }
  | {
      readonly kind: 'sign_up';
      readonly role: Extract<BrandDiscoveryRole, 'signUpAgent'>;
      /** The earlier try ended with no mail: a confirmation may be waiting. */
      readonly mailWaiting: boolean;
      /**
       * A person says they invited our address: the invitation is read from
       * the mail, and none arriving is mail_not_arrived.
       */
      readonly invitationSent: boolean;
      readonly tools: AttemptRecorderInput['tools'];
    };

/**
 * Whether `login` lands in the same AgentMail inbox as `workspaceAddress`:
 * either the base inbox itself (`agentrail@agentmail.to`) or any subaddress
 * of it (`agentrail+<tag>@agentmail.to`).
 */
export function isInventoryAddress(
  login: string,
  workspaceAddress: string,
): boolean {
  const split = (email: string) => {
    const at = email.lastIndexOf('@');
    if (at <= 0) return null;
    const local = email.slice(0, at).toLowerCase();
    const domain = email.slice(at + 1).toLowerCase();
    const plus = local.indexOf('+');
    return { base: plus === -1 ? local : local.slice(0, plus), domain };
  };
  const a = split(login.trim());
  const b = split(workspaceAddress.trim());
  return a !== null && b !== null && a.base === b.base && a.domain === b.domain;
}

const ALL_TOOLS: AttemptRecorderInput['tools'] = [
  'report',
  'read_mail',
  'save_credential',
];

/**
 * The ladder for one target: the first line that matches. `rows` are
 * the target's rows (`rowsFor`), newest first; an unended one (the attempt
 * being built) is skipped.
 */
export function choose(input: {
  readonly target: GettingInTarget;
  readonly credentials: readonly GettingInCredential[];
  readonly rows: readonly GettingInRow[];
  readonly address: string;
  readonly now: Date;
  /** Why getting in runs; absent from the validation command. */
  readonly reason?: GettingInRequested['reason'] | undefined;
  /** Whether this getting in may make an account where no login is held. */
  readonly canSignUp: boolean;
  /** The target's state is refused (`targetStateOf`). */
  readonly refused: boolean;
}): GettingInChoice {
  const ended = input.rows.filter((row) => row.endedAt !== null);
  const waitUntil = ended[0] ? agentOf(ended[0])?.waitUntil : null;
  if (waitUntil && new Date(waitUntil) > input.now)
    return { kind: 'waiting', until: waitUntil };
  const credential =
    input.target.kind === 'website'
      ? undefined
      : input.credentials.find(
          (one) =>
            input.target.kind !== 'website' &&
            one.surfaceEntityId === input.target.surface.id &&
            one.kind !== 'api_key',
        );
  if (credential !== undefined) {
    const ownAddress =
      credential.login?.toLowerCase() === input.address.toLowerCase();
    const inInventory =
      credential.login !== null &&
      isInventoryAddress(credential.login, input.address);
    const recovery = credential.madeInAttemptId !== null && ownAddress;
    return {
      kind: 'sign_in',
      role: 'signInStep',
      surfaceEntityId: credential.surfaceEntityId,
      recovery,
      mailAddress: inInventory
        ? credential.login
        : credential.kind === 'emailed_code'
          ? (credential.login ?? input.address)
          : null,
      // A customer's external address gets no mail tool: its codes and reset
      // mail go to them (§5.2). Any login under our AgentMail inbox inventory
      // (base inbox or any subaddress) can read emailed sign-in codes (e.g.
      // Clerk Device Trust) whoever saved it; password recovery stays
      // restricted to accounts our own attempts made.
      tools:
        recovery || credential.kind === 'emailed_code'
          ? ALL_TOOLS
          : inInventory
            ? ['report', 'read_mail']
            : ['report'],
    };
  }
  // Only a person changes a refusal (an invitation, a stored login): trying
  // it again on its own is a paid run that ends the same way (shopco.example,
  // 2026-11-29 and -30: three sso_only stops in a row).
  if (input.refused && input.reason !== 'invite_sent')
    return { kind: 'skipped' };
  // A second account is never made: a refresh, a renewal or a later
  // discovery signs in with the login we hold, or does nothing (2026-11-30:
  // the weekly refresh signed up wherever no login was found).
  if (!input.canSignUp) return { kind: 'skipped' };
  return {
    kind: 'sign_up',
    role: 'signUpAgent',
    mailWaiting:
      ended[0] !== undefined && refusalOf(ended[0]) === 'mail_not_arrived',
    invitationSent: input.reason === 'invite_sent',
    tools: ALL_TOOLS,
  };
}

function invitesMail(row: GettingInRow): boolean {
  const reason = refusalOf(row);
  return reason !== null && INVITE_REASONS.some((one) => one === reason);
}

/** Read from a minute before the attempt began (AgentMail stamps whole seconds). */
export const MAIL_SLACK_MS = 60_000;

/**
 * Where an attempt's mail window starts. The row keeps no
 * start reason (the mail route has only the row), so the previous attempt
 * on the same target says it: after `mail_not_arrived`, from that attempt's
 * start, so a late confirmation is used; after a refusal an invitation can
 * solve, from its end, so an invitation sent since is read whatever the
 * reason; otherwise from this attempt's own start, less the slack.
 */
export function windowStartOf(
  attempt: Pick<GettingInRow, 'id' | 'startedAt'>,
  targetRows: readonly GettingInRow[],
): Date {
  const previous = targetRows.find(
    (row) => row.id !== attempt.id && row.endedAt !== null,
  );
  if (previous?.endedAt) {
    if (refusalOf(previous) === 'mail_not_arrived') return previous.startedAt;
    if (invitesMail(previous)) return previous.endedAt;
  }
  return new Date(attempt.startedAt.getTime() - MAIL_SLACK_MS);
}

/** Everything the ladder reads for one workspace, in one place. */
export interface GettingInRecord {
  readonly website: string | null;
  readonly surfaces: readonly GettingInSurface[];
  readonly credentials: readonly GettingInCredential[];
  readonly rows: readonly GettingInRow[];
  /** A surface of any kind that takes a credential has none. */
  readonly surfaceWithoutCredential: boolean;
}

/**
 * One read after another: the executor may be a transaction (the report's
 * check runs in the one that ends the row), which takes no parallel queries.
 */
export async function readGettingInRecord(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<GettingInRecord> {
  const website = await findWebsite(executor, scope);
  const surfaces = await listGettingInSurfaces(executor, scope);
  const credentials = await listLiveCredentialKinds(executor, scope);
  const rows = await listGettingInRows(executor, scope);
  const surfaceWithoutCredential = await hasSurfaceWithoutCredential(
    executor,
    scope,
  );
  return { website, surfaces, credentials, rows, surfaceWithoutCredential };
}

/** The attempt row's target and its ladder line, as the record stands now. */
export function choiceOfRow(
  row: Pick<AttemptRow, 'id' | 'product_key' | 'surface'>,
  record: GettingInRecord,
  address: string,
  now: Date,
  request: {
    readonly reason?: GettingInRequested['reason'] | undefined;
    readonly canSignUp: boolean;
  },
):
  | {
      readonly target: GettingInTarget;
      readonly rows: GettingInRow[];
      readonly choice: GettingInChoice;
    }
  | undefined {
  const target = targetOfRow(
    { surface: row.surface, productKey: row.product_key },
    record.website,
    record.surfaces,
  );
  if (target === undefined) return undefined;
  const rows = rowsFor(target, record.rows);
  return {
    target,
    rows,
    choice: choose({
      target,
      credentials: record.credentials,
      rows: rows.filter((one) => one.id !== row.id),
      address,
      now,
      reason: request.reason,
      canSignUp: request.canSignUp,
      // The open already chose this target; a refusal is never this row's.
      refused: false,
    }),
  };
}

/**
 * The validation settings of the access design (§14): 30 turns, fifteen
 * minutes, a minute's wait for mail. The product's own numbers replace them
 * from what the first measured runs show.
 */
const MAX_TURNS = 30;
export const GETTING_IN_TIME_BUDGET_MS = 15 * 60_000;
export const MAIL_WAIT_MS = 60_000;

/** The name and company the sign-up agent types (interface decisions B). */
const ACCOUNT_NAME = 'Agentrail Test';
const ACCOUNT_COMPANY = 'Agentrail';

const LETTERS = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SYMBOLS = '!#%+=?';

/** 24 random characters: letters, digits and two symbols (§5.1). */
export function accountPassword(): string {
  const pick = (from: string) => from.charAt(randomInt(from.length));
  const characters = [
    ...Array.from({ length: 18 }, () => pick(LETTERS)),
    ...Array.from({ length: 4 }, () => pick(DIGITS)),
    pick(SYMBOLS),
    pick(SYMBOLS),
  ];
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1);
    [characters[index], characters[other]] = [
      characters[other] ?? '',
      characters[index] ?? '',
    ];
  }
  return characters.join('');
}

/** A surface's address as the agent opens it. */
function urlOf(surface: GettingInSurface): string {
  return `https://${surface.key}`;
}

/**
 * The `getting_in` kind's entry in the attempt registry (§6.6): the ladder
 * picks the prompt and the tools; the start step resolves the secrets.
 */
export function gettingInKind(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly tokenKey: Buffer;
  /** Absent where no AgentMail key is set: getting in cannot start there. */
  readonly inbox: SimulationInbox | undefined;
  readonly now?: () => Date;
}): AttemptKindEntry<'getting_in'> {
  const now = deps.now ?? (() => new Date());
  const scopeOf = (row: AttemptRow) => ({
    orgId: row.org_id,
    workspaceId: row.workspace_id,
  });
  return {
    timeBudgetMs: GETTING_IN_TIME_BUDGET_MS,
    // With PR #801 the cited event's existence, time and host are checked for
    // every citation; this adds that the signed-in page is the one cited.
    literalFields: [{ field: 'signedIn.url', event: 'signedIn.event' }],

    async build(row, request): Promise<AttemptTask> {
      if (deps.inbox === undefined) throw new AgentMailUnavailableError();
      const scope = scopeOf(row);
      const address = deps.inbox.addressOf(row.workspace_id);
      const record = await readGettingInRecord(deps.database, scope);
      // The validation command builds with no request: an operator's own
      // try, which may make the account it is validating.
      const chosen = choiceOfRow(
        row,
        record,
        address,
        now(),
        request?.gettingIn ?? { canSignUp: true },
      );
      if (
        chosen === undefined ||
        chosen.choice.kind === 'waiting' ||
        chosen.choice.kind === 'skipped'
      )
        throw new InvariantViolationError(
          `getting-in attempt ${row.id} has no target to start`,
        );
      const { target, choice } = chosen;
      const common = {
        maxTurns: MAX_TURNS,
        browser: true,
        // Only the website's host is known before signing up, and a product
        // often signs in on another.
        productHosts: ['*'],
        tools: choice.tools,
        saveBrowserState: true,
        environment: {},
        mcpServers: [],
        mailWaitMs: MAIL_WAIT_MS,
      } satisfies Partial<AttemptTask>;

      if (choice.kind === 'sign_up') {
        const password = accountPassword();
        return {
          ...common,
          prompt: signUpAgentPrompt({
            website:
              target.kind === 'website'
                ? target.url
                : (record.website ?? urlOf(target.surface)),
            address,
            password,
            name: ACCOUNT_NAME,
            company: ACCOUNT_COMPANY,
            knownSurfaces:
              target.kind === 'website'
                ? []
                : [
                    `${target.kind === 'web_app' ? 'web app' : 'sign-up'} at ${target.surface.key}`,
                  ],
            mailWaiting: choice.mailWaiting,
            invitationSent: choice.invitationSent,
          }),
          secrets: [password],
        };
      }

      const surfaceScope = {
        ...scope,
        surfaceEntityId: choice.surfaceEntityId,
      };
      const [credential, state] = await Promise.all([
        readTestCredential(deps.database, deps.tokenKey, surfaceScope),
        readBrowserState(deps.database, deps.tokenKey, surfaceScope),
      ]);
      if (credential === undefined || credential.kind === 'api_key')
        throw new InvariantViolationError(
          `getting-in attempt ${row.id} chose a sign-in with no login`,
        );
      if (target.kind === 'website')
        throw new InvariantViolationError(
          `getting-in attempt ${row.id} chose a sign-in for the website, which holds no login`,
        );
      const password = credential.kind === 'login' ? credential.password : null;
      const browserState =
        state === undefined
          ? undefined
          : {
              signedInUrl: state.signedInUrl,
              cookies: state.cookies,
              origins: state.origins,
            };
      return {
        ...common,
        prompt: signInStepPrompt({
          signedInUrl: state?.signedInUrl ?? credential.signInUrl,
          signInUrl: credential.signInUrl,
          surface: target.kind,
          login: credential.login,
          password,
          stateLoaded: state !== undefined,
          recovery: choice.recovery,
        }),
        secrets: password === null ? [] : [password],
        ...(browserState === undefined ? {} : { browserState }),
        // A sign-in that finds the state valid saves no login: its state is
        // kept on the login it signed in with.
        stateSurfaceEntityId: choice.surfaceEntityId,
      };
    },

    productHostsOf: () => Promise.resolve(['*']),

    async checkReport(row, report, tx, recorded) {
      return checkGettingInReport(row, report, tx, now(), recorded);
    },
  };
}

/**
 * Whether every event a stop cites is a failure to reach the website rather
 * than an answer from it: a browser page on its own error page
 * (`chrome-error://`, at or before the cited page event, in that tab) with
 * no document response in the proxy's record to a request started between
 * the page shown before it and the error page, or a proxy line that records a failed request, connection or TLS
 * handshake. A stop that cites nothing proves nothing either way.
 */
export function stopRestsOnlyOnErrors(
  report: Pick<GettingInReport, 'steps'>,
  record: { readonly pages: string; readonly network: string },
): boolean {
  const lines = (text: string) =>
    text.split('\n').flatMap((line): Record<string, unknown>[] => {
      if (line.trim() === '') return [];
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch (error) {
        // A torn last line, written as the agent was stopped, cites nothing
        // (as the shared report check reads it).
        if (error instanceof SyntaxError) return [];
        throw error;
      }
    });
  const pages = lines(record.pages);
  const network = lines(record.network);
  const shownIn = (targetId: unknown) =>
    pages.filter(
      (line) =>
        typeof line['seq'] === 'number' &&
        line['targetId'] === targetId &&
        typeof line['url'] === 'string',
    );
  // A product that refuses with an empty-bodied 403, 429 or 5xx also lands
  // the browser on its error page; the proxy then holds the product's
  // answer: a document exchange with a response whose request started
  // after the page shown before was requested and by the error page. The
  // proxy writes a line when its response is done, which can be after a
  // later page; a page line is written about 150 ms after its own request
  // (Mailer's record), so the lower bound is that page's own document
  // request, else its line: a redirect it starts at once still counts.
  const documents = network.flatMap((line) => {
    const event = line['event'] as
      | {
          type?: unknown;
          request?: { url?: unknown; headers?: Record<string, unknown> };
          response?: unknown;
          startedAt?: unknown;
        }
      | undefined;
    return event?.type === 'exchange' &&
      event.response !== undefined &&
      event.request?.headers?.['sec-fetch-dest'] === 'document' &&
      typeof event.startedAt === 'string'
      ? [{ url: event.request.url, started: Date.parse(event.startedAt) }]
      : [];
  });
  const documentAnsweredFor = (
    before: Record<string, unknown> | undefined,
    errorAt: unknown,
  ) => {
    if (typeof errorAt !== 'string') return false;
    const shownAt =
      typeof before?.['t'] === 'string' ? Date.parse(before['t']) : -Infinity;
    // Lines come in the order responses finished, not requests started.
    const own = Math.max(
      ...documents
        .filter(
          ({ url, started }) => url === before?.['url'] && started <= shownAt,
        )
        .map(({ started }) => started),
    );
    const after = Number.isFinite(own) ? own : shownAt;
    return documents.some(
      ({ started }) => started > after && started <= Date.parse(errorAt),
    );
  };
  const pageIsError = (seq: number) => {
    const cited = pages.find((line) => line['seq'] === seq);
    if (cited === undefined) return false;
    const shown = shownIn(cited['targetId']);
    const index = shown.findLastIndex((line) => (line['seq'] as number) <= seq);
    const page = shown[index];
    if (
      typeof page?.['url'] !== 'string' ||
      !page['url'].startsWith('chrome-error://')
    )
      return false;
    return !documentAnsweredFor(shown[index - 1], page['t']);
  };
  const requestFailed = (seq: number) => {
    const event = network.find((line) => line['seq'] === seq)?.['event'];
    if (typeof event !== 'object' || event === null) return false;
    const { type, error } = event as { type?: unknown; error?: unknown };
    return (
      typeof error === 'string' ||
      type === 'tls_refused' ||
      type === 'tls_abandoned'
    );
  };
  return (
    report.steps.length > 0 &&
    report.steps.every(({ event }) =>
      event.file === 'pages'
        ? pageIsError(event.seq)
        : event.file === 'network' && requestFailed(event.seq),
    )
  );
}

/**
 * Getting in's own rules over an accepted report, in
 * the transaction that ends the row: a done report saved a login on the
 * surface it says it signed in on, and a web app's signed-in evidence is a
 * page; our account gone deletes our login.
 */
export async function checkGettingInReport(
  row: AttemptRow,
  report: GettingInReport,
  tx: DatabaseExecutor,
  now: Date,
  recorded: {
    readonly mailUnreadable: boolean;
    readonly pages: string;
    readonly network: string;
  },
): Promise<string | null> {
  const scope = { orgId: row.org_id, workspaceId: row.workspace_id };
  // The last mail read failed on our side (AgentMail down, or any other
  // failure of our API): whatever reason the agent stopped with, it may
  // rest on our failure, so it is ours; our failures are never the
  // product's (parent's rule).
  if (recorded.mailUnreadable && report.result === 'stopped')
    return 'The inbox could not be read.';
  // The website was never reached (DNS, a tunnel, a refused connection,
  // TLS): a stop or a "no account to make" is the product's only with its
  // own answer in the record.
  if (report.result !== 'done' && stopRestsOnlyOnErrors(report, recorded))
    return 'The website could not be reached.';
  if (report.result === 'stopped' && report.stoppedReason === 'account_gone') {
    const record = await readGettingInRecord(tx, scope);
    const target = targetOfRow(
      { surface: row.surface, productKey: row.product_key },
      record.website,
      record.surfaces,
    );
    if (target !== undefined && target.kind !== 'website')
      await deleteLoginFromAttempt(tx, {
        ...scope,
        attemptId: row.id,
        surfaceEntityId: target.surface.id,
        now,
      });
    return null;
  }
  if (report.result !== 'done' || report.signedIn === null) return null;
  if (
    report.signedIn.surface === 'web_app' &&
    report.signedIn.event.file !== 'pages'
  )
    return 'Reported signed in to a web app without citing the signed-in page.';
  const saved = await tx
    .selectFrom('simulation_test_credentials as credential')
    .innerJoin('brand_entities as surface', (join) =>
      join
        .onRef('surface.org_id', '=', 'credential.org_id')
        .onRef('surface.workspace_id', '=', 'credential.workspace_id')
        .onRef('surface.id', '=', 'credential.surface_entity_id'),
    )
    .select(['surface.kind', 'credential.kind as credential_kind'])
    .where('credential.org_id', '=', scope.orgId)
    .where('credential.workspace_id', '=', scope.workspaceId)
    .where('credential.made_in_attempt_id', '=', row.id)
    .where('credential.deleted_at', 'is', null)
    .execute();
  const logins = saved.filter((one) => one.credential_kind !== 'api_key');
  const madeHere = report.mode === 'signed_up' || report.mode === 'recovered';
  if (madeHere && logins.length === 0)
    return 'Reported signed in without saving a login.';
  if (
    logins.length > 0 &&
    !logins.some((one) => one.kind === report.signedIn?.surface)
  )
    return 'Reported signed in on a surface it saved no login for.';
  return null;
}

/**
 * Website entry's ask, sent where a workspace becomes active (the create
 * request and setup recovery). Its id is one per workspace, so a retried
 * send within Inngest's 24 hours is dropped, as `setupFinishedEvent`'s is.
 */
export function websiteSavedEvent(
  scope: AttemptScope,
): GettingInRequestedEvent & {
  readonly id: string;
} {
  return {
    // Workspace creation is where the account is made.
    ...gettingInRequestedEvent({
      ...scope,
      reason: 'website_saved',
      canSignUp: true,
    }),
    id: `brand-vault-getting-in:website:${scope.workspaceId}`,
  };
}
