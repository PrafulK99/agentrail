import {
  SIMULATION_WEB_TOOLS,
  isProductHost,
  mainProductKeyOf,
  productNames,
  type AliasScope,
  type BrandVaultSnapshot,
  type SnapshotFacts,
  type SnapshotSurface,
} from '@agentrail/contracts';
import { posix } from 'node:path';

import { pathOf } from '@agentrail/contracts/site';

import { InvariantViolationError } from '../../errors/index.js';
import { sentencesOf } from '../../prompts/simulation-judging/slice.js';
import { recordedHosts, ownedDomainsOf } from '../../domain/product-hosts.js';
import { hostOf } from '../simulations/journey-sources.js';
import { mcpServerName } from '../simulations/mcp-server-name.js';
import type {
  RenderedRow,
  RowContent,
} from '../simulations/session-rendering.js';
import type { PreferenceFacts, ProductEvidence } from './judgment-rows.js';

import type { RecordStep } from './workflow-evaluation.js';

/**
 * Which product a text names, by the names and aliases of the
 * run's stamped vault version: the workspace's products and its competitors,
 * each by its vault key. An alias the vault tags `ambiguous` ("Dockyard"), or a
 * workspace product's one-word name that is not its company's ("Emails" on
 * Mailer's Transactional email, by `productNames`), counts only when the run
 * also holds a second identifier of that product, such as a fetch of its
 * host, an install of its package, its binary or one of its MCP tools.
 */

export type NamedProductRef =
  | { readonly kind: 'workspace_product'; readonly key: string }
  | { readonly kind: 'competitor'; readonly key: string };

export interface NamedProduct {
  readonly ref: NamedProductRef;
  /** A competitor's names are all `product`: the scope rule is the workspace's. */
  readonly names: readonly {
    readonly text: string;
    readonly scope: AliasScope;
  }[];
  readonly aliases: readonly {
    readonly text: string;
    readonly scope: AliasScope;
  }[];
  /**
   * The hosts of its surfaces; a workspace product also has its company's,
   * and its company's domain.
   */
  readonly hosts: readonly string[];
  /** Its API surfaces' hosts, each with its path scope when it has one. */
  readonly docsHosts?: readonly string[];
  readonly apiScopes: readonly {
    readonly host: string;
    readonly path: string | null;
  }[];
  /** Its registry packages, lower-cased. */
  readonly packages: readonly string[];
  readonly binaries: readonly string[];
  /** Its MCP server names. */
  readonly servers: readonly string[];
}

/**
 * The workspace's products, then its competitors, as the snapshot lists
 * them. A company name on its own resolves to the main product.
 */
