import type { SimulationNetworkRow } from '@agentrail/contracts';
import { expect, it } from 'vitest';
import { contactedHosts, sitesByReceived } from './network-summary';

const exchange = (seq: number, url: string): SimulationNetworkRow => ({
  type: 'exchange',
  seq,
  at: '2026-10-07T08:00:50.000Z',
  phase: 'agent',
  startedAt: '2026-10-07T08:00:15.000Z',
  method: 'GET',
  url,
  status: 200,
  ms: 120,
  sent: 0,
  received: 1_000,
  decrypted: true,
  keyPlaced: false,
});

// Fails if someone groups rows by the host as written again (the URL's
// host with its port, the server name in its case): Mailer's API reached at
// `api.mailer.test`, at `api.mailer.test:8443` and passed through as
// `API.mailer.test` is one host, not three, in the count and in the traffic
// table.
it('counts one host once, whatever its case or port', () => {
  const rows: SimulationNetworkRow[] = [
    exchange(1, 'https://api.mailer.test/emails'),
    exchange(2, 'https://api.mailer.test:8443/domains'),
    {
      type: 'passthrough',
      seq: 3,
      at: '2026-10-07T08:00:51.000Z',
      phase: 'agent',
      startedAt: '2026-10-07T08:00:51.000Z',
      serverName: 'API.mailer.test',
      why: 'the client refused the run certificate',
    },
  ];
  expect(contactedHosts(rows)).toBe(1);
  expect(sitesByReceived(rows).map(({ host }) => host)).toEqual([
    'api.mailer.test',
  ]);
});
