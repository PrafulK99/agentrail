import {
  namedResourceMetadata,
  object,
  readJson,
} from '@agentrail/agent-readiness';
import type { CaptureBundle, Observation } from '@agentrail/contracts';

import {
  unfinishedLists,
  type ConnectorInspectionInput,
} from './inspection.js';

/**
 * What the runner read, as the capture evidence the readiness checks read: the
 * same `mcp.runtime` and OAuth metadata observations a scan's collector
 * writes. Built in the API from a report, never on the runner.
 */

const COLLECTION_VERSION = 'connector-inspection@1';

function observation(
  input: ConnectorInspectionInput,
  fields: {
    readonly id: string;
    readonly url: string;
    readonly method: string;
    readonly status: number | null;
    readonly headers: readonly { name: string; value: string }[];
    readonly text: string | null;
    readonly payload: unknown;
    readonly cut?: boolean;
  },
): Observation {
  const unanswered = fields.status === null;
  return {
    id: fields.id,
    attemptId: 'inspection',
    resourceId: fields.url,
    surfaceIds: ['mcp-server'],
    requestedUrl: fields.url,
    finalUrl: fields.url,
    capturedAt: input.capturedAt,
    kind: 'protocol',
    request: { method: fields.method, headers: [], bodySha256: null },
    response: {
      status: fields.status,
      headers: fields.headers.map((h) => ({
        name: h.name.toLowerCase(),
        value: h.value,
      })),
      text: fields.text,
    },
    state: unanswered ? 'error' : fields.cut ? 'truncated' : 'complete',
    reasonCode: unanswered
      ? 'collection.network_error'
      : fields.cut
        ? 'collection.deadline_exhausted'
        : null,
    payload: fields.payload,
  };
}

function bundle(
  input: ConnectorInspectionInput,
  observations: readonly Observation[],
): CaptureBundle {
  return {
    schemaVersion: 1,
    collectionVersion: COLLECTION_VERSION,
    referenceTime: input.capturedAt,
    surfaces: [],
    observations,
  };
}

const runtimeProvenance = (input: ConnectorInspectionInput) => ({
  operation: 'mcp.runtime',
  sourceObservationId: 'inspection',
  contextUrl: input.serverUrl,
  expectedIdentifier: null,
  advertised: true,
});

/** The signed-in session's answers, or null when none was read. */
function session(input: ConnectorInspectionInput): Observation | null {
  const { mcp } = input.report;
  if (mcp === null) return null;
  const handshake = mcp.find((r) => r.method === 'initialize');
  const complete =
    input.report.outcome === 'inspected' && unfinishedLists(mcp).length === 0;
  return observation(input, {
    id: 'session',
    url: input.serverUrl,
    method: 'POST',
    status: 200,
    headers: [],
    text: null,
    // A session the runner did not finish reading, or a list it did not
    // read to the end, lists what it read and says it was cut short, so a
    // list it did not finish is not judged.
    cut: !complete,
    payload: {
      schemaVersion: 1,
      metadata: runtimeProvenance(input),
      mcp: {
        schemaVersion: 1,
        version:
          typeof handshake?.result.protocolVersion === 'string'
            ? handshake.result.protocolVersion
            : null,
        complete,
        results: mcp,
      },
    },
  });
}

/** The server's tools, as a scan would have read them signed in. */
export function sessionBundle(
  input: ConnectorInspectionInput,
): CaptureBundle | null {
  const read = session(input);
  return read ? bundle(input, [read]) : null;
}

/** RFC 8414 and OpenID discovery addresses for an issuer. */
function discoveryUrls(issuer: string): string[] {
  if (!URL.canParse(issuer)) return [];
  const url = new URL(issuer);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/u, '');
  return [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${url.origin}${path}/.well-known/openid-configuration`,
  ];
}

/**
 * The unsigned request's answer and every metadata document read: what the
 * sign-in checks read, as a scan's sign-in evidence.
 */
export function signInBundle(input: ConnectorInspectionInput): CaptureBundle {
  const { challenge, metadata } = input.report;
  const observations: Observation[] = [];
  if (challenge) {
    observations.push(
      observation(input, {
        id: 'challenge',
        url: input.serverUrl,
        method: 'POST',
        status: challenge.status,
        headers: challenge.headers,
        text: null,
        payload: {
          schemaVersion: 1,
          metadata: runtimeProvenance(input),
          mcp: {
            schemaVersion: 1,
            reasonCode:
              challenge.status === 401 ? 'mcp.public_auth_challenge' : null,
            results: [],
          },
        },
      }),
    );
  }
  // The challenge may name resource metadata outside the well-known path.
  const named = namedResourceMetadata(
    challenge?.headers.find((h) => h.name.toLowerCase() === 'www-authenticate')
      ?.value,
  );
  const isResource = (url: string) =>
    url === named || url.includes('/.well-known/oauth-protected-resource');
  const read = metadata.map((m) => ({
    ...m,
    doc: m.body === null ? null : readJson(m.body)?.value,
  }));
  const issuers = read.flatMap(({ url, doc }) =>
    isResource(url) && object(doc) && Array.isArray(doc.authorization_servers)
      ? doc.authorization_servers.filter(
          (s): s is string => typeof s === 'string',
        )
      : [],
  );
  read.forEach((m, index) => {
    const resource = isResource(m.url);
    const issuer =
      object(m.doc) && typeof m.doc.issuer === 'string'
        ? m.doc.issuer
        : (issuers.find((i) => discoveryUrls(i).includes(m.url)) ?? null);
    observations.push(
      observation(input, {
        id: `metadata-${String(index)}`,
        url: m.url,
        method: 'GET',
        status: m.status,
        headers: [{ name: 'content-type', value: 'application/json' }],
        text: m.body,
        payload: {
          schemaVersion: 1,
          metadata: {
            operation: resource
              ? 'oauth.protected-resource'
              : 'oauth.authorization-server',
            sourceObservationId: 'challenge',
            contextUrl: input.serverUrl,
            expectedIdentifier: resource ? input.serverUrl : issuer,
            advertised: true,
          },
        },
      }),
    );
  });
  return bundle(input, observations);
}
