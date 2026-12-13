import { describe, expect, it } from 'vitest';

import {
  agentReadinessBrowserPayloadSchema,
  agentReadinessObservationSchema,
  canonicalDnsQueryIdentity,
  currentObservation,
  currentResourceId,
  legacyWireObservation,
  type Observation,
} from '../src/index.js';

/** An observation as the collector stored it, with the given changes. */
function stored(changes: Record<string, unknown>) {
  return {
    id: 'record',
    attemptId: 'attempt',
    resourceId: 'https://example.com/',
    surfaceIds: ['website'],
    requestedUrl: 'https://example.com/',
    finalUrl: 'https://example.com/',
    capturedAt: '2026-11-01T00:00:00Z',
    kind: 'http',
    request: { method: 'GET', headers: [], bodySha256: null },
    response: { status: 200, headers: [], text: 'ok' },
    state: 'complete',
    reasonCode: null,
    payload: null,
    ...changes,
  };
}

const dnsPayload = {
  schemaVersion: 1,
  queryName: '_index._agents.example.com.',
  queryTypes: [64],
  responses: [
    {
      queryName: '_index._agents.example.com.',
      queryType: 64,
      responderAddress: '192.0.2.1',
      transport: 'udp',
      rcode: 0,
      truncated: false,
      packetBase64:
        'AAGBgAABAAEAAAAABl9pbmRleAdfYWdlbnRzB2V4YW1wbGUDY29tAABAAAHADABAAAEAAAA8AAoAAQAAAQADAmgy',
      records: [
        {
          name: '_index._agents.example.com.',
          type: 64,
          class: 1,
          ttl: 60,
          section: 'answer',
          rdataOffset: 56,
          rdataBase64: 'AAEAAAEAAwJoMg==',
        },
      ],
    },
  ],
};

const browserPayload = {
  schemaVersion: 2,
  profile: 'argus-cft-153.0.8010.36-linux64-v1',
  browserVersion: '153.0.8010.36',
  representationProfile: 'argus-browser-direct-v1',
  restrictions: ['frames', 'non-get'],
  webmcp: {
    state: 'unsupported',
    api: null,
    revision: null,
    reasonCode: null,
  },
  tools: [],
  variants: [],
  requests: [],
  reasonCodes: [],
};

describe('currentObservation', () => {
  // Fails if someone drops the DNS identity from the names read: every DNS
  // record stored before the rename would no longer parse.
  it('reads a DNS record stored under the old identity as the canonical one', () => {
    const identity = canonicalDnsQueryIdentity(
      '_index._agents.example.com',
      [64],
    );
    const old = identity.replace(/^agentrail-dns:/, 'argus-dns:');
    const record = stored({
      kind: 'dns',
      resourceId: old,
      requestedUrl: old,
      finalUrl: old,
      payload: dnsPayload,
    });

    expect(() => agentReadinessObservationSchema.parse(record)).toThrow();
    expect(
      agentReadinessObservationSchema.parse(currentObservation(record)),
    ).toMatchObject({
      resourceId: identity,
      requestedUrl: identity,
      finalUrl: identity,
    });
  });

  // Fails if someone drops the browser profile from the names read: the
  // engine reads a payload it cannot parse as no browser evidence at all.
  it('reads a browser record stored under the old profile as the current one', () => {
    const oldIdentity = JSON.stringify([
      'GET',
      'https://example.com/',
      'argus-cft-153.0.8010.36-linux64-v1',
      null,
    ]);
    const record = agentReadinessObservationSchema.parse(
      currentObservation(
        stored({
          kind: 'browser',
          resourceId: oldIdentity,
          payload: browserPayload,
        }),
      ),
    );

    expect(
      agentReadinessBrowserPayloadSchema.parse(record.payload),
    ).toMatchObject({
      profile: 'agentrail-cft-153.0.8010.36-linux64-v1',
      representationProfile: 'agentrail-browser-direct-v1',
    });
    expect(JSON.parse(record.resourceId)).toEqual([
      'GET',
      'https://example.com/',
      'agentrail-cft-153.0.8010.36-linux64-v1',
      null,
    ]);
  });

  // Fails if someone drops one of the collector's coverage notes from the
  // names read: a capture it marked incomplete would read as complete.
  it.each(['metadata', 'link', 'challenge', 'payment'])(
    'reads the stored x-argus-%s-coverage note as the current one',
    (note) => {
      const record = agentReadinessObservationSchema.parse(
        currentObservation(
          stored({
            response: {
              status: 200,
              headers: [
                { name: 'content-type', value: 'text/html' },
                { name: `x-argus-${note}-coverage`, value: 'incomplete' },
              ],
              text: 'ok',
            },
          }),
        ),
      );

      expect(record.response.headers).toEqual([
        { name: 'content-type', value: 'text/html' },
        { name: `x-agentrail-${note}-coverage`, value: 'incomplete' },
      ]);
    },
  );

  // Fails if someone rewrites the old names anywhere in a record (a text
  // replace over the stored line): what a site served must stay as served.
  it('leaves a record stored under the current names, and every body, as stored', () => {
    const record = stored({
      response: {
        status: 200,
        headers: [{ name: 'x-agentrail-link-coverage', value: 'complete' }],
        text: 'Our docs mention x-argus-link-coverage and argus-dns:v1: verbatim.',
      },
    });

    expect(currentObservation(record)).toEqual(record);
  });
});

