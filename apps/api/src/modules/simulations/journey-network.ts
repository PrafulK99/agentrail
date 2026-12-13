import type {
  SimulationJourneyStep,
  SimulationNetworkRow,
} from '@agentrail/contracts';

type StepNetwork = SimulationJourneyStep['network'];

/**
 * The network record beside the steps. A request or connection
 * belongs to the step that was running when it began: step i runs from its
 * own start to the next step's. A line is written when its exchange or
 * connection ends, so its `at` can fall several steps later -- a dev
 * server's connection stays open for minutes -- and `startedAt` is the time
 * that says which step made it. One begun before the first step belongs to
 * none, and so do the setup's and the state reads' rows: they are not the
 * agent's.
 *
 * Lookups are left out: a lookup is the name before a connection. A refused
 * TLS handshake counts, with no bytes, under its server name, since a
 * program that gives up after it makes no passthrough; one with no server
 * name names no host and is left out, and so is an abandoned handshake, a
 * socket the program dropped itself. Grouped by host: the URL's host for an
 * exchange (the whole URL when it does not parse), the server name for a
 * passthrough (one with no server name names no host and is left out), and
 * "TCP port N" for a TCP connection: rows carry no IP address.
 */
export function networkByStep(
  starts: readonly string[],
  rows: readonly SimulationNetworkRow[],
): StepNetwork[] {
  const times = starts.map((start) => Date.parse(start));
  const byStep = times.map(() => new Map<string, StepNetwork[number]>());
  for (const row of rows) {
    if (row.phase !== 'agent') continue;
    const counted = countedOf(row);
    if (counted === undefined) continue;
    const began = Date.parse(row.startedAt);
    const step = times.findLastIndex((start) => start <= began);
    const hosts = byStep[step];
    if (hosts === undefined) continue;
    const seen = hosts.get(counted.host);
    hosts.set(counted.host, {
      host: counted.host,
      connections: (seen?.connections ?? 0) + 1,
      sent: (seen?.sent ?? 0) + counted.sent,
      received: (seen?.received ?? 0) + counted.received,
    });
  }
  return byStep.map((hosts) => [...hosts.values()]);
}

function countedOf(
  row: SimulationNetworkRow,
): { host: string; sent: number; received: number } | undefined {
  switch (row.type) {
    case 'exchange':
      return {
        // The URL is built from what the program sent.
        host: URL.canParse(row.url) ? new URL(row.url).host : row.url,
        sent: row.sent,
        received: row.received,
      };
    case 'tcp':
      return {
        host: `TCP port ${String(row.port)}`,
        sent: row.sent,
        received: row.received,
      };
    case 'passthrough':
      return row.serverName === undefined
        ? undefined
        : { host: row.serverName, sent: 0, received: 0 };
    case 'tls_refused':
      return row.serverName === undefined
        ? undefined
        : { host: row.serverName, sent: 0, received: 0 };
    case 'tls_abandoned':
      return undefined;
  }
}
