import type {
  SimulationNetworkRow,
  SimulationRenderedRow,
} from '@agentrail/contracts';
import { expect, it } from 'vitest';
import { placeNetwork } from './network-timeline';

const log = (seq: number, at: string): SimulationRenderedRow => ({
  seq,
  at,
  kind: 'tools',
  content: [{ type: 'event', text: `row ${String(seq)}` }],
});

const lookup = (seq: number, at: string): SimulationNetworkRow => ({
  type: 'tcp',
  seq,
  at,
  phase: 'agent',
  startedAt: at,
  port: 5432,
  sent: 0,
  received: 0,
});

// Ended long after it began: it is placed when it began.
const connection: SimulationNetworkRow = {
  type: 'exchange',
  seq: 9,
  at: '2026-10-07T08:00:50.000Z',
  phase: 'agent',
  startedAt: '2026-10-07T08:00:15.000Z',
  method: 'GET',
  url: 'https://registry.npmjs.org/mailer',
  status: 200,
  ms: 35_000,
  sent: 0,
  received: 1_400_000,
  decrypted: true,
  keyPlaced: false,
};

const order = (entries: ReturnType<typeof placeNetwork>) =>
  entries.map((entry) =>
    entry.kind === 'log'
      ? `log ${String(entry.row.seq)}`
      : `net ${String(entry.row.seq)}`,
  );

it('places each network row between the rows it began between', () => {
  const rows = [
    log(1, '2026-10-07T08:00:10.000Z'),
    log(2, '2026-10-07T08:00:20.000Z'),
    log(3, '2026-10-07T08:00:30.000Z'),
  ];
  const network = [
    connection,
    lookup(1, '2026-10-07T08:00:05.000Z'),
    lookup(2, '2026-10-07T08:00:25.000Z'),
  ];

  expect(order(placeNetwork(rows, network, true))).toEqual([
    'net 1',
    'log 1',
    'net 9',
    'log 2',
    'net 2',
    'log 3',
  ]);
});

it('holds back what came after every loaded row until the log is read to its end', () => {
  const rows = [log(1, '2026-10-07T08:00:10.000Z')];
  const network = [lookup(1, '2026-10-07T08:00:40.000Z')];

  expect(order(placeNetwork(rows, network, false))).toEqual(['log 1']);
  expect(order(placeNetwork(rows, network, true))).toEqual(['log 1', 'net 1']);
});
