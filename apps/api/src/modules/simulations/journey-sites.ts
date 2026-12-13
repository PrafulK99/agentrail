import type {
  BrandSurfaceKind,
  BrandVaultSnapshot,
  SimulationJourneySite,
  SimulationJourneySurface,
} from '@agentrail/contracts';
import { hostOf as siteHostOf, pathOf } from '@agentrail/contracts/site';

import { ownedDomainsOf, recordedHosts } from '../../domain/product-hosts.js';
import { ownsHost } from '../simulation-judging/names.js';
import { requestsOf } from './call-kinds.js';
import { mcpServerName } from './mcp-server-name.js';
import type { JourneyStep } from './journey-stages.js';

/**
 * Whose site a journey's page is on, and which surface each step used, read
 * from the run's Brand Vault version by fixed rules. Pure: the snapshot and
 * the steps in. Judging keeps its own reading of surfaces; this one is the
 * journey's, for the screen that draws where the agent went.
 */

interface Owner {
  readonly name: string;
  /** Its places as `ownsHost` reads them: a host, or `host/path`. */
  readonly hosts: readonly string[];
}

/** A competitor, with its Brand Vault entity (`brand_entities.id`). */
interface Competitor extends Owner {
  readonly id: string;
}

/** What the vault says the workspace's products and its competitors are. */
export interface SiteOwners {
  readonly products: readonly Owner[];
  readonly competitors: readonly Competitor[];
  /** The places of the workspace's docs, sign-up and API surfaces. */
  readonly docs: readonly string[];
  readonly signUp: readonly string[];
  readonly api: readonly string[];
  /** The workspace's MCP servers, by the name their calls carry. */
  readonly servers: ReadonlySet<string>;
}

/**
 * The owners a snapshot names, by the places judging credits to each
 * (`recordedHosts`; a workspace product also owns its company's domains,
 * `ownedDomainsOf`), with each product named by its first name.
 *
 * `scenarioCompetitor` is the competitor the run's scenario names (a
 * head-to-head's `competitor_key`), a competitor of the run whether or not
 * the vault version it ran on lists it: a scenario keeps its competitor
 * while later versions drop it (measured: an Agentrail head-to-head against
 * amplitude.com on a version listing only tryscope.com). One the version
 * does not list is known by its key, its host, alone.
 */
export function siteOwnersOf(
  snapshot: BrandVaultSnapshot,
  competitorIds: ReadonlyMap<string, string>,
  scenarioCompetitor: string | null,
): SiteOwners {
  const owned = ownedDomainsOf(snapshot);
  const surfaces = [
    ...snapshot.company.surfaces,
    ...snapshot.products.flatMap((product) => product.surfaces),
  ];
  const placesOf = (kind: BrandSurfaceKind) =>
    surfaces
      .filter((surface) => surface.kind === kind)
      .flatMap((surface) => [
        ...(surface.facts.host ?? []).map(
          ({ value }) => `${value.host.toLowerCase()}${value.path ?? ''}`,
        ),
        ...(surface.facts.sign_up_url ?? []).flatMap(({ value }) =>
          placeOf(value.url),
        ),
      ]);
  return {
    products: snapshot.products.map((product) => ({
      name: product.facts.name?.[0]?.value.text ?? product.key,
      hosts: [...recordedHosts(snapshot, product.key), ...owned],
    })),
    competitors: [
      ...snapshot.competitors.map((competitor) => ({
        name: competitor.facts.name?.[0]?.value.text ?? competitor.key,
        id: competitorIdOf(competitorIds, competitor.key),
        hosts: recordedHosts({
          ...snapshot,
          company: {
            ...snapshot.company,
            key: competitor.key,
            facts: competitor.facts,
            surfaces: competitor.surfaces,
          },
          products: [],
        }),
      })),
      ...(scenarioCompetitor === null ||
      snapshot.competitors.some((one) => one.key === scenarioCompetitor)
        ? []
        : [
            {
              name: scenarioCompetitor,
              id: competitorIdOf(competitorIds, scenarioCompetitor),
              hosts: [scenarioCompetitor],
            },
          ]),
    ],
    docs: placesOf('docs'),
    signUp: [
      ...placesOf('sign_up'),
      ...(snapshot.company.facts.sign_up_url ?? []).flatMap(({ value }) =>
        placeOf(value.url),
      ),
    ],
    api: placesOf('api'),
    servers: new Set(
      surfaces
        .filter((surface) => surface.kind === 'mcp_server')
        .map(mcpServerName),
    ),
  };
}

/** An address as a place: `host/path`, or the host alone at its root. */
function placeOf(url: string): string[] {
  const host = siteHostOf(url);
  const path = pathOf(url);
  if (host === null || path === null) return [];
  return [path === '' ? host : `${host}${path}`];
}

