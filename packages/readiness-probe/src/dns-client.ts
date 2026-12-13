import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { connect, isIP } from 'node:net';
import {
  canonicalDnsQueryIdentity,
  type AgentReadinessDnsPayload,
  type Observation,
} from '@agentrail/readiness-contracts';
import {
  DNS_TIMEOUT_MS,
  captureId,
  errorReason,
  failureState,
  operation,
  type CollectionContext,
} from './types.js';
import {
  DnsQueryTypeError,
  InvalidDnsPacketError,
  SiteFailureError,
} from './errors.js';
/** The largest DNS message the wire format can carry. */
const DNS_MESSAGE_BYTES = 65535;
type DnsResponse = AgentReadinessDnsPayload['responses'][number];
const typeCodes: Readonly<Record<string, number>> = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  PTR: 12,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  NAPTR: 35,
  DS: 43,
  RRSIG: 46,
  NSEC: 47,
  DNSKEY: 48,
  TLSA: 52,
  SVCB: 64,
  HTTPS: 65,
  URI: 256,
  CAA: 257,
};
function queryTypes(values: readonly string[]): number[] {
  return [
    ...new Set(
      values.map((value) => {
        const number =
          typeCodes[value.toUpperCase()] ??
          (/^TYPE\d+$/.test(value.toUpperCase()) ? Number(value.slice(4)) : 0);
        if (number < 1 || number > 65535)
          throw new DnsQueryTypeError(
            `Building a DNS query failed: ${value} is not a record type`,
          );
        return number;
      }),
    ),
  ].sort((a, b) => a - b);
}
function queryPacket(name: string, type: number, id: number): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id);
  header.writeUInt16BE(0x100, 2);
  header.writeUInt16BE(1, 4);
  const labels = name
    .slice(0, -1)
    .split('.')
    .flatMap((label) => [
      Buffer.from([label.length]),
      Buffer.from(label, 'ascii'),
    ]);
  const tail = Buffer.alloc(5);
  tail.writeUInt16BE(type, 1);
  tail.writeUInt16BE(1, 3);
  return Buffer.concat([header, ...labels, tail]);
}
// Every pointer traversal has a hard bound; offsets/lengths use checked Buffer reads.
function readName(
  packet: Buffer,
  start: number,
): { name: string; next: number } {
  let offset = start,
    next = start,
    jumped = false;
  const labels: string[] = [];
  const visited = new Set<number>();
  let length = 0;
  for (let hops = 0; hops < 128; hops++) {
    if (visited.has(offset)) throw new InvalidDnsPacketError();
    visited.add(offset);
    const size = packet.readUInt8(offset);
    if ((size & 0xc0) === 0xc0) {
      if (!jumped) next = offset + 2;
      offset = packet.readUInt16BE(offset) & 0x3fff;
      jumped = true;
      continue;
    }
    if (size > 63 || offset + 1 + size > packet.length)
      throw new InvalidDnsPacketError();
    offset++;
    if (!jumped) next = offset + size;
    if (size === 0) return { name: labels.join('.').toLowerCase() + '.', next };
    length += size + 1;
    if (length > 253) throw new InvalidDnsPacketError();
    labels.push(packet.subarray(offset, offset + size).toString('ascii'));
    offset += size;
  }
  throw new InvalidDnsPacketError();
}
function validateQuestion(
  packet: Buffer,
  query: Buffer,
  name: string,
  type: number,
) {
  if (packet.length < 12 || packet.length > DNS_MESSAGE_BYTES)
    throw new InvalidDnsPacketError();
  const flags = packet.readUInt16BE(2);
  if (
    packet.readUInt16BE(0) !== query.readUInt16BE(0) ||
    (flags & 0x8000) === 0 ||
    (flags & 0x7800) !== 0 ||
    packet.readUInt16BE(4) !== 1
  )
    throw new InvalidDnsPacketError();
  const question = readName(packet, 12);
  if (
    question.name !== name ||
    packet.readUInt16BE(question.next) !== type ||
    packet.readUInt16BE(question.next + 2) !== 1
  )
    throw new InvalidDnsPacketError();
  return { flags, question };
}
function parsePacket(
  packet: Buffer,
  query: Buffer,
  name: string,
  type: number,
  context: CollectionContext,
  transport: 'udp' | 'tcp',
): DnsResponse {
  const { flags, question } = validateQuestion(packet, query, name, type);
  const counts = [
    packet.readUInt16BE(6),
    packet.readUInt16BE(8),
    packet.readUInt16BE(10),
  ];
  let offset = question.next + 4;
  const records: DnsResponse['records'][number][] = [];
  for (const [sectionIndex, count] of counts.entries())
    for (let i = 0; i < count; i++) {
      const owner = readName(packet, offset);
      offset = owner.next;
      const recordType = packet.readUInt16BE(offset),
        recordClass = packet.readUInt16BE(offset + 2),
        ttl = packet.readUInt32BE(offset + 4),
        size = packet.readUInt16BE(offset + 8);
      offset += 10;
      if (offset + size > packet.length) throw new InvalidDnsPacketError();
      const section =
        sectionIndex === 0
          ? 'answer'
          : sectionIndex === 1
            ? 'authority'
            : 'additional';
      records.push({
        name: owner.name,
        type: recordType,
        class: recordClass,
        ttl,
        section,
        rdataOffset: offset,
        rdataBase64: packet.subarray(offset, offset + size).toString('base64'),
      });
      offset += size;
    }
  if (offset !== packet.length) throw new InvalidDnsPacketError();
  return {
    queryName: name,
    queryType: type,
    responderAddress: context.network.dnsServer.address,
    transport,
    rcode: flags & 15,
    truncated: Boolean(flags & 0x200),
    packetBase64: packet.toString('base64'),
    records,
  };
}
async function exchangeUdp(
  query: Buffer,
  context: CollectionContext,
  signal: AbortSignal,
): Promise<Buffer> {
  const endpoint = context.network.dnsServer;
  const socket = createSocket(isIP(endpoint.address) === 6 ? 'udp6' : 'udp4');
  return new Promise((resolve, reject) => {
    const abort = () =>
      finish(
        new SiteFailureError(
          'dns.timeout',
          'Querying DNS failed: the resolver did not answer in time',
        ),
      );
    let finished = false;
    function finish(error: Error | null, packet?: Buffer) {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      socket.close();
      if (error) reject(error);
      else if (packet) resolve(packet);
    }
    socket.once('error', (error) => finish(error));
    socket.on('message', (packet) => finish(null, packet));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      socket.bind(0, () => abort());
      return;
    }
    socket.connect(endpoint.port, endpoint.address, () => {
      if (signal.aborted) {
        abort();
        return;
      }
      socket.send(query, (error) => {
        if (error) finish(error);
      });
    });
  });
}
async function exchangeTcp(
  query: Buffer,
  context: CollectionContext,
  signal: AbortSignal,
): Promise<Buffer> {
  const endpoint = context.network.dnsServer;
  const socket = connect({
    host: endpoint.address,
    port: endpoint.port,
    signal,
  });
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0),
      done = false;
    function finish(error: Error | null, packet?: Buffer) {
      if (done) return;
      done = true;
      socket.destroy();
      if (error) reject(error);
      else if (packet) resolve(packet);
    }
    socket.once('error', (error) => finish(error));
    socket.once('close', () => {
      if (!done) finish(new InvalidDnsPacketError());
    });
    socket.once('connect', () => {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(query.length);
      socket.write(Buffer.concat([length, query]));
    });
    socket.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data.length > DNS_MESSAGE_BYTES + 2) {
        finish(new InvalidDnsPacketError());
        return;
      }
      if (data.length >= 2) {
        const length = data.readUInt16BE(0);
        if (length > DNS_MESSAGE_BYTES) finish(new InvalidDnsPacketError());
        else if (data.length >= length + 2)
          finish(null, data.subarray(2, 2 + length));
      }
    });
  });
}
async function lookup(
  name: string,
  type: number,
  context: CollectionContext,
): Promise<DnsResponse> {
  const signal = operation(context, DNS_TIMEOUT_MS);
  const query = queryPacket(name, type, randomInt(65536));
  try {
    let packet = await exchangeUdp(query, context, signal);
    let transport: 'udp' | 'tcp' = 'udp';
    const { flags } = validateQuestion(packet, query, name, type);
    // TC may leave the final RR incomplete. Only the matching header/question
    // must be parseable before replacing that packet with a TCP response.
    if (flags & 0x200) {
      packet = await exchangeTcp(query, context, signal);
      transport = 'tcp';
      if (validateQuestion(packet, query, name, type).flags & 0x200)
        throw new InvalidDnsPacketError();
    }
    return parsePacket(packet, query, name, type, context, transport);
  } catch (error) {
    // A packet shorter than its own counts makes a Buffer read run out.
    if (
      error instanceof RangeError &&
      'code' in error &&
      (error.code === 'ERR_OUT_OF_RANGE' ||
        error.code === 'ERR_BUFFER_OUT_OF_BOUNDS')
    )
      throw new InvalidDnsPacketError({ cause: error });
    throw error;
  }
}
export async function collectDns(
  name: string,
  recordTypes: readonly string[],
  context: CollectionContext,
): Promise<Observation> {
  const types = queryTypes(recordTypes);
  const queryName = name.toLowerCase().replace(/\.?$/, '.');
  const identity = canonicalDnsQueryIdentity(queryName, types);
  const responses: DnsResponse[] = [];
  const ordinal = context.nextOrdinal();
  let reason: string | null = null;
  try {
    for (const type of types) {
      const response = await lookup(queryName, type, context);
      responses.push(response);
      if (![0, 3].includes(response.rcode))
        throw new SiteFailureError(
          'dns.response_error',
          `Querying DNS failed: the resolver answered with error code ${String(response.rcode)}`,
        );
    }
  } catch (error) {
    reason = errorReason(error, context, 'dns');
  }
  return {
    id: captureId(context, identity, ordinal),
    attemptId: context.scanId,
    resourceId: identity,
    surfaceIds: [],
    requestedUrl: identity,
    finalUrl: identity,
    capturedAt: new Date().toISOString(),
    kind: 'dns',
    request: { method: 'QUERY', headers: [], bodySha256: null },
    response: { status: null, headers: [], text: null },
    state: reason
      ? failureState(reason)
      : responses.every((item) => item.rcode === 3 || item.records.length === 0)
        ? 'missing'
        : 'complete',
    reasonCode: reason,
    payload: { schemaVersion: 1, queryName, queryTypes: types, responses },
  };
}