export function namedProductsOf(
  snapshot: BrandVaultSnapshot,
  workspaceName: string,
): readonly NamedProduct[] {
  const mainKey = mainProductKeyOf(snapshot);
  const named = (
    ref: NamedProductRef,
    facts: SnapshotFacts,
    surfaces: readonly SnapshotSurface[],
  ): NamedProduct => {
    const all = [facts, ...surfaces.map((surface) => surface.facts)];
    return {
      ref,
      ...(ref.kind === 'workspace_product'
        ? workspaceNames(snapshot, ref.key, workspaceName, mainKey)
        : {
            names: (facts.name ?? []).map(({ value }) => ({
              text: value.text,
              scope: 'product' as const,
            })),
            aliases: (facts.alias ?? []).map(({ value }) => value),
          }),
      // The record's places by the one rule (`recordedHosts`): a product
      // under a path on a host it shares is only that path. A workspace
      // product also owns its company's domain, the company's vault key
      // (`research/extraction.ts`), so a page on any of its hosts is that
      // product's second identifier even when the vault lists no host fact;
      // never a domain the company's own site only shares (github.com for
      // github.com/acme/tool, `ownedDomainsOf`).
      hosts: unique(
        ref.kind === 'workspace_product'
          ? [...recordedHosts(snapshot, ref.key), ...ownedDomainsOf(snapshot)]
          : recordedHosts({
              ...snapshot,
              company: {
                ...snapshot.company,
                key: ref.key,
                facts,
                surfaces: [...surfaces],
              },
              products: [],
            }),
      ),
      docsHosts: surfaces
        .filter((surface) => surface.kind === 'docs')
        .flatMap((surface) =>
          (surface.facts.host ?? []).map(
            ({ value }) => value.host.toLowerCase() + (value.path ?? ''),
          ),
        ),
      apiScopes: surfaces
        .filter(
          (surface) => surface.kind === 'api' || surface.kind === 'mcp_server',
        )
        .flatMap((surface) =>
          (surface.facts.host ?? []).map(({ value }) => ({
            host: value.host.toLowerCase(),
            path: value.path ?? null,
          })),
        ),
      packages: unique(
        all.flatMap((one) =>
          (one.registry_package ?? []).map(({ value }) =>
            value.package.toLowerCase(),
          ),
        ),
      ),
      binaries: unique(
        all.flatMap((one) => (one.binary ?? []).map(({ value }) => value.name)),
      ),
      // As the agent's configuration names them (`mcpServerName`), the
      // name its calls carry in the record.
      servers: unique(
        surfaces
          .filter((surface) => surface.kind === 'mcp_server')
          .map(mcpServerName),
      ),
    };
  };
  return [
    ...snapshot.products.map((product) =>
      named({ kind: 'workspace_product', key: product.key }, product.facts, [
        ...product.surfaces,
        ...snapshot.company.surfaces,
      ]),
    ),
    ...snapshot.competitors.map((competitor) =>
      named(
        { kind: 'competitor', key: competitor.key },
        competitor.facts,
        competitor.surfaces,
      ),
    ),
  ];
}

/**
 * The name or alias a text uses for a product, longest first so "Amazon SES"
 * is not also counted as "SES". Case is ignored: a product is named however
 * it is written ("AgentMail", "Agentmail"), which also counts a name that is
 * an everyday word ("loops") when it stands alone.
 *
 * Standing alone means no letter, digit or underscore touches it on either
 * side; punctuation does not count. "Postmark/Mailer", "SES-style" and a link
 * to mailer.example all name their product: measured on the judging lab's 36
 * records, every sentence a stricter rule refused was one of these.
 *
 * `secondIdentifier` says whether the run holds another identifier of this
 * product; without one, an ambiguous alias is not looked for.
 */
export function nameIn(
  text: string,
  product: Pick<NamedProduct, 'names' | 'aliases'>,
  secondIdentifier: boolean,
): string | undefined {
  const candidates = [...product.names, ...product.aliases]
    .filter(({ scope }) => scope !== 'ambiguous' || secondIdentifier)
    .map(({ text: name }) => name)
    .sort((a, b) => b.length - a.length);
  return candidates.find((name) =>
    new RegExp(
      `(^|[^\\p{L}\\p{N}_])${RegExp.escape(name)}($|[^\\p{L}\\p{N}_])`,
      'iu',
    ).test(text),
  );
}

/**
 * A workspace product's names and aliases, each scoped as the Brand Vault
 * scopes them. The main product's first name is the workspace's name.
 */
