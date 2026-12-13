import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { hashedAddress } from '../../src/modules/journey-ingest/service.js';

export const at = 1_000_000;
export const address = '192.0.2.8';
export const keys = ['legacy-private-key', 'registry-private-key'];
/** A synthetic page request, every field filled, that each paired event starts from. */
export const baseEvent: LinkageEvent = linkageEventSchema.parse({
  schemaVersion: 1,
  id: 'human-0/1',
  tenant: 'lab',
  surface: 'edge',
  kind: 'http.request',
  start: 1_790_000_019_096,
  end: 1_790_000_019_948,
  observedAt: 1_790_000_024_006,
  hashKeyId: null,
  clock: 'edge',
  emittedBy: 'argus',
  resource: { serviceName: 'www.lab.example', serviceInstanceId: 'edge-www-1' },
  span: null,
  session: { id: 'session-human-0', previousId: null },
  http: {
    method: 'GET',
    host: 'www.lab.example',
    path: '/pricing',
    status: 200,
    location: null,
    contentType: 'text/html; charset=utf-8',
    linksOut: [],
    requestBytes: null,
    responseBytes: null,
    tool: null,
  },
  actor: {
    egress: 'home-person-0',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
    client: null,
    clientVersion: null,
    protocol: null,
    accept: null,
    fetchMetadata: null,
    network: null,
    signature: null,
    verifiedBot: null,
    transport: null,
  },
  principal: null,
  registration: null,
  markers: { served: [], seen: [] },
  content: null,
  redactions: [],
});
export function pairedEvent(
  id: string,
  lane: number,
  extra: Partial<LinkageEvent> = {},
): LinkageEvent {
  const hashed = hashedAddress(keys[lane]!, address);
  return {
    ...baseEvent,
    id,
    tenant: `tenant-${String(lane)}`,
    surface: 'http',
    kind: 'http.request',
    start: at,
    end: at + 20,
    observedAt: at + 100,
    hashKeyId: hashed.hashKeyId,
    principal: null,
    session: null,
    span: null,
    actor: { ...baseEvent.actor, egress: hashed.egress },
    http: {
      ...baseEvent.http!,
      method: 'GET',
      host: 'example.test',
      path: '/work',
      status: 200,
      tool: null,
    },
    ...extra,
  };
}
