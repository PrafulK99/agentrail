import type {
  AgentReadinessResourceMap,
  AgentReadinessResourceMapQuery,
  ReadinessResources,
  ReadinessRelationship,
  ReadinessResource,
} from '@agentrail/contracts';

import { invalidCursor } from '../../domain/keyset-cursor.js';

type Observation = ReadinessResources['observations'][number];

interface MappedScan {
  readonly resources: readonly ReadinessResource[];
  readonly observations: readonly Pick<Observation, 'resourceId' | 'state'>[];
  readonly relationships: readonly ReadinessRelationship[];
  readonly graphComplete: boolean;
  /** Each resource's URL, the surfaces' entry pages included. */
  readonly resourceUrls: ReadonlyMap<string, string | null>;
}

type Row = AgentReadinessResourceMap['items'][number];
type Link = Row['links'][number];
type Address = Pick<Row, 'url' | 'resourceId'>;
type MapRow = { address: Address; fetched: boolean; links: Map<string, Link> };
type MapFilters = Pick<
  AgentReadinessResourceMapQuery,
  'q' | 'host' | 'fetched'
>;

/** The states an observation reaches only once an answer came back. */
const ANSWERED: ReadonlySet<Observation['state']> = new Set([
  'complete',
  'missing',
]);

/**
 * Where a page of the map starts: the cursor is the position of the page's
 * first row. A scored result never changes, so a position names the same row
 * on every read.
 */
export function mapPosition(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d+$/.test(cursor)) invalidCursor();
  return Number(cursor);
}

/**
 * One page of a scan's resource map. Pure, so the rules are tested without
 * storage.
 *
 * The engine keeps each way the scan requested a URL as a resource of its
 * own (an HTML fetch, a browser render, a JSON fetch), and a link to a URL
 * runs from and to each of them. A member reads pages, so the resources at
 * one URL are one row, with every link any of them made, each once. A
 * resource with no URL is a row of its own, named by its id.
 *
 * A row is fetched when the scan got an answer for it, a 404 included: an
 * observation that is `complete` or `missing`. Every other state comes from
 * a failure, and some of those were never sent: another site or a path
 * robots.txt disallows (`blocked`), a page still queued when the time ran
 * out, a robots.txt that could not be read.
 *
 * Rows come in URL order, then the rows with no URL by id.
 */
export function resourceMapPage(
  scan: MappedScan,
  page: Omit<AgentReadinessResourceMapQuery, 'cursor'> & {
    readonly from: number;
  },
): AgentReadinessResourceMap {
  const addressOf = (resourceId: string): Address => {
    const url = scan.resourceUrls.get(resourceId) ?? null;
    return url === null ? { url, resourceId } : { url, resourceId: null };
  };
  const rows = new Map<string, MapRow>();
  const rowOf = (resourceId: string) => {
    const address = addressOf(resourceId);
    const key = JSON.stringify([address.url, address.resourceId]);
    let row = rows.get(key);
    if (!row) {
      row = { address, fetched: false, links: new Map() };
      rows.set(key, row);
    }
    return row;
  };
  for (const resource of scan.resources) rowOf(resource.id);
  for (const observation of scan.observations)
    rowOf(observation.resourceId).fetched ||= ANSWERED.has(observation.state);
  for (const relationship of scan.relationships) {
    const target = addressOf(relationship.targetResourceId);
    rowOf(relationship.sourceResourceId).links.set(
      JSON.stringify([target.url, target.resourceId, relationship.relation]),
      { ...target, relation: relationship.relation },
    );
  }
  const { matching, hosts, counts } = filterMapRows(rows.values(), page);
  const next = page.from + page.limit;
  return {
    items: matching.slice(page.from, next).map((row) => ({
      ...row.address,
      fetched: row.fetched,
      links: [...row.links.values()].sort(
        (a, b) =>
          byAddress(a, b) ||
          (a.relation === b.relation ? 0 : a.relation < b.relation ? -1 : 1),
      ),
    })),
    nextCursor: next < matching.length ? String(next) : null,
    total: matching.length,
    hosts,
    counts,
    graphComplete: scan.graphComplete,
  };
}

function filterMapRows(rows: Iterable<MapRow>, filters: MapFilters) {
  const search = filters.q?.toLowerCase();
  const hostFilter = filters.host?.toLowerCase();
  const counts = { all: 0, fetched: 0, notFetched: 0 };
  const groups = new Map<string, AgentReadinessResourceMap['hosts'][number]>();
  const matching: MapRow[] = [];
  for (const row of rows) {
    const { url } = row.address;
    if (search !== undefined && !url?.toLowerCase().includes(search)) continue;
    counts.all++;
    if (row.fetched) counts.fetched++;
    else counts.notFetched++;
    if (filters.fetched !== undefined && row.fetched !== filters.fetched)
      continue;

    const host = url === null ? null : new URL(url).host;
    if (host !== null) {
      let group = groups.get(host);
      if (!group) {
        group = { host, pages: 0, fetched: 0 };
        groups.set(host, group);
      }
      group.pages++;
      if (row.fetched) group.fetched++;
    }
    if (hostFilter === undefined || host === hostFilter) matching.push(row);
  }
  matching.sort((a, b) => byAddress(a.address, b.address));
  const hosts = [...groups.values()].sort((a, b) =>
    a.host.localeCompare(b.host),
  );
  return { matching, hosts, counts };
}

/** URLs in order, then the addresses with no URL by id. */
function byAddress(a: Address, b: Address): number {
  if ((a.url === null) !== (b.url === null)) return a.url === null ? 1 : -1;
  const left = a.url ?? a.resourceId ?? '';
  const right = b.url ?? b.resourceId ?? '';
  return left === right ? 0 : left < right ? -1 : 1;
}