describe('currentResourceId', () => {
  // Fails if someone drops the DNS identity or the browser profile from the
  // resource ids read: a scan scored before the rename would compare against
  // a later one as every DNS and browser finding gone and appeared again.
  it.each([
    {
      resource: 'a DNS query',
      stored: 'argus-dns:v1:_index._agents.example.com.?types=64',
      current: 'agentrail-dns:v1:_index._agents.example.com.?types=64',
    },
    {
      resource: 'a browser read',
      stored: JSON.stringify([
        'GET',
        'https://example.com/',
        'argus-cft-153.0.8010.36-linux64-v1',
        null,
      ]),
      current: JSON.stringify([
        'GET',
        'https://example.com/',
        'agentrail-cft-153.0.8010.36-linux64-v1',
        null,
      ]),
    },
    {
      resource: 'any other resource',
      stored: 'https://example.com/argus-dns:v1:',
      current: 'https://example.com/argus-dns:v1:',
    },
  ])('reads $resource stored under the old name as the current one', (row) => {
    expect(currentResourceId(row.stored)).toBe(row.current);
    expect(currentResourceId(row.current)).toBe(row.current);
  });
});

describe('legacyWireObservation', () => {
  const identity = canonicalDnsQueryIdentity(
    '_index._agents.example.com',
    [64],
  );
  const current: Observation[] = [
    agentReadinessObservationSchema.parse(
      stored({
        kind: 'dns',
        resourceId: identity,
        requestedUrl: identity,
        finalUrl: identity,
        payload: dnsPayload,
      }),
    ),
    agentReadinessObservationSchema.parse(
      stored({
        kind: 'browser',
        resourceId: JSON.stringify([
          'GET',
          'https://example.com/',
          'agentrail-cft-153.0.8010.36-linux64-v1',
          null,
        ]),
        payload: {
          ...browserPayload,
          profile: 'agentrail-cft-153.0.8010.36-linux64-v1',
          representationProfile: 'agentrail-browser-direct-v1',
        },
      }),
    ),
    agentReadinessObservationSchema.parse(
      stored({
        response: {
          status: 200,
          headers: ['metadata', 'link', 'challenge', 'payment'].map((n) => ({
            name: `x-agentrail-${n}-coverage`,
            value: 'incomplete',
          })),
          text: 'Our docs mention x-agentrail-link-coverage verbatim.',
        },
      }),
    ),
  ];

  // Fails if someone writes a name the API before the rename cannot read
  // (a coverage note, the DNS identity or the browser profile under its new
  // name), or one `currentObservation` does not read back as it was.
  it('writes every renamed field under its old name, and reads back as it was', () => {
    const legacy = current.map(legacyWireObservation);
    const text = JSON.stringify(
      legacy.map((o) => ({ ...o, response: { ...o.response, text: null } })),
    );

    expect(text).not.toContain('agentrail');
    expect(text).toContain('argus-dns:v1:_index._agents.example.com.?types=64');
    expect(text).toContain('argus-cft-153.0.8010.36-linux64-v1');
    expect(text).toContain('argus-browser-direct-v1');
    expect(legacy[2]?.response.text).toBe(current[2]?.response.text);
    expect(
      legacy.map((o) =>
        agentReadinessObservationSchema.parse(currentObservation(o)),
      ),
    ).toEqual(current);
  });
});
