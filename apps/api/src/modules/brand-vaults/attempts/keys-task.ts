import {
  type HowSupplied,
  type StoredBrowserState,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { NonRetriableError } from 'inngest';

import { InvariantViolationError } from '../../../errors/index.js';
import {
  keyMakerPrompt,
  PASSWORD_VARIABLE,
  type HandedAccount,
} from '../../../prompts/brand-vaults/key-maker.js';
import {
  deleteKeysFromAttempt,
  readBrowserState,
  saveCredentialFromAttempt,
} from '../../simulation-credentials/attempt-credentials.js';
import {
  readTestCredential,
  type ReadTestCredential,
} from '../../simulation-credentials/service.js';
import type { SimulationInbox } from '../../../ports/simulation-inbox.js';
import { targetStateOf, accessTargetsOf } from './access-state.js';
import type { AttemptRow, AttemptScope } from './attempt-repository.js';
import type { AttemptKindEntry, AttemptTask } from './attempt-tasks.js';
import type {
  GettingInCredential,
  GettingInSurface,
} from './getting-in-repository.js';
import {
  MAIL_WAIT_MS,
  readGettingInRecord,
  siteOfKey,
  type GettingInRecord,
} from './getting-in-task.js';
import {
  fieldOf,
  findAttemptReport,
  findLiveCredentialStamp,
  storedSavedSchema,
  findLiveFactValue,
  hostOfKey,
  listDocsKeys,
  listKeySurfaces,
  listKeysRows,
  listRecordHosts,
  type KeySurface,
  type KeysRow,
} from './keys-repository.js';

/**
 * Keys: which surfaces get a keys attempt,
 * what the key maker is given, and the kind's own check of its report. Code
 * decides which surfaces; the key maker only makes or tests the key. Pure,
 * except the task builder and the check, which read the rows (and, in the
 * builder, the secrets inside the attempt's start step, returned only to it).
 */

/** The §14 test settings, replaced by what the first real runs measure. */
const MAX_TURNS = 30;
export const KEYS_TIME_BUDGET_MS = 15 * 60_000;

/** A surface that gets a keys attempt, and the login it starts signed in on. */
export interface KeysTarget {
  readonly surface: KeySurface;
  /** The getting-in surface whose signed-in state the browser loads. */
  readonly login: GettingInSurface;
  /** A live key of ours is on the surface: it is tested before any is made. */
  readonly existingKey: boolean;
  /**
   * Other surfaces of the same account (the same login) that hold a live key
   * of ours. With no key of its own, the surface is handed theirs to test
   * first: a product often gives one account one key for every surface, and
   * making another can revoke it (parent's decision, 2026-11-21).
   */
  readonly sharedFrom: readonly KeySurface[];
  /** The login holds a signed-in browser state to make a key from. */
  readonly signedInSession: boolean;
  /**
   * The login surface holds a live login of ours (made by an attempt). A
   * person's login is never handed to the key maker: its password and its
   * mail are theirs.
   */
  readonly ourLogin: boolean;
}

/**
 * A surface with no key of ours to test, no signed-in state and no saved
 * login gives the key maker nothing to make a key from. The keys function
 * ends such a row at once as ours with this sentence, and starts no sandbox.
 * A login with no state (an account made through the product's API) is
 * handed to the key maker instead (decided 2026-11-20).
 */
export const KEYS_NO_SESSION_CAUSE =
  'No signed-in session or saved login to make a key from.';

/** Whether a keys attempt for this target can do anything. */
export function canMakeOrTest(
  target: Pick<
    KeysTarget,
    'existingKey' | 'signedInSession' | 'ourLogin' | 'sharedFrom'
  >,
): boolean {
  return (
    target.existingKey ||
    target.sharedFrom.length > 0 ||
    target.signedInSession ||
    target.ourLogin
  );
}

/** The workspace inbox's mail wait, as getting in's (the §14 test setting). */

/** A key needed a sign-in only through GitHub or Google (`sso_only`). */
export const KEYS_SSO_ONLY_CAUSE =
  'Signs in only through GitHub or Google, where we hold no account.';

export interface KeySurfacePick {
  readonly targets: readonly KeysTarget[];
  /** Surfaces a person's credential holds: theirs is used, no attempt. */
  readonly heldByPerson: readonly KeySurface[];
}

/**
 * A surface takes a key when it is an API, or an MCP server signed in to by
 * a header or a variable. "The
 * API a CLI talks to" is the API surface its `key_variable` links to, so it
 * is already here; a CLI with no API surface in the record gets none.
 */
function takesKey(surface: KeySurface): boolean {
  return (
    surface.kind === 'api' ||
    surface.signIn === 'header' ||
    surface.signIn === 'variable'
  );
}

/**
 * A row names its surface as getting in's does, by kind and line, so it
 * cannot tell two surfaces of one kind under one line apart: the oldest is
 * the one. The surfaces arrive oldest
 * first.
 */
export function oneSurfacePerName(
  surfaces: readonly KeySurface[],
): KeySurface[] {
  const seen = new Set<string>();
  return surfaces.filter((surface) => {
    const name = `${surface.kind} ${surface.productKey ?? ''}`;
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

/**
 * The login a surface's keys attempt starts from: a signed-in getting-in target of the surface's own
 * line, else one on the site of the line's web app or sign-up page or of
 * the key surface itself, else
 * the company's own, as a run reaches the company's surfaces from
 * every line (`productOf`); for a surface filed under the company, its own
 * login, else one on the site of its web app or sign-up page, else the
 * workspace's oldest. A web app and a sign-up surface both count,
 * so AcmeBot's login on its sign-up surface does.
 */
export function loginFor(
  surface: {
    readonly productKey: string | null;
    /** The key surface's own key; null for a line's login (the explorer's). */
    readonly key: string | null;
  },
  signedIn: readonly GettingInSurface[],
  gettingInSurfaces: readonly GettingInSurface[],
): GettingInSurface | undefined {
  const sameLine = signedIn.find(
    (login) => login.productKey === surface.productKey,
  );
  if (sameLine !== undefined) return sameLine;
  // Getting in signs one account in per site (`targetsOf`): a line whose
  // web app or sign-up page, or the key surface itself, shares a site with
  // another line's login (`console.example.net` and `app.example.net`) uses that
  // login; making a key means signing in to the dashboard on that site.
  const lineSites = new Set([
    ...gettingInSurfaces
      .filter((one) => one.productKey === surface.productKey)
      .map((one) => siteOfKey(one.key)),
    ...(surface.key === null ? [] : [siteOfKey(surface.key)]),
  ]);
  const sameSite = signedIn.find((login) =>
    lineSites.has(siteOfKey(login.key)),
  );
  if (sameSite !== undefined) return sameSite;
  const company = signedIn.find((login) => login.productKey === null);
  if (company !== undefined || surface.productKey !== null) return company;
  return signedIn[0];
}

/**
 * The surface a keys row was opened for no longer gets a keys attempt when
 * its sandbox starts: a person stored a key on it, or its line is no longer
 * signed in, while the row waited on another. The row ends as ours, and the
 * next keys run reads the rows as they stand (parent's decision S3). No
 * retry can bring the surface back, so the attempt's run fails at once.
 */
export class KeysTargetGoneError extends NonRetriableError {
  override readonly name = 'KeysTargetGoneError';

  constructor(attemptId: string) {
    super(`keys attempt ${attemptId} has no surface to make a key for now`);
  }
}

/** The logins getting in reads as signed in, oldest surface first. */
export function signedInLogins(record: GettingInRecord): GettingInSurface[] {
  return accessTargetsOf(record).flatMap((target) =>
    target.kind !== 'website' &&
    targetStateOf(target, record).state === 'signed_in'
      ? [target.surface]
      : [],
  );
}

/**
 * The login a later attempt on a line starts from (keys, and the explorer on
 * a surface it must sign in to): `loginFor`'s pick, whether it holds a
 * signed-in browser state, and whether it is ours (made by an attempt). A
 * person's login is never handed to an agent: its password and its mail are
 * theirs.
 */
export function handedLoginFor(
  surface: {
    readonly productKey: string | null;
    readonly key: string | null;
  },
  input: {
    readonly credentials: readonly GettingInCredential[];
    readonly signedIn: readonly GettingInSurface[];
    readonly gettingInSurfaces: readonly GettingInSurface[];
  },
):
  | {
      readonly login: GettingInSurface;
      readonly signedInSession: boolean;
      readonly ourLogin: boolean;
    }
  | undefined {
  const login = loginFor(surface, input.signedIn, input.gettingInSurfaces);
  if (login === undefined) return undefined;
  return {
    login,
    signedInSession: input.credentials.some(
      (one) => one.surfaceEntityId === login.id && one.hasBrowserState,
    ),
    ourLogin: input.credentials.some(
      (one) =>
        one.surfaceEntityId === login.id &&
        one.kind !== 'api_key' &&
        one.madeInAttemptId !== null,
    ),
  };
}

/**
 * What of our saved login an agent is handed: the login always, the password
 * only where the browser it starts in holds no session (an account made
 * through the product's API, or an explorer that never loads the web
 * state: decided 2026-11-20), and where to sign in then. Undefined
 * for a person's login or a key.
 */
export function handedAccount(
  credential: ReadTestCredential | undefined,
  ourLogin: boolean,
  state: StoredBrowserState | undefined,
): { readonly account: HandedAccount; readonly password?: string } | undefined {
  if (!ourLogin || credential === undefined || credential.kind === 'api_key')
    return undefined;
  const password =
    state === undefined && credential.kind === 'login'
      ? credential.password
      : undefined;
  return {
    account: {
      login: credential.login,
      browserSignedIn: state !== undefined,
      password: password ?? null,
      signInUrl: state === undefined ? credential.signInUrl : null,
    },
    ...(password === undefined ? {} : { password }),
  };
}

/**
 * Our saved login for a line, as an agent outside keys is handed it: the
 * same pick and the same rule as keys (`handedLoginFor`, `handedAccount`),
 * and the line's signed-in browser state when the agent loads it (a job
 * attempt on a CLI, whose login may open a device page there). Then the
 * password is handed over only where that browser holds no session.
 * Undefined when the line has no signed-in login.
 */
export async function readHandedLogin(
  database: DatabaseRuntime['db'],
  tokenKey: Buffer,
  scope: AttemptScope,
  productKey: string | null,
  read: { readonly browserState: boolean },
): Promise<
  | {
      readonly state: StoredBrowserState | undefined;
      readonly handed: ReturnType<typeof handedAccount>;
    }
  | undefined
> {
  const record = await readGettingInRecord(database, scope);
  const handed = handedLoginFor(
    { productKey, key: null },
    {
      credentials: record.credentials,
      signedIn: signedInLogins(record),
      gettingInSurfaces: record.surfaces,
    },
  );
  if (handed === undefined) return undefined;
  const ref = { ...scope, surfaceEntityId: handed.login.id };
  const [credential, state] = await Promise.all([
    readTestCredential(database, tokenKey, ref),
    read.browserState
      ? readBrowserState(database, tokenKey, ref)
      : Promise.resolve(undefined),
  ]);
  return { state, handed: handedAccount(credential, handed.ourLogin, state) };
}

/**
 * Our saved login for a line with no browser state (the explorer on an MCP
 * server it must sign in to never loads the web session). Undefined when
 * the line has no login of ours.
 */
export async function readHandedAccount(
  database: DatabaseRuntime['db'],
  tokenKey: Buffer,
  scope: AttemptScope,
  productKey: string | null,
): Promise<ReturnType<typeof handedAccount>> {
  return (
    await readHandedLogin(database, tokenKey, scope, productKey, {
      browserState: false,
    })
  )?.handed;
}

/** Which surfaces get a keys attempt now. */
export function keySurfacesOf(input: {
  readonly surfaces: readonly KeySurface[];
  readonly credentials: readonly GettingInCredential[];
  readonly signedIn: readonly GettingInSurface[];
  /** The record's web apps and sign-up pages: which site each line is on. */
  readonly gettingInSurfaces: readonly GettingInSurface[];
}): KeySurfacePick {
  const targets: Omit<KeysTarget, 'sharedFrom'>[] = [];
  const heldByPerson: KeySurface[] = [];
  const ourKeyOn = (surface: KeySurface) =>
    input.credentials.some(
      (one) =>
        one.surfaceEntityId === surface.id &&
        one.kind === 'api_key' &&
        one.madeInAttemptId !== null,
    );
  for (const surface of oneSurfacePerName(input.surfaces.filter(takesKey))) {
    const credential = input.credentials.find(
      (one) => one.surfaceEntityId === surface.id,
    );
    if (credential !== undefined && credential.madeInAttemptId === null) {
      heldByPerson.push(surface);
      continue;
    }
    const handed = handedLoginFor(surface, input);
    if (handed === undefined) continue;
    targets.push({
      surface,
      ...handed,
      existingKey: credential?.kind === 'api_key',
    });
  }
  return {
    targets: targets.map((target) => ({
      ...target,
      sharedFrom: target.existingKey
        ? []
        : targets
            .filter(
              (other) =>
                other.surface.id !== target.surface.id &&
                other.login.id === target.login.id &&
                ourKeyOn(other.surface),
            )
            .map((other) => other.surface),
    })),
    heldByPerson,
  };
}

/** What the keys function says of one surface, from its newest keys row. */
export function keysStateOf(
  row: Pick<KeysRow, 'endedAt' | 'result' | 'failureCause'> | undefined,
): 'has_key' | 'no_key' | 'still_trying' {
  if (row === undefined || row.endedAt === null || row.failureCause !== null)
    return 'still_trying';
  return row.result === 'done' ? 'has_key' : 'no_key';
}

/** The newest keys row opened for a surface (rows arrive newest first). */
export function newestRowFor(
  surface: Pick<KeySurface, 'kind' | 'productKey'>,
  rows: readonly KeysRow[],
): KeysRow | undefined {
  return rows.find(
    (row) =>
      row.surface === surface.kind && row.productKey === surface.productKey,
  );
}

/** Everything keys decides from, read one query after another. */
export async function readKeySurfaces(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<KeySurfacePick> {
  const record = await readGettingInRecord(executor, scope);
  const surfaces = await listKeySurfaces(executor, scope);
  return keySurfacesOf({
    surfaces,
    credentials: record.credentials,
    signedIn: signedInLogins(record),
    gettingInSurfaces: record.surfaces,
  });
}

/**
 * What the keys function returns, read from the rows after its attempts: a
 * person's surface has their key; each attempted surface says what its
 * newest keys row says.
 */
export async function readKeysEnded(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  picked: {
    readonly targets: readonly {
      readonly surface: KeySurface;
      readonly login: Pick<GettingInSurface, 'id'>;
    }[];
    readonly heldByPerson: readonly KeySurface[];
  },
  tokenKey: Buffer,
): Promise<
  { surfaceEntityId: string; state: 'has_key' | 'no_key' | 'still_trying' }[]
> {
  const rows = await listKeysRows(executor, scope);
  const states: {
    surfaceEntityId: string;
    state: 'has_key' | 'no_key' | 'still_trying';
  }[] = picked.heldByPerson.map((surface) => ({
    surfaceEntityId: surface.id,
    state: 'has_key' as const,
  }));
  for (const target of picked.targets) {
    const newest = newestRowFor(target.surface, rows);
    const noKeyRead =
      newest?.endedAt != null &&
      newest.failureCause === null &&
      newest.result === 'not_made' &&
      newest.notMadeReason === 'no_key_read';
    states.push({
      surfaceEntityId: target.surface.id,
      state:
        noKeyRead &&
        // eslint-disable-next-line no-await-in-loop -- a few surfaces
        (await holdsSiblingsKey(
          executor,
          scope,
          tokenKey,
          target,
          picked,
          rows,
        ))
          ? 'has_key'
          : keysStateOf(newest),
    });
  }
  return states;
}

/**
 * A surface with no read that needs a key ends its row not_made,
 * no_key_read, and still holds a key when the key stored on it is the one a
 * same-login sibling holds and proves: that sibling's own newest row reads
 * has_key. A key the account no longer uses, or one no read proved, is no
 * key.
 */
async function holdsSiblingsKey(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  tokenKey: Buffer,
  target: {
    readonly surface: KeySurface;
    readonly login: Pick<GettingInSurface, 'id'>;
  },
  picked: {
    readonly targets: readonly {
      readonly surface: KeySurface;
      readonly login: Pick<GettingInSurface, 'id'>;
    }[];
  },
  rows: readonly KeysRow[],
): Promise<boolean> {
  const own = await readTestCredential(executor, tokenKey, {
    ...scope,
    surfaceEntityId: target.surface.id,
  });
  if (own?.kind !== 'api_key') return false;
  for (const other of picked.targets) {
    if (
      other.surface.id === target.surface.id ||
      other.login.id !== target.login.id ||
      keysStateOf(newestRowFor(other.surface, rows)) !== 'has_key'
    )
      continue;
    // eslint-disable-next-line no-await-in-loop -- a few siblings
    const theirs = await readTestCredential(executor, tokenKey, {
      ...scope,
      surfaceEntityId: other.surface.id,
    });
    if (theirs?.kind === 'api_key' && theirs.key === own.key) return true;
  }
  return false;
}

/** An entity key as an address to save a credential at. */
function surfaceUrl(surface: KeySurface): string {
  return URL.canParse(surface.key) ? surface.key : `https://${surface.key}`;
}

/** How a saved key is supplied, in words, from the attempt that saved it. */
function suppliedText(howSupplied: HowSupplied): string {
  return [
    `as ${howSupplied.as}`,
    `name ${howSupplied.name}`,
    `hosts ${howSupplied.hosts.join(' ')}`,
    ...(howSupplied.check === undefined
      ? []
      : [`read with ${howSupplied.check.method} ${howSupplied.check.url}`]),
    ...(howSupplied.scheme === undefined
      ? []
      : [`scheme ${howSupplied.scheme}`]),
  ].join(', ');
}

/**
 * The key a surface with none of its own is handed to test: the first
 * same-account surface's key, and every same-account surface that holds
 * that same key, with how each supplies it (read from the attempt that
 * saved it), for the key maker to check if it makes a new one.
 */
async function sharedKeyOf(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly tokenKey: Buffer;
  },
  scope: AttemptScope,
  sharedFrom: readonly KeySurface[],
): Promise<
  | {
      readonly key: string;
      readonly surfaces: { surface: string; url: string; supplied: string }[];
    }
  | undefined
> {
  const held: { surface: KeySurface; key: string; supplied: string }[] = [];
  for (const surface of sharedFrom) {
    const where = { ...scope, surfaceEntityId: surface.id };
    // One read after another: a few surfaces at most.
    // eslint-disable-next-line no-await-in-loop
    const credential = await readTestCredential(
      deps.database,
      deps.tokenKey,
      where,
    );
    if (credential?.kind !== 'api_key') continue;
    // eslint-disable-next-line no-await-in-loop
    const stamp = await findLiveCredentialStamp(deps.database, where);
    const report =
      stamp?.madeInAttemptId == null
        ? null
        : // eslint-disable-next-line no-await-in-loop
          await findAttemptReport(deps.database, {
            ...scope,
            attemptId: stamp.madeInAttemptId,
          });
    const saved =
      report === null
        ? undefined
        : storedSavedSchema
            .parse(report)
            .saved.findLast((one) => one.surfaceEntityId === surface.id);
    held.push({
      surface,
      key: credential.key,
      supplied:
        saved?.howSupplied == null
          ? "as the product's documentation says"
          : suppliedText(saved.howSupplied),
    });
  }
  const [first] = held;
  if (first === undefined) return undefined;
  return {
    key: first.key,
    surfaces: held
      .filter((one) => one.key === first.key)
      .map((one) => ({
        surface: surfaceText(one.surface),
        url: surfaceUrl(one.surface),
        supplied: one.supplied,
      })),
  };
}

function surfaceText(surface: KeySurface): string {
  return `${surface.kind === 'api' ? 'API' : 'MCP server'} at ${surface.key}`;
}

/** The `keys` kind's entry in the attempt registry (§6.6, §17.1). */
export function keysKind(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly tokenKey: Buffer;
  /** The workspace inbox; absent where no AgentMail key is set (no mail tool). */
  readonly inbox: SimulationInbox | undefined;
}): AttemptKindEntry<'keys'> {
  const scopeOf = (row: AttemptRow) => ({
    orgId: row.org_id,
    workspaceId: row.workspace_id,
  });
  return {
    timeBudgetMs: KEYS_TIME_BUDGET_MS,
    // `madeAt` has no cited event; `accepted` is checked by the report check
    // (every citation) and by the recorder's keys rule.
    literalFields: [],

    async build(row): Promise<AttemptTask> {
      const scope = scopeOf(row);
      const { targets } = await readKeySurfaces(deps.database, scope);
      const target = targets.find(
        (one) =>
          one.surface.kind === row.surface &&
          one.surface.productKey === row.product_key,
      );
      if (target === undefined) throw new KeysTargetGoneError(row.id);
      const { surface, login } = target;
      const [
        state,
        stored,
        account,
        keyLocation,
        keyVariable,
        productHosts,
        docsPaths,
      ] = await Promise.all([
        readBrowserState(deps.database, deps.tokenKey, {
          ...scope,
          surfaceEntityId: login.id,
        }),
        target.existingKey
          ? readTestCredential(deps.database, deps.tokenKey, {
              ...scope,
              surfaceEntityId: surface.id,
            })
          : Promise.resolve(undefined),
        readTestCredential(deps.database, deps.tokenKey, {
          ...scope,
          surfaceEntityId: login.id,
        }),
        findLiveFactValue(
          deps.database,
          { ...scope, entityId: surface.id },
          'key_location',
        ),
        findLiveFactValue(
          deps.database,
          { ...scope, entityId: surface.id },
          'key_variable',
        ),
        listRecordHosts(deps.database, scope),
        listDocsKeys(deps.database, scope),
      ]);
      const shared =
        stored === undefined
          ? await sharedKeyOf(deps, scope, target.sharedFrom)
          : undefined;
      const key = stored?.kind === 'api_key' ? stored.key : shared?.key;
      const handed = handedAccount(account, target.ourLogin, state);
      const password = handed?.password;
      const cookieSecrets =
        state?.cookies
          .filter((cookie) => cookie.httpOnly && cookie.value !== '')
          .map((cookie) => cookie.value) ?? [];
      return {
        prompt: keyMakerPrompt({
          surface: surfaceText(surface),
          keysPage: fieldOf(keyLocation, 'url') ?? '',
          docsVariable: fieldOf(keyVariable, 'name') ?? '',
          existingKey: key !== undefined,
          account: handed?.account,
          mail: deps.inbox !== undefined,
          shared: shared?.surfaces,
        }),
        maxTurns: MAX_TURNS,
        browser: true,
        productHosts,
        // A shared key may be proven on a sibling's own read where this
        // surface has none that needs a key: its hosts count too.
        surfaceHosts: [
          ...new Set([
            hostOfKey(surface.key),
            ...(shared === undefined
              ? []
              : target.sharedFrom.map((one) => hostOfKey(one.key))),
          ]),
        ],
        docsPaths,
        tools:
          deps.inbox === undefined
            ? ['save_credential', 'report']
            : ['save_credential', 'read_mail', 'report'],
        ...(deps.inbox === undefined ? {} : { mailWaitMs: MAIL_WAIT_MS }),
        secrets: [
          ...(key === undefined ? [] : [key]),
          ...(password === undefined ? [] : [password]),
          ...cookieSecrets,
        ],
        ...(state === undefined
          ? {}
          : {
              browserState: {
                signedInUrl: state.signedInUrl,
                cookies: state.cookies,
                origins: state.origins,
              },
            }),
        // Only getting in saves the signed-in state.
        saveBrowserState: false,
        environment: {
          ...(key === undefined ? {} : { PRODUCT_KEY: key }),
          ...(password === undefined ? {} : { [PASSWORD_VARIABLE]: password }),
        },
        mcpServers: [],
      };
    },

    productHostsOf: (row) => listRecordHosts(deps.database, scopeOf(row)),

    checkReport: (row, report, tx) =>
      checkKeysReport(row, report, tx, deps.tokenKey),
  };
}

/**
 * Keys' own rule over an accepted report (§6.4), in the transaction that
 * ends the row: a key said made was saved by this attempt on a surface of
 * the row's kind. By kind, not one entity: a key saved under another origin
 * than the entity's key makes a new entity, and is still this attempt's key.
 */
export async function checkKeysReport(
  row: AttemptRow,
  report: {
    readonly result: string;
    readonly mode: string | null;
    readonly stoppedReason: string | null;
    readonly notMadeReason: string | null;
  },
  tx: DatabaseExecutor,
  tokenKey: Buffer,
): Promise<string | null> {
  if (report.result === 'stopped' && report.stoppedReason === 'sso_only')
    return KEYS_SSO_ONLY_CAUSE;
  if (
    report.result === 'not_made' &&
    report.notMadeReason === 'short_lived_token'
  ) {
    await deleteKeysFromAttempt(tx, {
      orgId: row.org_id,
      workspaceId: row.workspace_id,
      attemptId: row.id,
      now: new Date(),
    });
    return null;
  }
  if (report.result === 'not_made' && report.notMadeReason === 'no_key_read') {
    await takeSharedKey(row, tx, tokenKey);
    return null;
  }
  if (report.result !== 'done' || report.mode === null) return null;
  if (row.surface === null)
    throw new InvariantViolationError(`keys attempt ${row.id} has no surface`);
  if (report.mode === 'key_made') {
    const made = await tx
      .selectFrom('simulation_test_credentials as credential')
      .innerJoin('brand_entities as surface', (join) =>
        join
          .onRef('surface.org_id', '=', 'credential.org_id')
          .onRef('surface.workspace_id', '=', 'credential.workspace_id')
          .onRef('surface.id', '=', 'credential.surface_entity_id'),
      )
      .select('credential.id')
      .where('credential.org_id', '=', row.org_id)
      .where('credential.workspace_id', '=', row.workspace_id)
      .where('credential.made_in_attempt_id', '=', row.id)
      .where('credential.kind', '=', 'api_key')
      .where('credential.deleted_at', 'is', null)
      .where('surface.kind', '=', row.surface as 'api' | 'mcp_server')
      .executeTakeFirst();
    return made === undefined ? 'Reported a key without saving it.' : null;
  }
  // A key still valid is stored for this row's own surface (named as the
  // builder names it, by kind and line): its own key, or the shared one
  // this attempt saved there. Another surface's key is not this one's.
  const scope = { orgId: row.org_id, workspaceId: row.workspace_id };
  const surface = oneSurfacePerName(
    (await listKeySurfaces(tx, scope)).filter(takesKey),
  ).find(
    (one) => one.kind === row.surface && one.productKey === row.product_key,
  );
  const stamp =
    surface === undefined
      ? undefined
      : await findLiveCredentialStamp(tx, {
          ...scope,
          surfaceEntityId: surface.id,
        });
  return stamp?.kind === 'api_key'
    ? null
    : 'Reported a key valid for this surface without one saved for it.';
}

/**
 * A surface with no read that needs a key takes the account's shared key in
 * code, not by the agent's choice to cite the sibling (parent's decision,
 * 2026-11-21, after the I2 checkpoint's JobBoard MCP run): when the attempt
 * was handed a sibling's key and ended `no_key_read`, that key is saved for
 * this surface, on the sibling's own proof: the sibling's newest keys row
 * reads has_key, so its read with the key was accepted. It is saved under
 * the attempt that made the key. In the transaction that ends the row;
 * nothing for a person's key or a surface with its own.
 */
async function takeSharedKey(
  row: AttemptRow,
  tx: DatabaseExecutor,
  tokenKey: Buffer,
): Promise<void> {
  const scope = { orgId: row.org_id, workspaceId: row.workspace_id };
  const { targets } = await readKeySurfaces(tx, scope);
  const target = targets.find(
    (one) =>
      one.surface.kind === row.surface &&
      one.surface.productKey === row.product_key,
  );
  if (target === undefined || target.existingKey) return;
  const rows = await listKeysRows(tx, scope);
  for (const sibling of target.sharedFrom) {
    // The sibling's own newest row proves its key now: a key it holds that
    // a later attempt found refused is not taken.
    if (keysStateOf(newestRowFor(sibling, rows)) !== 'has_key') continue;
    const where = { ...scope, surfaceEntityId: sibling.id };
    // eslint-disable-next-line no-await-in-loop -- a few siblings, one transaction
    const stamp = await findLiveCredentialStamp(tx, where);
    if (stamp?.madeInAttemptId == null) continue;
    // eslint-disable-next-line no-await-in-loop
    const credential = await readTestCredential(tx, tokenKey, where);
    if (credential?.kind !== 'api_key') continue;
    // eslint-disable-next-line no-await-in-loop
    await saveCredentialFromAttempt(tx, tokenKey, {
      ...scope,
      // Under the attempt that made the key.
      attemptId: stamp.madeInAttemptId,
      surfaceEntityId: target.surface.id,
      surfaceKind: target.surface.kind,
      credential: {
        kind: 'api_key',
        login: null,
        secret: credential.key,
        signInUrl: null,
      },
      now: new Date(),
    });
    return;
  }
}
