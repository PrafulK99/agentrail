import { type SimulationNetworkRow } from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

/**
 * The host a row names, when it names one, read by `hostOf` (lower case, no
 * port), so `API.example.com:443` and `api.example.com` are one host counted
 * once. A TCP row has only a port.
 */
function rowHost(row: SimulationNetworkRow) {
  switch (row.type) {
    case 'exchange':
      return hostOf(row.url) ?? undefined;
    case 'passthrough':
    case 'tls_refused':
    case 'tls_abandoned':
      return row.serverName === undefined
        ? undefined
        : (hostOf(row.serverName) ?? undefined);
    case 'tcp':
      return undefined;
  }
}

export function contactedHosts(rows: readonly SimulationNetworkRow[]) {
  return new Set(
    rows.flatMap((row) => {
      const host = rowHost(row);
      return host === undefined ? [] : [host];
    }),
  ).size;
}

export interface SiteTraffic {
  host: string;
  received: number;
  sent: number;
  requests: number;
}

/** HTTP hosts, largest received body first. */
export function sitesByReceived(rows: readonly SimulationNetworkRow[]) {
  const sites = new Map<string, SiteTraffic>();
  for (const row of rows) {
    if (row.type !== 'exchange') continue;
    const host = rowHost(row);
    if (host === undefined) continue;
    const site = sites.get(host) ?? {
      host,
      received: 0,
      sent: 0,
      requests: 0,
    };
    site.received += row.received;
    site.sent += row.sent;
    site.requests += 1;
    sites.set(host, site);
  }
  return [...sites.values()].sort(
    (one, other) => other.received - one.received,
  );
}

export function trafficOf(rows: readonly SimulationNetworkRow[]) {
  let sent = 0;
  let received = 0;
  let connections = 0;
  for (const row of rows) {
    if (row.type === 'exchange' || row.type === 'tcp') {
      sent += row.sent;
      received += row.received;
    }
    if (row.type === 'tcp') connections += 1;
  }
  return { sent, received, connections };
}
