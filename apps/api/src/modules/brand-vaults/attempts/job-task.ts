import {
  exploreReportSchema,
  isProductHost,
  type StoredBrowserState,
  type AttemptAccess,
  type AttemptFound,
  type BrandVaultSnapshot,
  type JobReport,
  type SimulationSurface,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import type { DatabaseRuntime } from '@agentrail/db';

import type { SimulationInbox } from '../../../ports/simulation-inbox.js';
import type { SnapshotReader } from '../snapshot-reader.js';
import { z } from 'zod';

import { InvariantViolationError } from '../../../errors/index.js';
import {
  accountSection,
  PASSWORD_VARIABLE,
} from '../../../prompts/brand-vaults/key-maker.js';
import {
  attemptAgentPrompt,
  type AttemptAgentPromptInput,
  type AttemptAgentSurface,
} from '../../../prompts/brand-vaults/attempt-agent.js';
import { recordedHosts } from '../../../domain/product-hosts.js';
import { pagePath } from '../../../domain/request-path.js';
import { productOf } from '../../simulations/assignment-building.js';
import type { AttemptRow, AttemptScope } from './attempt-repository.js';
import type { AttemptKindEntry, AttemptTask } from './attempt-tasks.js';
import { createAttemptAccess } from './attempt-access.js';
import { exploreRecordReads } from './explore-task.js';
import { canDoLine } from './inside-documents.js';
import { findJobSources, type JobSourceRow } from './job-sources-repository.js';
import { MAIL_WAIT_MS } from './getting-in-task.js';
import { readHandedLogin } from './keys-task.js';

/**
 * Attempts of a job: for one job on one surface, the
 * attempt agent finds the exact way the job is done and, where it is plainly
 * open, does it. This is the `job` kind's entry in the attempt registry: its
 * task, built inside the start step and never returned from it; the hosts
 * its report's events must be on; and the rules over a report that need the
 * row's surface or the record.
 *
 * A CLI attempt signs in the way the line's login allows (the parent's CLI
 * and MCP follow-up, 2026-11-21): a key in a variable, the signed-in
 * browser for a device page, our own saved login, and the mail tool for a
 * code. An MCP attempt uses the server access configures, with its header.
 */

/**
 * The test setting for the first validation runs:
 * the turns and time those runs took replace both.
 */
const JOB_MAX_TURNS = 30;
const JOB_TIME_BUDGET_MS = 15 * 60 * 1000;

/** The kind of `found` each surface takes. */
const FOUND_KIND: Partial<Record<SimulationSurface, AttemptFound['kind']>> = {
  web_app: 'browser',
  website: 'browser',
  api: 'request',
  cli: 'command',
  mcp_server: 'mcp_call',
};

/** What a job attempt reads, each scoped to the attempt's workspace. */
export interface JobReads {
  company(scope: AttemptScope): Promise<{ name: string; domain: string }>;
  /** The newest published version of the brand record. */
  snapshot(scope: AttemptScope): Promise<BrandVaultSnapshot>;
  /** Access's `attemptAccess`: how an attempt is in, or `none`. */
  access(
    scope: AttemptScope,
    productKey: string,
    surface: SimulationSurface,
  ): Promise<AttemptAccess>;
  /** 's `jobWordsOf`: the job's words, and its outcome when a workflow wrote it. */
  words(
    scope: AttemptScope,
    productKey: string,
    capabilityKey: string,
    surface: SimulationSurface,
  ): Promise<{ text: string; outcome?: string } | undefined>;
  /** The sources of the job's `job` fact. */
  sources(scope: AttemptScope, capabilityKey: string): Promise<JobSourceRow[]>;
  /** The line's login, for a CLI attempt (`readHandedLogin`). */
  signIn(scope: AttemptScope, productKey: string): Promise<HandedLogin>;
  /** Whether the workspace inbox can be read (the mail tool). */
  readonly mail: boolean;
}

/** The job's sources, read from the database. */
export function jobSourceReads(deps: {
  readonly database: DatabaseRuntime['db'];
}): Pick<JobReads, 'sources'> {
  return {
    sources: (scope, capabilityKey) =>
      findJobSources(deps.database, scope, capabilityKey),
  };
}

const exploreEnvelopeSchema = z.object({
  agent: exploreReportSchema.nullable(),
});

/**
 * The section an exploring attempt saw the job in: the one with the "A
 * person can …" line the job fact quotes (the job lister quotes a line of
 * the inside document, as `canDoLine` renders it).
 */
export function sectionOfExcerpt(
  exploreReport: unknown,
  excerpt: string,
): { name: string; url: string } | undefined {
  // Every stored report was parsed with its envelope when it arrived.
  const { agent } = exploreEnvelopeSchema.parse(exploreReport);
  if (agent === null) return undefined;
  const quote = excerpt.trim();
  if (quote === '') return undefined;
  const section = agent.sections.find((one) =>
    one.canDo.some((canDo) => canDoLine(canDo).includes(quote)),
  );
  return section && { name: section.name, url: section.url };
}

/**
 * What a job's outcome may cite: on the API the product's answer, a request
 * it accepted or a page it showed; on the web app also the browser's own
 * showing of a product page, a page-showing browser tool's result (decided
 * 2026-11-21), never the agent's own words; on a CLI or an MCP server the command's output or
 * the tool's result is a stream line, so anything. The sandbox's
 * check holds the agent to it, so it is told there, and the API's run of
 * the same check agrees.
 */
function outcomeFilesOn(
  surface: SimulationSurface,
): AttemptTask['outcomeFiles'] {
  if (surface === 'web_app' || surface === 'website')
    return ['network', 'pages', 'browser_result'];
  if (surface === 'api') return ['network', 'pages'];
  return undefined;
}

function outcomeFilesTask(
  surface: SimulationSurface,
): Pick<AttemptTask, 'outcomeFiles'> {
  const outcomeFiles = outcomeFilesOn(surface);
  return outcomeFiles === undefined ? {} : { outcomeFiles };
}

/** The scope a row is read in. */
function scopeOf(row: AttemptRow): AttemptScope {
  return { orgId: row.org_id, workspaceId: row.workspace_id };
}

/** A job row always names its line, its job and its surface. */
function pairOf(row: AttemptRow): {
  productKey: string;
  capabilityKey: string;
  surface: SimulationSurface;
} {
  if (
    row.product_key === null ||
    row.capability_key === null ||
    row.surface === null
  )
    throw new InvariantViolationError(
      `job attempt ${row.id} does not name its line, job and surface`,
    );
  return {
    productKey: row.product_key,
    capabilityKey: row.capability_key,
    surface: row.surface,
  };
}

/** The surfaces whose block is written. */
function attemptedSurface(row: AttemptRow): AttemptAgentSurface {
  const { surface } = row;
  if (
    surface === 'api' ||
    surface === 'web_app' ||
    surface === 'website' ||
    surface === 'cli' ||
    surface === 'mcp_server'
  )
    return surface;
  throw new InvariantViolationError(
    `job attempt ${row.id} is on ${String(surface)}, which no job attempt is made on`,
  );
}

/** The line's login as keys reads it, with its browser state (`readHandedLogin`). */
type HandedLogin = Awaited<ReturnType<typeof readHandedLogin>>;

/** How a job attempt is in, built from access and, for a CLI, the line's login. */
interface GivenAccess {
  readonly browserState: StoredBrowserState | undefined;
  readonly environment: Readonly<Record<string, string>>;
  readonly mcpServers: Exclude<AttemptAccess, 'none'>['mcpServers'];
  readonly secrets: readonly string[];
  /** What the agent is told, with no secret. */
  readonly sentence: string;
  /** The account and signing-in blocks, as every acting agent is told them. */
  readonly account: string | undefined;
  readonly readMail: boolean;
}

/**
 * A pair is opened only where its surface has access: a surface
 * with none is a caller's mistake. A CLI is in through a key in a variable,
 * the line's login, or both.
 */
function givenAccess(
  row: AttemptRow,
  kind: AttemptAgentSurface,
  access: AttemptAccess,
  signIn: HandedLogin,
  mail: boolean,
): GivenAccess {
  const none = new InvariantViolationError(
    `job attempt ${row.id} has no access to its ${kind}`,
  );
  if (kind === 'cli') {
    if (access === 'none' && signIn?.handed === undefined) throw none;
    return cliAccess(access === 'none' ? undefined : access, signIn, mail);
  }
  // The public website needs no access: anyone can open it.
  if (kind === 'website')
    return {
      browserState: undefined,
      environment: {},
      mcpServers: undefined,
      secrets: [],
      sentence: 'The website is public: nothing is needed to open it.',
      account: undefined,
      readMail: false,
    };
  if (access === 'none') throw none;
  if (kind === 'mcp_server' && (access.mcpServers ?? []).length === 0)
    throw none;
  return {
    browserState: access.browserState,
    environment: { ...access.environment },
    mcpServers: access.mcpServers,
    secrets: access.secrets,
    sentence: access.howSupplied,
    account: undefined,
    readMail: false,
  };
}

/** A CLI is in through a key in a variable, the line's login, or both. */
function cliAccess(
  key: Exclude<AttemptAccess, 'none'> | undefined,
  signIn: HandedLogin,
  mail: boolean,
): GivenAccess {
  const handed = signIn?.handed;
  const state = signIn?.state;
  const password = handed?.password;
  const readMail = mail && handed !== undefined;
  return {
    browserState: state,
    environment: {
      ...key?.environment,
      ...(password === undefined ? {} : { [PASSWORD_VARIABLE]: password }),
    },
    mcpServers: key?.mcpServers,
    secrets: [
      ...(key?.secrets ?? []),
      ...(password === undefined ? [] : [password]),
      ...(state?.cookies
        .filter((cookie) => cookie.httpOnly && cookie.value !== '')
        .map((cookie) => cookie.value) ?? []),
    ],
    sentence: [
      ...(key === undefined ? [] : [key.howSupplied]),
      ...(state === undefined
        ? []
        : [
            'The browser is signed in to the product: a login page the tool opens can be finished there.',
          ]),
    ].join(' '),
    account:
      handed === undefined
        ? undefined
        : accountSection(handed.account, {
            mail: readMail,
            anotherSignIn:
              'The command-line tool may need signing in: a login command, a device page or a code. Sign it in as the login above.',
            ssoOnly:
              'If that sign-in offers only GitHub or Google, report not_made with notMadeReason other and say so in notMadeBecause: there is no such account to use.',
            noSession:
              "browser_signed_in is no: the account was made through the product's API, so the browser holds no session. Sign the tool in with the login and the password when it asks.",
          }),
    readMail,
  };
}

/**
 * A website's places from its recorded address (its host and path, with no
 * scheme): at the root, every host under its registrable domain (`www.` and
 * the apex); with a path beyond "/", only that path on that exact host, so
 * a website at github.com/acme/tool never admits github.com/other (parent's
 * decision, 2026-11-21).
 */
function websitePlaces(key: string): string[] {
  const url = `https://${key}`;
  if (!URL.canParse(url)) return [];
  const { hostname, pathname } = new URL(url);
  const host = hostname.toLowerCase();
  const path = pathname.replace(/\/+$/u, '');
  if (path !== '') return [`${host}${path}`];
  const domain = registrableDomain(url, { privateSuffixes: true });
  return domain === null ? [] : [`*.${domain}`];
}

/** The product's hosts: the record's, and the signed-in page's when there is one. */
function productHosts(
  snapshot: BrandVaultSnapshot,
  signedInUrl: string | undefined,
  mcpServers: GivenAccess['mcpServers'],
): string[] {
  const hosts = recordedHosts(snapshot);
  if (signedInUrl !== undefined) hosts.push(new URL(signedInUrl).hostname);
  for (const { url } of mcpServers ?? [])
    if (URL.canParse(url)) hosts.push(new URL(url).hostname);
  // A host is any case; a path is as written.
  return [
    ...new Set(
      hosts.map((entry) => {
        const slash = entry.indexOf('/');
        return slash === -1
          ? entry.toLowerCase()
          : `${entry.slice(0, slash).toLowerCase()}${entry.slice(slash)}`;
      }),
    ),
  ];
}

/**
 * A web app's own requests go to hosts the record may not name (its API on
 * `api-dev` beside `app-dev`), so a web-app attempt admits every host under
 * the signed-in page's registrable domain (parent's decision, 2026-11-21),
 * whatever path its record key has: a web app's key is often its entry page
 * (`/login`), and narrowing to it would refuse its API and every other page.
 * A web app on the company's own domains is never scoped to a path
 * (parent's ruling on #850).
 */
function signedInDomain(
  surface: SimulationSurface,
  signedInUrl: string | undefined,
): string[] {
  if (surface !== 'web_app' || signedInUrl === undefined) return [];
  const domain = registrableDomain(signedInUrl, { privateSuffixes: true });
  return domain === null ? [] : [`*.${domain}`];
}

/** A website attempt admits the places of each website the record lists. */
function websiteDomains(
  snapshot: BrandVaultSnapshot,
  surface: SimulationSurface,
): string[] {
  if (surface !== 'website') return [];
  return [snapshot.company, ...snapshot.products].flatMap((owner) =>
    owner.surfaces
      .filter((one) => one.kind === 'website')
      .flatMap(({ key }) => websitePlaces(key)),
  );
}

/** The hosts an attempt's events must be on, as a task and its check read them. */
function attemptHosts(
  snapshot: BrandVaultSnapshot,
  surface: SimulationSurface,
  signedInUrl: string | undefined,
  mcpServers: GivenAccess['mcpServers'],
): string[] {
  return [
    ...new Set([
      ...productHosts(snapshot, signedInUrl, mcpServers),
      ...signedInDomain(surface, signedInUrl),
      ...websiteDomains(snapshot, surface),
    ]),
  ];
}

type Product = NonNullable<ReturnType<typeof productOf>>;

/** The MCP server access configures; `givenAccess` refuses an MCP attempt with none. */
function mcpServerOf(
  row: AttemptRow,
  given: GivenAccess,
): NonNullable<GivenAccess['mcpServers']>[number] {
  const [server] = given.mcpServers ?? [];
  if (server === undefined)
    throw new InvariantViolationError(
      `job attempt ${row.id} has no MCP server configured`,
    );
  return server;
}

/**
 * Where the surface is: the signed-in page for the web app (the parent's
 * ruling for exploring, 2026-11-20); the API's base URL, else its key (an
 * API surface's key is its host); the CLI's binary, else its key; the MCP
 * server's name and address as access configures it.
 */
function surfaceAddress(
  row: AttemptRow,
  kind: AttemptAgentSurface,
  product: Product,
  given: GivenAccess,
): string {
  const ofKind = (kind: SimulationSurface) => {
    const surface = product.surfaces.find((one) => one.kind === kind);
    if (surface === undefined)
      throw new InvariantViolationError(
        `job attempt ${row.id} is on the ${kind} of a line whose record has none`,
      );
    return surface;
  };
  switch (kind) {
    case 'web_app': {
      if (given.browserState === undefined)
        throw new InvariantViolationError(
          `job attempt ${row.id} has no signed-in browser for its web app`,
        );
      const page = new URL(given.browserState.signedInUrl);
      return `${page.host}${page.pathname.replace(/\/+$/u, '')}`;
    }
    case 'website':
      return ofKind('website').key;
    case 'api': {
      const api = ofKind('api');
      return api.facts.base_url?.[0]?.value.url ?? api.key;
    }
    case 'cli': {
      const cli = ofKind('cli');
      return cli.facts.binary?.[0]?.value.name ?? cli.key;
    }
    case 'mcp_server': {
      const server = mcpServerOf(row, given);
      return `${server.name} (${server.url})`;
    }
  }
}

/**
 * Where the job was seen, what it needs first, and the pages it was read
 * from, from facts and sources that already exist.
 */
function hintsOf(
  product: Product,
  capabilityKey: string,
  sources: readonly JobSourceRow[],
): Pick<AttemptAgentPromptInput, 'needsFirst' | 'seenIn' | 'docs'> {
  const capability = product.capabilities.find(
    ({ key }) => key === capabilityKey,
  );
  const seenIn = sources.flatMap(({ exploreReport, excerpt }) => {
    if (exploreReport === null || excerpt === null) return [];
    const section = sectionOfExcerpt(exploreReport, excerpt);
    return section === undefined ? [] : [section];
  })[0];
  return {
    needsFirst: capability?.facts.needs_first?.[0]?.value.text,
    seenIn,
    docs: {
      pages: [
        ...new Set(sources.flatMap(({ url }) => (url === null ? [] : [url]))),
      ],
      home: product.surfaces.find(({ kind }) => kind === 'docs')?.key,
    },
  };
}

/** The surface's tools or commands by name (empty for the API and the web app). */
function knownNames(product: Product, surface: SimulationSurface): string[] {
  return product.surfaces
    .filter(({ kind }) => kind === surface)
    .flatMap(({ facts }) => [
      ...(facts.tool_name?.map(({ value }) => value.name) ?? []),
      ...(facts.cli_command?.map(({ value }) => value.command) ?? []),
    ]);
}

export function createJobKind(reads: JobReads): AttemptKindEntry<'job'> {
  async function hostsOf(row: AttemptRow): Promise<string[]> {
    const { productKey, surface } = pairOf(row);
    const scope = scopeOf(row);
    const [snapshot, access, signIn] = await Promise.all([
      reads.snapshot(scope),
      reads.access(scope, productKey, surface),
      surface === 'cli'
        ? reads.signIn(scope, productKey)
        : Promise.resolve(undefined),
    ]);
    // A login removed while the attempt ran leaves access `none` by the
    // time its report arrives: the record's hosts alone still check it.
    const given = access === 'none' ? undefined : access;
    const signedInUrl =
      given?.browserState?.signedInUrl ?? signIn?.state?.signedInUrl;
    return attemptHosts(snapshot, surface, signedInUrl, given?.mcpServers);
  }

  return {
    timeBudgetMs: JOB_TIME_BUDGET_MS,
    // The words of a located path must be in the event its step cites (design
    // §6.5). Of a command, the binary and its sub-command: the rest of its
    // arguments hold placeholders that are never in the help they came from.
    literalFields: [
      { field: 'steps[].found.path', event: 'steps[].event' },
      { field: 'steps[].found.control', event: 'steps[].event' },
      { field: 'steps[].found.binary', event: 'steps[].event' },
      { field: 'steps[].found.args[0]', event: 'steps[].event' },
      { field: 'steps[].found.tool', event: 'steps[].event' },
    ],
    // Its steps are in the order taken, checked in the sandbox so the agent
    // reorders a report that lists them otherwise.
    stepsInOrder: true,

    async build(row): Promise<AttemptTask> {
      const kind = attemptedSurface(row);
      const { productKey, capabilityKey, surface } = pairOf(row);
      const scope = scopeOf(row);
      const [company, snapshot, access, words, sources, signIn] =
        await Promise.all([
          reads.company(scope),
          reads.snapshot(scope),
          reads.access(scope, productKey, surface),
          reads.words(scope, productKey, capabilityKey, surface),
          reads.sources(scope, capabilityKey),
          kind === 'cli'
            ? reads.signIn(scope, productKey)
            : Promise.resolve(undefined),
        ]);
      // A pair is opened only where its job has words and its surface has
      // access: either missing is a caller's mistake.
      if (words === undefined)
        throw new InvariantViolationError(
          `job attempt ${row.id} has no words for ${capabilityKey}`,
        );
      const given = givenAccess(row, kind, access, signIn, reads.mail);
      const product = productOf(snapshot, productKey);
      if (product === undefined)
        throw new InvariantViolationError(
          `job attempt ${row.id} names line ${productKey}, which the record has not`,
        );
      const hints = hintsOf(product, capabilityKey, sources);
      return {
        prompt: attemptAgentPrompt({
          company,
          line: product.facts.name?.[0]?.value.text ?? productKey,
          job: words.text,
          outcome: words.outcome,
          surface: {
            kind,
            address: surfaceAddress(row, kind, product, given),
            ...(kind === 'mcp_server'
              ? { serverName: mcpServerOf(row, given).name }
              : {}),
          },
          access: given.sentence,
          account: given.account,
          ...hints,
          knownNames: knownNames(product, surface),
          turnLimit: JOB_MAX_TURNS,
          attemptShortId: row.id.slice(0, 8),
        }),
        maxTurns: JOB_MAX_TURNS,
        // A CLI's login may open a page in the browser (a device code).
        browser:
          kind === 'web_app' ||
          kind === 'website' ||
          (kind === 'cli' && given.browserState !== undefined),
        productHosts: attemptHosts(
          snapshot,
          kind,
          given.browserState?.signedInUrl,
          given.mcpServers,
        ),
        tools: given.readMail ? ['read_mail', 'report'] : ['report'],
        ...outcomeFilesTask(surface),
        ...(given.readMail ? { mailWaitMs: MAIL_WAIT_MS } : {}),
        secrets: [...given.secrets],
        ...(given.browserState === undefined
          ? {}
          : {
              browserState: {
                signedInUrl: given.browserState.signedInUrl,
                cookies: given.browserState.cookies,
                origins: given.browserState.origins,
              },
            }),
        // Getting in stores the signed-in state; a job attempt only uses it.
        saveBrowserState: false,
        environment: { ...given.environment },
        mcpServers: (given.mcpServers ?? []).map((server) => ({
          name: server.name,
          url: server.url,
          headers: { ...server.headers },
        })),
      };
    },

    productHostsOf: hostsOf,

    outcomeFilesOf: (row) => outcomeFilesOn(pairOf(row).surface),

    checkReport: (row, report, _tx, recorded) =>
      Promise.resolve(jobReportProblem(pairOf(row).surface, report, recorded)),
  };
}

/** The job kind as the product runs it, its reads built from its deps. */
export function jobKind(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Decrypts stored keys, logins and browser states. */
  readonly tokenKey: Buffer;
  readonly snapshots: SnapshotReader;
  readonly inbox: SimulationInbox | undefined;
  readonly words: JobReads['words'];
}): AttemptKindEntry<'job'> {
  return createJobKind({
    ...exploreRecordReads(deps),
    ...jobSourceReads(deps),
    access: createAttemptAccess(deps),
    words: deps.words,
    signIn: (scope, productKey) =>
      readHandedLogin(deps.database, deps.tokenKey, scope, productKey, {
        browserState: true,
      }),
    mail: deps.inbox !== undefined,
  });
}