/** An address's host and path ('/' at the root), or undefined when it names no host. */
function partsOf(url: string): { host: string; path: string } | undefined {
  const host = siteHostOf(url);
  if (host === null) return undefined;
  const path = pathOf(url);
  return { host, path: path === null || path === '' ? '/' : path };
}

/**
 * Whose site an address is on: one of the workspace's products, one of its
 * competitors, or, without a vault or a match, another host. Null when the
 * address names no host.
 */
export function siteOf(
  url: string,
  owners: SiteOwners | null,
): SimulationJourneySite | null {
  const parts = partsOf(url);
  if (parts === undefined) return null;
  const { host, path } = parts;
  const product = owners?.products.find((one) => ownsHost(one, host, path));
  if (product !== undefined)
    return { kind: 'workspace_product', name: product.name };
  const competitor = owners?.competitors.find((one) =>
    ownsHost(one, host, path),
  );
  if (competitor !== undefined)
    return {
      kind: 'competitor',
      competitorId: competitor.id,
      name: competitor.name,
    };
  return { kind: 'other', host };
}

/**
 * A snapshot competitor's entity id. Every competitor in a snapshot was
 * written from a `brand_entities` row of the same key, and a key belongs to
 * one entity for good, so a missing id is a broken vault, said by name.
 */
function competitorIdOf(ids: ReadonlyMap<string, string>, key: string): string {
  const id = ids.get(key);
  if (id === undefined) throw new CompetitorEntityMissingError(key);
  return id;
}

/** A snapshot names a competitor the workspace has no entity for. */
export class CompetitorEntityMissingError extends Error {
  override readonly name = 'CompetitorEntityMissingError';

  constructor(key: string) {
    super(`The Brand Vault has no competitor entity for ${key}.`);
  }
}

/** A sign-up page by its address, where the vault names none. */
const SIGN_UP_PATH = /\/(?:sign-?up|register|join|create-account)(?:\/|$)/i;

/** A docs page by its address, where the vault names none. */
const DOCS_HOST = /^(?:docs|developers?|dev)\./i;
const DOCS_PATH =
  /^\/(?:docs|documentation|guides|reference|api-reference)(?:\/|$)/i;

/** Which of the product's surfaces a page on its site is. */
function productPageSurface(
  url: string,
  owners: SiteOwners | null,
): SimulationJourneySurface {
  const parts = partsOf(url);
  if (parts === undefined) return 'other';
  const on = (places: readonly string[] | undefined) =>
    places !== undefined && ownsHost({ hosts: places }, parts.host, parts.path);
  if (on(owners?.signUp) || SIGN_UP_PATH.test(parts.path)) return 'signup';
  if (
    on(owners?.docs) ||
    DOCS_HOST.test(parts.host) ||
    DOCS_PATH.test(parts.path)
  )
    return 'docs';
  if (on(owners?.api)) return 'api';
  return 'website';
}

/**
 * Which surface a step used:
 *
 * - a page (fetched or in the browser) on the workspace's product is its
 *   sign-up, its docs, its API, or else its website, by the vault's places
 *   for each, and else by the address (`/signup`, `docs.`, `/docs`);
 * - an MCP call to one of the workspace's MCP servers is `mcp`;
 * - a shell command whose network call (a POST, any request that is not a
 *   page) reaches the workspace's product is `api`;
 * - a search, a page or an MCP server that is not the product's is `other`;
 * - everything else -- a shell, a file, a question to the user, the final
 *   answer -- is the agent's own `computer`.
 */
export function surfaceOf(
  step: Pick<JourneyStep, 'action' | 'subject' | 'tool' | 'input'>,
  page: {
    readonly url: string;
    readonly site: SimulationJourneySite | null;
  } | null,
  owners: SiteOwners | null,
): SimulationJourneySurface {
  if (step.action === 'web_search') return 'other';
  if (step.action === 'mcp_call') {
    const server = step.subject?.split(' · ')[0];
    return server !== undefined && owners?.servers.has(server) === true
      ? 'mcp'
      : 'other';
  }
  if (step.action === 'web_fetch' || step.action === 'browse') {
    return page?.site?.kind === 'workspace_product'
      ? productPageSurface(page.url, owners)
      : 'other';
  }
  if (step.tool !== null && owners !== null) {
    const reached = requestsOf({ tool: step.tool, input: step.input }).some(
      (request) =>
        !request.page &&
        siteOf(request.url, owners)?.kind === 'workspace_product',
    );
    if (reached) return 'api';
  }
  return 'computer';
}
