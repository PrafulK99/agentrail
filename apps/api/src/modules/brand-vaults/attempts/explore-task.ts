import type {
  AttemptAccess,
  BrandVaultSnapshot,
  SnapshotSurface,
  StoredBrowserState,
} from '@agentrail/contracts';
import type { DatabaseRuntime, SimulationSurface } from '@agentrail/db';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { hostOf } from '@agentrail/contracts/site';

import { recordedHosts } from '../../../domain/product-hosts.js';
import { InvariantViolationError } from '../../../errors/index.js';
import { explorerPrompt } from '../../../prompts/brand-vaults/explorer.js';
import {
  PASSWORD_VARIABLE,
  type HandedAccount,
} from '../../../prompts/brand-vaults/key-maker.js';
import { findWorkspaceSite } from '../repository.js';
import { BrandVaultWorkspaceMissingError } from '../research/research-service.js';
import type { SnapshotReader } from '../snapshot-reader.js';
import type { AttemptRow, AttemptScope } from './attempt-repository.js';
import type { AttemptKindEntry, AttemptTask } from './attempt-tasks.js';
import { createAttemptAccess } from './attempt-access.js';
import { MAIL_WAIT_MS } from './getting-in-task.js';
import { readHandedAccount } from './keys-task.js';
import type { SimulationInbox } from '../../../ports/simulation-inbox.js';

/**
 * Exploring: the explorer maps one surface of the
 * signed-in product by its own navigation and reports the map. This is its
 * kind's entry in the attempt registry: its task, built inside the start
 * step and never returned from it, and the hosts its report's events must
 * be on.
 *
 * Three surfaces: the web app with the stored signed-in browser; an
 * MCP server connected with keys' key, or else signed in to here with our
 * saved login; a CLI from its own help, never logged in (parent's rulings,
 * 2026-11-21). An MCP or CLI explore never loads the web session.
 */

/**
 * The test setting for the first validation runs:
 * the turns and time those runs took replace both.
 */
const EXPLORE_MAX_TURNS = 60;
const EXPLORE_TIME_BUDGET_MS = 20 * 60 * 1000;

/** One of the company's lines as the explorer is told it. */
export interface ExploreLine {
  readonly key: string;
  readonly name: string;
  /** What the line is, from its category; null when the record has none. */
  readonly about: string | null;
}

/** What exploring reads, each scoped to the attempt's workspace. */
export interface ExploreReads {
  company(scope: AttemptScope): Promise<{ name: string; domain: string }>;
  /** The newest published version of the brand record. */
  snapshot(scope: AttemptScope): Promise<BrandVaultSnapshot>;
  /** Access's `attemptAccess`: how an attempt is in, or `none`. */
  access(
    scope: AttemptScope,
    productKey: string | null,
    surface: SimulationSurface,
  ): Promise<AttemptAccess>;
  /**
   * Our saved login for the line, as keys hands it over (`readHandedAccount`):
   * read only for an MCP server keys could not connect.
   */
  account(
    scope: AttemptScope,
    productKey: string | null,
  ): Promise<
    { readonly account: HandedAccount; readonly password?: string } | undefined
  >;
  /** The workspace inbox is set, so read_mail is given. */
  readonly mail: boolean;
}

/** The company and its record, read as research reads them. */
export function exploreRecordReads(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
}): Pick<ExploreReads, 'company' | 'snapshot'> {
  return {
    async company(scope) {
      const site = await findWorkspaceSite(deps.database, scope);
      if (site?.website_url == null || site.normalized_domain === null)
        throw new BrandVaultWorkspaceMissingError(
          'Exploring failed: the workspace is deleted, its organization is disabled, or it has no website',
        );
      return {
        name: site.name,
        domain:
          registrableDomain(site.website_url, { privateSuffixes: true }) ??
          site.normalized_domain,
      };
    },
    async snapshot(scope) {
      const versionId = await deps.snapshots.currentVersionId(scope);
      // Exploring is started after research publishes.
      if (versionId === undefined)
        throw new InvariantViolationError(
          'exploring was started before the brand record was published',
        );
      return deps.snapshots.readVaultSnapshot(scope, versionId);
    },
  };
}

