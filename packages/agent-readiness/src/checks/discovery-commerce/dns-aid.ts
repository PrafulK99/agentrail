import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import { EngineInvariantError } from '../../domain/engine-error.js';
import { assertion } from '../foundations/http.js';
import { verdict, base64Bytes } from './common.js';
function dnsName(
  packet: Uint8Array,
  offset: number,
  compressed: boolean,
): { name: string; end: number } | null {
  const labels: string[] = [];
  let cursor = offset,
    end = 0;
  const seen = new Set<number>();
  for (let steps = 0; steps < 128; steps++) {
    if (cursor >= packet.length || seen.has(cursor)) return null;
    seen.add(cursor);
    const size = packet[cursor++] ?? 0;
    if ((size & 192) === 192) {
      if (!compressed || cursor >= packet.length) return null;
      if (!end) end = cursor + 1;
      cursor = ((size & 63) << 8) | (packet[cursor] ?? 0);
      continue;
    }
    if (size > 63 || cursor + size > packet.length) return null;
    if (!size)
      return { name: labels.join('.').toLowerCase() + '.', end: end || cursor };
    const label = String.fromCharCode(
      ...packet.subarray(cursor, cursor + size),
    );
    if (!/^[a-zA-Z0-9_-]+$/.test(label)) return null;
    labels.push(label);
    cursor += size;
    if (labels.join('.').length > 253) return null;
  }
  return null;
}
/** The contract holds DNS packets as base64: one that is not is broken evidence. */
function evidenceBytes(value: string): Uint8Array {
  const bytes = base64Bytes(value);
  if (!bytes)
    throw new EngineInvariantError(
      'Reading a DNS packet failed: the evidence is not base64',
    );
  return bytes;
}
export function inspectDnsAid(o: Observation, b: CaptureBundle) {
  if (o.kind !== 'dns') return verdict(o, 'dns.invalid_capture');
  if (o.state !== 'complete' && o.state !== 'missing')
    return verdict(o, 'dns.resolver_unavailable');
  if (!o.payload.responses.length)
    return verdict(o, 'dns.resolver_unavailable');
  if (
    o.payload.responses.some(
      (r) => (r.rcode !== 0 && r.rcode !== 3) || r.truncated,
    )
  )
    return verdict(o, 'dns.resolver_unavailable');
  if (o.payload.responses.every((r) => r.rcode === 3))
    return verdict(o, 'absent');
  let found = false;
  let unresolved = false;
  for (const response of o.payload.responses)
    for (const r of response.records) {
      if (
        r.section !== 'answer' ||
        r.class !== 1 ||
        r.name.toLowerCase() !== o.payload.queryName ||
        ![12, 33, 64, 65, 16].includes(r.type)
      )
        continue;
      found = true;
      const packet = evidenceBytes(response.packetBase64),
        data = evidenceBytes(r.rdataBase64);
      if (
        r.rdataOffset + data.length > packet.length ||
        data.some((byte, i) => byte !== packet[r.rdataOffset + i])
      )
        return verdict(o, 'dns.invalid_packet_provenance');
      if (r.type === 16) {
        unresolved = true;
        continue;
      }
      const skip = r.type === 33 ? 6 : r.type === 12 ? 0 : 2;
      if (data.length < skip + 1) return verdict(o, 'dns.invalid_rdata');
      const target = dnsName(packet, r.rdataOffset + skip, r.type === 12);
      if (!target || target.end > r.rdataOffset + data.length)
        return verdict(o, 'dns.invalid_target');
      if (r.type === 12 || r.type === 33) {
        if (target.end !== r.rdataOffset + data.length)
          return verdict(o, 'dns.invalid_rdata');
        unresolved = true;
        continue;
      }
      const priority = u16(data, 0);
      if (!priority) {
        if (
          target.name === '.' ||
          target.name === r.name.toLowerCase() ||
          target.end !== r.rdataOffset + data.length
        )
          return verdict(o, 'dns.invalid_alias');
        const alias = b.observations.find(
          (x) => x.kind === 'dns' && x.payload.queryName === target.name,
        );
        if (!alias || alias.state !== 'complete') unresolved = true;
        continue;
      }
      const params = new Map<number, Uint8Array>();
      let position = target.end - r.rdataOffset,
        prior = -1;
      while (position < data.length) {
        if (position + 4 > data.length)
          return verdict(o, 'dns.invalid_svcparam');
        const key = u16(data, position),
          length = u16(data, position + 2);
        position += 4;
        if (key <= prior || position + length > data.length)
          return verdict(o, 'dns.invalid_svcparam');
        params.set(key, data.subarray(position, position + length));
        position += length;
        prior = key;
      }
      for (const [key, value] of params) {
        if (key === 0) {
          if (!value.length || value.length % 2)
            return verdict(o, 'dns.invalid_mandatory');
          let previous = 0;
          for (let i = 0; i < value.length; i += 2) {
            const mandatory = u16(value, i);
            if (mandatory <= previous || !params.has(mandatory))
              return verdict(o, 'dns.invalid_mandatory');
            if (![1, 2, 3, 4, 6].includes(mandatory)) unresolved = true;
            previous = mandatory;
          }
        } else if (key === 1) {
          if (!value.length) return verdict(o, 'dns.invalid_alpn');
          for (let i = 0; i < value.length;) {
            const length = value[i++] ?? 0;
            if (!length || i + length > value.length)
              return verdict(o, 'dns.invalid_alpn');
            i += length;
          }
        } else if (key === 2 && (value.length || !params.has(1)))
          return verdict(o, 'dns.invalid_no_default_alpn');
        else if (
          (key === 3 && value.length !== 2) ||
          (key === 4 && (!value.length || value.length % 4)) ||
          (key === 6 && (!value.length || value.length % 16))
        )
          return verdict(o, 'dns.invalid_svcparam');
        else if (![0, 1, 2, 3, 4, 6].includes(key)) unresolved = true;
      }
    }
  if (!found) return verdict(o, 'absent');
  return [
    assertion('wire-structure', 'pass', 'dns.standard_wire_valid', [o]),
    assertion(
      'draft-semantics',
      'unverified',
      unresolved
        ? 'dns.draft_or_reference_unsupported'
        : 'dns.draft_key_assignments_unavailable',
      [o],
    ),
  ];
}

function u16(data: Uint8Array, offset: number): number {
  return ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
}
