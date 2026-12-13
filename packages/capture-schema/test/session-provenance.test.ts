import { describe, expect, it } from 'vitest';

import {
  browserEventSchema,
  ingestEventSchema,
  linkageEventSchema,
} from '../src/index.js';

/** Minimal v0.7.0-shaped event fixture using synthetic example.com hosts. */
function baseUnstampedEvent(session: Record<string, unknown> | null) {
  return {
    schemaVersion: 1 as const,
    id: 'evt-session-provenance-1',
    surface: 'mcp' as const,
    kind: 'tool.call',
    start: 1_760_000_000_000,
    end: 1_760_000_000_050,
    clock: 'backend' as const,
    emittedBy: 'other' as const,
    resource: {
      serviceName: 'mcp.example.com',
      serviceInstanceId: 'inst-1',
    },
    span: null,
    session,
    http: {
      method: 'POST',
      host: 'mcp.example.com',
      path: '/mcp',
      status: 200,
      location: null,
      contentType: 'application/json',
      linksOut: [],
    },
    actor: {
      egress: null,
      userAgent: 'example-agent/1.0',
      client: 'example-mcp-client',
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    redactions: [],
  };
}

function baseLinkageEvent(session: Record<string, unknown> | null) {
  return {
    ...baseUnstampedEvent(session),
    tenant: 'workspace-example',
    observedAt: 1_760_000_000_100,
    hashKeyId: null,
  };
}

describe('session provenance (session.source)', () => {
  // A public browser cannot vouch for a session's origin.
  it('keeps provenance off public browser events', () => {
    const session = { id: 'cookie-1', previousId: null };
    const browser = {
      ...baseUnstampedEvent(session),
      surface: 'browser',
      clock: 'browser',
      actor: { egress: null, userAgent: null, client: null },
    };
    expect(browserEventSchema.safeParse(browser).success).toBe(true);
    expect(
      browserEventSchema.safeParse({
        ...browser,
        session: { ...session, source: 'cookie' },
      }).success,
    ).toBe(false);
  });

  // Fails if someone drops `source` from `linkageEventSchema.shape.session`
  // or omits one of the allowed session provenance values.
  it.each(['cookie', 'ephemeral', 'mcp', 'cli', 'consent', null] as const)(
    'accepts allowed session.source value %s on linkage and ingest events',
    (source) => {
      const session = { id: 'mcp:abc123:20760', previousId: null, source };
      const parsedLinkage = linkageEventSchema.parse(baseLinkageEvent(session));
      const parsedIngest = ingestEventSchema.parse(baseUnstampedEvent(session));

      expect(parsedLinkage.session).toEqual(session);
      expect(parsedIngest.session).toEqual(session);
    },
  );

  // Fails if someone makes `session.source` required, breaking v0.7.0
  // payloads that omit `source`.
  it('stays backward-compatible when v0.7.0 payloads omit session.source', () => {
    const legacySession = { id: 'visit-legacy-1', previousId: null };
    const parsedLinkage = linkageEventSchema.parse(
      baseLinkageEvent(legacySession),
    );
    const parsedIngest = ingestEventSchema.parse(
      baseUnstampedEvent(legacySession),
    );

    expect(parsedLinkage.session).toEqual(legacySession);
    expect(parsedIngest.session).toEqual(legacySession);
  });

  // Fails if someone widens `session.source` beyond the allowed enum values.
  it.each(['unknown', '', 'browser', 123])(
    'rejects invalid session.source value %s',
    (invalidSource) => {
      const session = {
        id: 'mcp:abc123:20760',
        previousId: null,
        source: invalidSource,
      };
      expect(
        linkageEventSchema.safeParse(baseLinkageEvent(session)).success,
      ).toBe(false);
      expect(
        ingestEventSchema.safeParse(baseUnstampedEvent(session)).success,
      ).toBe(false);
    },
  );

  // Fails if someone removes `.strict()` from the `session` object schema.
  it('keeps session strict by rejecting unrecognized properties', () => {
    const session = {
      id: 'mcp:abc123:20760',
      previousId: null,
      source: 'mcp',
      unexpectedField: 'nope',
    };
    expect(
      linkageEventSchema.safeParse(baseLinkageEvent(session)).success,
    ).toBe(false);
    expect(
      ingestEventSchema.safeParse(baseUnstampedEvent(session)).success,
    ).toBe(false);
  });
});