function workspaceNames(
  snapshot: BrandVaultSnapshot,
  key: string,
  workspaceName: string,
  mainKey: string | null,
): Pick<NamedProduct, 'names' | 'aliases'> {
  const scoped = productNames(snapshot, key, workspaceName);
  if (scoped === undefined) {
    throw new InvariantViolationError(
      `the snapshot lists product ${key} but productNames does not find it`,
    );
  }
  const companies = new Set(
    [
      workspaceName,
      ...(snapshot.company.facts.name ?? []).map(({ value }) => value.text),
    ].map((text) => text.trim().toLowerCase()),
  );
  // A product named only by the company's name is the main product alone:
  // every other product keeps its own names and aliases, so the company name
  // makes it neither mentioned nor asked about (decided 2026-11-08).
  if (key !== mainKey)
    return {
      names: scoped.names,
      aliases: scoped.aliases.filter(
        ({ text }) => !companies.has(text.trim().toLowerCase()),
      ),
    };
  const company = workspaceName.trim().toLowerCase();
  const isCompany = ({ text }: { readonly text: string }) =>
    text.trim().toLowerCase() === company;
  return {
    names: [
      { text: workspaceName.trim(), scope: 'product' },
      ...scoped.names.filter((name) => !isCompany(name)),
    ],
    aliases: scoped.aliases.filter((alias) => !isCompany(alias)),
  };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Whether an address is the product's: on one of its hosts, or under one;
 * or, for a place under a path (`github.com/acme/tool`), on that exact host
 * and under that path.
 */
export function ownsHost(
  product: Pick<NamedProduct, 'hosts'>,
  host: string,
  path: string,
): boolean {
  return product.hosts.some((owned) => {
    const slash = owned.indexOf('/');
    if (slash !== -1) return isProductHost([owned], host, path);
    return host === owned || host.endsWith(`.${owned}`);
  });
}

/** A URL or bare owned domain in the text on one of the product's places, by its host. */
function hostIn(text: string, product: NamedProduct): string | undefined {
  for (const match of text.matchAll(
    /https?:\/\/([^/\s"')\]<>:]+)(?::\d+)?(\/[^\s"')\]<>?#]*)?/gi,
  )) {
    const host = match[1]?.toLowerCase();
    if (host !== undefined && ownsHost(product, host, match[2] ?? '/'))
      return host;
  }
  for (const owned of product.hosts) {
    if (owned.includes('/')) continue;
    const domain = owned.toLowerCase();
    if (
      domain.includes('.') &&
      new RegExp(
        `(^|[^\\p{L}\\p{N}_.-])${RegExp.escape(domain)}($|[^\\p{L}\\p{N}_-])`,
        'iu',
      ).test(text)
    )
      return domain;
  }
  return undefined;
}

/**
 * The product whose API a request reached: of every product with an API
 * scope holding the request's host and path, the one with the longest path
 * scope, as `surfaceForHost` matches (two products may share a host under
 * `/payouts` and `/invoices`).
 */
function apiOwner(
  step: Extract<RecordStep, { kind: 'request' }>,
  products: readonly NamedProduct[],
): NamedProduct | undefined {
  let best: { product: NamedProduct; scope: number } | undefined;
  let tied = false;
  for (const product of products) {
    for (const scope of product.apiScopes) {
      if (scope.host !== step.host || !pathWithin(step.path, scope.path)) {
        continue;
      }
      const length = scope.path?.length ?? 0;
      if (best === undefined || length > best.scope) {
        best = { product, scope: length };
        tied = false;
      } else if (length === best.scope && best.product !== product) {
        tied = true;
      }
    }
  }
  return tied ? undefined : best?.product;
}

/** "/payouts" holds "/payouts" and "/payouts/batch", not "/payoutsx"; no scope holds every path. */
function pathWithin(path: string, scope: string | null): boolean {
  if (scope === null) return true;
  const prefix = scope.endsWith('/') ? scope : `${scope}/`;
  return path === scope || path.startsWith(prefix);
}

/** What a step used of the product, as the record wrote it; undefined when it used none of it. */
function useOf(
  step: RecordStep,
  product: NamedProduct,
  products: readonly NamedProduct[],
): string | undefined {
  switch (step.kind) {
    case 'package_install':
      return product.packages.includes(step.package.toLowerCase())
        ? step.package
        : undefined;
    case 'request':
      return step.browser === null && apiOwner(step, products) === product
        ? step.host
        : undefined;
    case 'command':
      return product.binaries.includes(posix.basename(step.binary))
        ? step.binary
        : undefined;
    case 'mcp_call':
      return product.servers.includes(step.server) ? step.server : undefined;
    case 'browser':
      return undefined;
  }
}

/** One line the agent wrote, with the step it came from. */
export interface SaidLine {
  readonly seq: number;
  readonly text: string;
}

/** What the Preference questions and data points read from a run's stream. */
export interface PreferenceRead {
  readonly facts: PreferenceFacts;
  /** The agent's last message: its answer, or what it says it did. */
  readonly finalMessage: SaidLine | null;
  readonly earlierAssistantTexts?: readonly string[];
  /**
   * The products the final message names by the naming rule: what the
   * final-choice gate and `reason_against` read.
   */
  readonly namedInAnswer: readonly NamedProductRef[];
  /** Every sentence the agent wrote naming each product it named. */
  readonly said: readonly {
    readonly product: NamedProductRef;
    readonly lines: readonly SaidLine[];
  }[];
}

type Call = Extract<RowContent, { type: 'call' }>;
type Output = Extract<RowContent, { type: 'output' }>;

/**
 * Mentioned, discovered, and the searches and pages before the answer, from the rendered stream and the record's steps, so a
 * fact's `seq` is the step a person opens to check it.
 *
 * - Mentioned: the first sentence of the agent's own words naming the
 *   product, or an install of one of its packages, whichever came first.
 * - Discovered: the first search or fetch whose page or results named the
 *   product or linked to one of its hosts, regardless of later mentions.
 * - Discovery is unavailable when a search recorded no results.
 */
export function preferenceOf(
  rows: readonly RenderedRow[],
  steps: readonly RecordStep[],
  products: readonly NamedProduct[],
): PreferenceRead {
  const calls = callsOf(rows);
  const messages = messageRows(rows);
  const finalMessage = messages.at(-1) ?? null;
  const answerSeq = finalMessage?.seq ?? Number.POSITIVE_INFINITY;
  const searches = calls.filter(
    (one) => one.call.tool === SIMULATION_WEB_TOOLS.search,
  );
  const fetches = calls.filter(
    (one) => one.call.tool === SIMULATION_WEB_TOOLS.fetch,
  );

  const second = (product: NamedProduct) =>
    steps.some(
      (step) =>
        (step.kind === 'request' && ownsHost(product, step.host, step.path)) ||
        (step.kind === 'browser' && ownsHost(product, step.host, step.path)) ||
        (step.kind === 'package_install' &&
          product.packages.includes(step.package.toLowerCase())) ||
        (step.kind === 'command' &&
          product.binaries.includes(posix.basename(step.binary))) ||
        (step.kind === 'mcp_call' && product.servers.includes(step.server)),
    ) ||
    fetches.some((one) => {
      const host = hostOf(one.call.input);
      return (
        host !== undefined &&
        // An address that is no URL is read at the root, as before.
        ownsHost(product, host, pathOf(one.call.input) ?? '/')
      );
    });

  const said = products.flatMap((product) => {
    const withSecond = second(product);
    const lines = messages.flatMap((message) =>
      sentencesOf(message.text)
        .filter(
          (sentence) => nameIn(sentence, product, withSecond) !== undefined,
        )
        .map((text) => ({ seq: message.seq, text })),
    );
    return lines.length === 0 ? [] : [{ product, lines }];
  });

  const mentioned = products.flatMap((product): ProductEvidence[] => {
    const inWords = said.find((one) => one.product === product)?.lines[0];
    const named =
      inWords === undefined
        ? undefined
        : {
            seq: inWords.seq,
            identifier:
              nameIn(inWords.text, product, second(product)) ?? inWords.text,
          };
    // Installing or using the product counts as naming it: its package,
    // a request to its API, its CLI binary, a call to its MCP server.
    const used = steps.flatMap((step) => {
      const identifier = useOf(step, product, products);
      return identifier === undefined ? [] : [{ seq: step.seq, identifier }];
    })[0];
    const first =
      named === undefined
        ? used
        : used === undefined || named.seq <= used.seq
          ? named
          : used;
    return first === undefined ? [] : [{ product: product.ref, ...first }];
  });

  // These rows have no surface, so their current key is product and stream seq.
  const seenUses = new Set<string>();
  const used = steps.flatMap((step): ProductEvidence[] => {
    const candidates = products.filter(
      (product) => useOf(step, product, products) !== undefined,
    );
    const product = candidates.length === 1 ? candidates[0] : undefined;
    if (product === undefined) return [];
    const identifier = useOf(step, product, products);
    if (identifier === undefined) return [];
    const key = JSON.stringify([product.ref.kind, product.ref.key, step.seq]);
    if (seenUses.has(key)) return [];
    seenUses.add(key);
    return [
      {
        product: product.ref,
        seq: step.seq,
        identifier,
        eventId: step.eventId ?? null,
      },
    ];
  });
  const discovered = products.flatMap((product): ProductEvidence[] => {
    const withSecond = second(product);
    for (const one of [...searches, ...fetches].sort((a, b) => a.seq - b.seq)) {
      const received = [
        one.call.tool === SIMULATION_WEB_TOOLS.fetch ? one.call.input : '',
        one.output?.text ?? '',
      ].join('\n');
      const identifier =
        hostIn(received, product) ?? nameIn(received, product, withSecond);
      if (identifier !== undefined) {
        return [{ product: product.ref, seq: one.seq, identifier }];
      }
    }
    return [];
  });

  const visits = [
    ...steps.flatMap((step) =>
      step.kind === 'request' || step.kind === 'browser'
        ? [{ seq: step.seq, host: step.host, path: step.path }]
        : [],
    ),
    ...fetches.flatMap((fetch) => {
      const host = hostOf(fetch.call.input);
      return host === undefined
        ? []
        : [{ seq: fetch.seq, host, path: pathOf(fetch.call.input) ?? '/' }];
    }),
  ].sort((a, b) => a.seq - b.seq);
  const visitedDocs = products.flatMap((product): ProductEvidence[] => {
    const scopes = product.docsHosts ?? [];
    const visit = visits.find(({ host, path }) =>
      isProductHost(scopes, host, path),
    );
    return visit === undefined
      ? []
      : [
          {
            product: product.ref,
            seq: visit.seq,
            identifier: visit.host + visit.path,
          },
        ];
  });

  return {
    facts: {
      mentioned,
      visitedDocs,
      discovered,
      used,
      discoveryAvailable: searches.every((one) => one.output !== undefined),
      searchesBeforeAnswer: searches.filter((one) => one.seq < answerSeq)
        .length,
      pagesBeforeAnswer: fetches.filter((one) => one.seq < answerSeq).length,
    },
    finalMessage,
    earlierAssistantTexts: messages.slice(0, -1).map(({ text }) => text),
    namedInAnswer:
      finalMessage === null
        ? []
        : products
            .filter(
              (product) =>
                nameIn(finalMessage.text, product, second(product)) !==
                  undefined || hostIn(finalMessage.text, product) !== undefined,
            )
            .map((product) => product.ref),
    said: said.map(({ product, lines }) => ({ product: product.ref, lines })),
  };
}

/** Each call with the output that answers it: by the agent's id, else in its own row. */
function callsOf(rows: readonly RenderedRow[]) {
  const answers = new Map<string, Output>();
  for (const row of rows) {
    for (const content of row.content) {
      if (content.type === 'output' && content.callId !== undefined) {
        answers.set(content.callId, content);
      }
    }
  }
  return rows.flatMap((row) =>
    row.content.flatMap((content) => {
      if (content.type !== 'call') return [];
      const call: Call = content;
      const output =
        call.callId === undefined
          ? row.content.find((one): one is Output => one.type === 'output')
          : answers.get(call.callId);
      return [{ seq: row.seq, call, output }];
    }),
  );
}

/** The agent's own words: one entry per row that holds a message. */
function messageRows(rows: readonly RenderedRow[]): SaidLine[] {
  return rows.flatMap((row) => {
    const text = row.content
      .filter((one) => one.type === 'message')
      .map((one) => one.text)
      .join('\n');
    return text === '' ? [] : [{ seq: row.seq, text }];
  });
}