/** One record file's lines, by their `seq`. */
function lines(text: string): Map<number, Record<string, unknown>> {
  const found = new Map<number, Record<string, unknown>>();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      // A torn last line, written as the agent was stopped, holds nothing.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (
      typeof value === 'object' &&
      value !== null &&
      'seq' in value &&
      typeof value.seq === 'number'
    )
      found.set(value.seq, value);
  }
  return found;
}

/** `/emails/` and `/emails` are one page; `/` stays itself. */
function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/u, '') : path;
}

/**
 * The rules over a job report that need the row's surface or the record
 * beside the one check every report passes: a
 * located report found its path on the asked surface; a browser path is a
 * product page the browser opened; a done outcome is a request or a page
 * (the shared check refuses a request the product did not accept; it also
 * holds the steps to the order taken, `stepsInOrder`, so the agent is told
 * in the sandbox). A failure is ours, so the pair is due again.
 */
export function jobReportProblem(
  surface: SimulationSurface,
  report: JobReport,
  recorded: {
    readonly pages: string;
    readonly productHosts: readonly string[];
  },
): string | null {
  return foundProblem(surface, report, recorded);
}

/** A located path is of the surface's kind; a browser path is a product page the browser opened. */
function foundProblem(
  surface: SimulationSurface,
  report: JobReport,
  recorded: {
    readonly pages: string;
    readonly productHosts: readonly string[];
  },
): string | null {
  const kind = FOUND_KIND[surface];
  const founds = report.steps.flatMap(({ found }) =>
    found === null ? [] : [found],
  );
  if (
    report.result === 'located' &&
    !founds.some((found) => found.kind === kind)
  )
    return `A located report on the ${surface} names no path of kind ${String(kind)}.`;

  const pages = [...lines(recorded.pages).values()].flatMap(({ url }) =>
    typeof url === 'string' && URL.canParse(url) ? [new URL(url)] : [],
  );
  for (const found of founds) {
    if (found.kind !== 'browser') continue;
    const host = found.host.toLowerCase();
    // The found path and each page's URL compared the same way, so
    // /analytics?view=agent-tools is the page opened at that address and
    // no other view (checkpoint 5, 2026-11-21; the query is kept everywhere,
    // parent's decision).
    // A path or host no URL can be made of is no page the browser opened.
    if (!URL.canParse(found.path, `https://${host}`))
      return `The path ${found.host}${found.path} is not a page the browser opened.`;
    const at = new URL(found.path, `https://${host}`);
    // A full URL as the path names its own host: it must be found.host's.
    if (at.hostname !== host)
      return `The path ${found.host}${found.path} is not a page the browser opened.`;
    const path = withoutTrailingSlash(at.pathname);
    if (!isProductHost(recorded.productHosts, host, path))
      return `The path's host ${found.host} is not one of the product's hosts (the path ${found.path} included).`;
    // One comparison for attempts and judging (`pagePath`): the path with
    // a trailing slash dropped, the query kept and sorted, the fragment
    // dropped.
    const address = pagePath(at);
    const opened = pages.some(
      (page) => page.hostname === host && pagePath(page) === address,
    );
    if (!opened)
      return `The path ${found.host}${found.path} is not a page the browser opened.`;
  }
  return null;
}