/**
 * The company's lines: each product's name, with its category as what it
 * is. A product with no name fact has nothing to be called by, so it is not
 * offered as a line.
 */
export function linesOf(snapshot: BrandVaultSnapshot): ExploreLine[] {
  return snapshot.products.flatMap((product) => {
    const name = product.facts.name?.[0]?.value.text;
    if (name === undefined) return [];
    const category = product.facts.category?.[0]?.value;
    return [
      {
        key: product.key,
        name,
        about:
          category === undefined
            ? null
            : `${category.category} (${category.need})`,
      },
    ];
  });
}

/** The product's hosts: the record's, and the signed-in page's when there is one. */
function productHosts(
  snapshot: BrandVaultSnapshot,
  signedInUrl: string | undefined,
): string[] {
  // The record's places by the one rule (`recordedHosts`): a product under
  // a path on a host it shares is only that path.
  const hosts = recordedHosts(snapshot);
  if (signedInUrl !== undefined) hosts.push(...hostsOf(signedInUrl));
  return [...new Set(hosts)];
}

/**
 * The signed-in browser of a web-app explore. An explore is opened only
 * where access exists, so its absence is a caller's
 * mistake.
 */
function signedIn(
  row: AttemptRow,
  access: AttemptAccess,
): {
  readonly access: Exclude<AttemptAccess, 'none'>;
  readonly state: StoredBrowserState;
} {
  if (access === 'none' || access.browserState === undefined)
    throw new InvariantViolationError(
      `explore attempt ${row.id} has no signed-in browser for its web app`,
    );
  return { access, state: access.browserState };
}

/**
 * The row's surface in the record: the first of its kind on its line, the
 * company's own after the line's, as `productOf` reads them; the company's
 * alone for a row filed under the company.
 */
function recordSurfaceOf(
  snapshot: BrandVaultSnapshot,
  productKey: string | null,
  kind: SimulationSurface,
): SnapshotSurface | undefined {
  const line =
    productKey === null
      ? undefined
      : snapshot.products.find(({ key }) => key === productKey);
  return [...(line?.surfaces ?? []), ...snapshot.company.surfaces].find(
    (surface) => surface.kind === kind,
  );
}

/**
 * The host of an address, a surface's key (`mcp.mailer.example/mcp`, or a full
 * URL) or a page's URL, as `hostOf` reads it: none when it names none.
 */
function hostsOf(address: string): string[] {
  const host = hostOf(address);
  return host === null ? [] : [host];
}

/**
 * The CLI's install command: the record's `install_command` fact, on the CLI
 * surface or else anywhere on the line. A CLI with none
 * is not explored, so its absence here is a caller's mistake.
 */
function installOf(
  row: AttemptRow,
  snapshot: BrandVaultSnapshot,
  cli: SnapshotSurface | undefined,
): string {
  const line =
    row.product_key === null
      ? snapshot.company
      : snapshot.products.find(({ key }) => key === row.product_key);
  const owners = [
    ...(cli === undefined ? [] : [cli]),
    ...(line === undefined ? [] : [line, ...line.surfaces]),
  ];
  const command = owners
    .flatMap((one) => one.facts.install_command ?? [])
    .map(({ value }) => value.command)
    .find((one) => one.trim() !== '');
  if (command === undefined)
    throw new InvariantViolationError(
      `CLI explore attempt ${row.id} has no install command in the record`,
    );
  return command;
}

/** An explore row always names its surface. */
function surfaceOf(row: AttemptRow): SimulationSurface {
  if (row.surface === null)
    throw new InvariantViolationError(
      `explore attempt ${row.id} names no surface`,
    );
  return row.surface;
}

