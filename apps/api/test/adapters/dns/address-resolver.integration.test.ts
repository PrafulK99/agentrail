import { createSocket, type Socket } from 'node:dgram';
import { describe, expect, it } from 'vitest';

import { createDnsAddressResolver } from '../../../src/adapters/dns/address-resolver.js';
import { AddressLookupUnavailableError } from '../../../src/ports/address-resolver.js';

/**
 * The DNS adapter against a real DNS server on this machine, over UDP, whose
 * answers each test chooses: what a visitor is told depends on how the
 * adapter reads them.
 */

const A = 1;
const AAAA = 28;

/** How this test's server answers one question. */
type Answer = { readonly address: string } | 'no such name' | 'silence';

/** The question's type, and where the question section ends. */
function question(query: Buffer): { type: number; end: number } {
  let offset = 12;
  while (query[offset] !== 0) offset += (query[offset] ?? 0) + 1;
  return { type: query.readUInt16BE(offset + 1), end: offset + 5 };
}

function reply(query: Buffer, answer: Exclude<Answer, 'silence'>): Buffer {
  const { type, end } = question(query);
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  // A response to a recursive query; NXDOMAIN (3) when the name is unknown.
  header.writeUInt16BE(answer === 'no such name' ? 0x8183 : 0x8180, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(answer === 'no such name' ? 0 : 1, 6);
  const asked = query.subarray(12, end);
  if (answer === 'no such name') return Buffer.concat([header, asked]);
  const data =
    type === A
      ? Buffer.from(answer.address.split('.').map(Number))
      : Buffer.from(answer.address.replaceAll(':', ''), 'hex');
  const record = Buffer.alloc(12);
  record.writeUInt16BE(0xc00c, 0); // the name, pointing at the question's
  record.writeUInt16BE(type, 2);
  record.writeUInt16BE(1, 4); // IN
  record.writeUInt32BE(60, 6);
  record.writeUInt16BE(data.length, 10);
  return Buffer.concat([header, asked, record, data]);
}

/** A DNS server answering each type of question as given, on a free port. */
async function dnsServer(
  answers: Readonly<Record<number, Answer>>,
): Promise<{ address: string; close: () => void }> {
  const socket: Socket = createSocket('udp4');
  socket.on('message', (query, from) => {
    const answer = answers[question(query).type] ?? 'silence';
    if (answer !== 'silence')
      socket.send(reply(query, answer), from.port, from.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  return {
    address: `127.0.0.1:${String(socket.address().port)}`,
    close: () => socket.close(),
  };
}

describe('looking a visitor’s address up in DNS', () => {
  // Fails if someone takes the IPv4 answer alone when the IPv6 one never
  // came: a private IPv6 address could hide behind it.
  it('is unavailable, never a partial answer, when one of the two answers never comes', async () => {
    const server = await dnsServer({ [A]: { address: '192.0.2.245' } });
    try {
      const resolver = createDnsAddressResolver({
        timeoutMs: 300,
        servers: [server.address],
      });

      await expect(resolver.addressesOf('example.com')).rejects.toBeInstanceOf(
        AddressLookupUnavailableError,
      );
    } finally {
      server.close();
    }
  });

  // Fails if someone treats a name that does not exist as DNS being
  // unavailable, so a mistyped address is told to try again.
  it('leads to no address when the name does not exist', async () => {
    const server = await dnsServer({
      [A]: 'no such name',
      [AAAA]: 'no such name',
    });
    try {
      const resolver = createDnsAddressResolver({
        timeoutMs: 300,
        servers: [server.address],
      });

      await expect(resolver.addressesOf('stirpe.test')).resolves.toEqual([]);
    } finally {
      server.close();
    }
  });

  // Fails if someone asks for IPv4 addresses only, so a private IPv6
  // address is never checked.
  it('answers every address of both kinds', async () => {
    const server = await dnsServer({
      [A]: { address: '192.0.2.245' },
      [AAAA]: { address: '2606:2800:0220:0001:0248:1893:25c8:1946' },
    });
    try {
      const resolver = createDnsAddressResolver({
        timeoutMs: 300,
        servers: [server.address],
      });

      await expect(resolver.addressesOf('example.com')).resolves.toEqual([
        '192.0.2.245',
        '2606:2800:220:1:248:1893:25c8:1946',
      ]);
    } finally {
      server.close();
    }
  });
});