export function createExploreKind(
  reads: ExploreReads,
): AttemptKindEntry<'explore'> {
  const scopeOf = (row: AttemptRow): AttemptScope => ({
    orgId: row.org_id,
    workspaceId: row.workspace_id,
  });
  /** The tools every explore gets: the report, and read_mail where the inbox is set. */
  const toolsOf = () =>
    reads.mail
      ? { tools: ['report', 'read_mail'] as const, mailWaitMs: MAIL_WAIT_MS }
      : { tools: ['report'] as const };

  async function webAppTask(row: AttemptRow): Promise<AttemptTask> {
    const scope = scopeOf(row);
    const [company, snapshot, given] = await Promise.all([
      reads.company(scope),
      reads.snapshot(scope),
      reads.access(scope, row.product_key, 'web_app'),
    ]);
    const { access, state } = signedIn(row, given);
    const page = new URL(state.signedInUrl);
    const { tools, ...mail } = toolsOf();
    return {
      prompt: explorerPrompt({
        company,
        // The row names its surface by line and kind only, so the page it
        // was signed in on is its address (parent's ruling on the design's
        // "surface entity's facts", 2026-11-20).
        surface: {
          kind: 'web_app',
          address: `${page.host}${page.pathname.replace(/\/+$/, '')}`,
        },
        lines: linesOf(snapshot),
        access: access.howSupplied,
        turnLimit: EXPLORE_MAX_TURNS,
        attemptShortId: row.id.slice(0, 8),
        mail: reads.mail,
      }),
      maxTurns: EXPLORE_MAX_TURNS,
      browser: true,
      productHosts: productHosts(snapshot, state.signedInUrl),
      tools: [...tools],
      ...mail,
      secrets: [...access.secrets],
      browserState: {
        signedInUrl: state.signedInUrl,
        cookies: state.cookies,
        origins: state.origins,
      },
      // Getting in stores the signed-in state; exploring only uses it.
      saveBrowserState: false,
      environment: { ...access.environment },
      mcpServers: (access.mcpServers ?? []).map((server) => ({
        name: server.name,
        url: server.url,
        headers: { ...server.headers },
      })),
    };
  }

  async function mcpTask(row: AttemptRow): Promise<AttemptTask> {
    const scope = scopeOf(row);
    const [company, snapshot, access] = await Promise.all([
      reads.company(scope),
      reads.snapshot(scope),
      reads.access(scope, row.product_key, 'mcp_server'),
    ]);
    const server = recordSurfaceOf(snapshot, row.product_key, 'mcp_server');
    if (server === undefined)
      throw new InvariantViolationError(
        `MCP explore attempt ${row.id} has no MCP server in the record`,
      );
    const connected = access === 'none' ? undefined : access.mcpServers?.[0];
    // The saved login only where keys could not connect the server (an
    // OAuth sign-in, or none needed): the stored key is the way in otherwise.
    const handed =
      connected === undefined
        ? await reads.account(scope, row.product_key)
        : undefined;
    const { tools, ...mail } = toolsOf();
    return {
      prompt: explorerPrompt({
        company,
        surface: {
          kind: 'mcp_server',
          address: server.key,
          connectedAs: connected?.name ?? null,
          // The web app's sign-in page is not where it signs in: only where
          // the server asks.
          account:
            handed === undefined
              ? null
              : { ...handed.account, signInUrl: null },
        },
        lines: linesOf(snapshot),
        access:
          access === 'none'
            ? handed === undefined
              ? 'Nothing is stored for this server.'
              : 'Nothing is stored for this server; sign in as the account below if it asks.'
            : access.howSupplied,
        turnLimit: EXPLORE_MAX_TURNS,
        attemptShortId: row.id.slice(0, 8),
        mail: reads.mail,
      }),
      maxTurns: EXPLORE_MAX_TURNS,
      // A server's authorization page opens in it; never the web session.
      browser: true,
      productHosts: [
        ...new Set([
          ...productHosts(snapshot, undefined),
          ...hostsOf(server.key),
        ]),
      ],
      tools: [...tools],
      ...mail,
      secrets: [
        ...(access === 'none' ? [] : access.secrets),
        ...(handed?.password === undefined ? [] : [handed.password]),
      ],
      saveBrowserState: false,
      environment: {
        ...(access === 'none' ? {} : access.environment),
        ...(handed?.password === undefined
          ? {}
          : { [PASSWORD_VARIABLE]: handed.password }),
      },
      mcpServers:
        connected === undefined
          ? []
          : [
              {
                name: connected.name,
                url: connected.url,
                headers: { ...connected.headers },
              },
            ],
    };
  }

  async function cliTask(row: AttemptRow): Promise<AttemptTask> {
    const scope = scopeOf(row);
    const [company, snapshot] = await Promise.all([
      reads.company(scope),
      reads.snapshot(scope),
    ]);
    const cli = recordSurfaceOf(snapshot, row.product_key, 'cli');
    const install = installOf(row, snapshot, cli);
    const { tools, ...mail } = toolsOf();
    return {
      prompt: explorerPrompt({
        company,
        surface: { kind: 'cli', address: cli?.key ?? install, install },
        lines: linesOf(snapshot),
        // A CLI is mapped from its help and never logged in (parent's
        // ruling ), so no key or login is handed over.
        access: 'You are not logged in, and do not need to be.',
        turnLimit: EXPLORE_MAX_TURNS,
        attemptShortId: row.id.slice(0, 8),
        mail: reads.mail,
      }),
      maxTurns: EXPLORE_MAX_TURNS,
      browser: false,
      productHosts: productHosts(snapshot, undefined),
      tools: [...tools],
      ...mail,
      secrets: [],
      saveBrowserState: false,
      environment: {},
      mcpServers: [],
    };
  }

  return {
    timeBudgetMs: EXPLORE_TIME_BUDGET_MS,
    // A section's address must be in the page-log line it cites, and a
    // tool's or command's name in the line that listed it.
    literalFields: [
      { field: 'sections[].url', event: 'sections[].event' },
      { field: 'tools[].name', event: 'tools[].event' },
      { field: 'resources[].name', event: 'resources[].event' },
      { field: 'prompts[].name', event: 'prompts[].event' },
      { field: 'commands[].command', event: 'commands[].event' },
    ],

    async build(row) {
      const surface = surfaceOf(row);
      if (surface === 'web_app') return webAppTask(row);
      if (surface === 'mcp_server') return mcpTask(row);
      if (surface === 'cli') return cliTask(row);
      throw new InvariantViolationError(
        `explore attempt ${row.id} is on ${surface}, which is never explored`,
      );
    },

    async productHostsOf(row) {
      const scope = scopeOf(row);
      const surface = surfaceOf(row);
      const snapshot = await reads.snapshot(scope);
      if (surface === 'mcp_server') {
        const server = recordSurfaceOf(snapshot, row.product_key, surface);
        return [
          ...new Set([
            ...productHosts(snapshot, undefined),
            ...(server === undefined ? [] : hostsOf(server.key)),
          ]),
        ];
      }
      if (surface !== 'web_app') return productHosts(snapshot, undefined);
      const access = await reads.access(scope, row.product_key, surface);
      // A login removed while the attempt ran leaves access `none` by the
      // time its report arrives: the record's hosts alone still check it.
      return productHosts(
        snapshot,
        access === 'none' ? undefined : access.browserState?.signedInUrl,
      );
    },
  };
}

/**
 * The explore kind as the product runs it: the record and the workspace,
 * access's `attemptAccess`, keys' saved login, and read_mail where the
 * workspace inbox is set.
 */
export function exploreKind(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Decrypts stored keys, logins and browser states. */
  readonly tokenKey: Buffer;
  readonly snapshots: SnapshotReader;
  readonly inbox: SimulationInbox | undefined;
}): AttemptKindEntry<'explore'> {
  return createExploreKind({
    ...exploreRecordReads(deps),
    access: createAttemptAccess(deps),
    account: (scope, productKey) =>
      readHandedAccount(deps.database, deps.tokenKey, scope, productKey),
    mail: deps.inbox !== undefined,
  });
}
