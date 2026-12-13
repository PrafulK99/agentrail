import {
  SIGNERS,
  SDK_DEFAULT_SIGNERS,
  CANARY_AGENT_SIGNERS,
} from '@agentrail/agent-identity';
import {
  ACTOR_LIMITS,
  ADDED_ON_THE_WAY,
  MAX_LINK_INDEX,
  browserEventSchema,
  ingestEventSchema,
  linkMarker,
  mintMarker,
  parseMarker,
} from '@agentrail/capture-schema';
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CLI_HEADER_VECTORS } from './support/cli-header-vectors.js';
import { HANDOFF_VECTOR } from './support/trace-handoff-vectors.js';
import { CLI_ATTRIBUTES } from '../src/modules/journey-ingest/otlp-cli.js';
import { MCP_ATTRIBUTES } from '../src/modules/journey-ingest/otlp-mcp.js';
import { normalizeOtlp } from '../src/modules/journey-ingest/otlp-normalize.js';
import { MCP_REQUEST_FACTS } from './support/mcp-request-facts.js';
import { OTLP_FIXTURES } from './support/otlp-contract-fixtures.js';

import {
  journeyBrowserCallSchema,
  journeyBrowserPayloadCallSchema,
  journeyIngestRequestSchema,
} from '../src/modules/journey-ingest/schema.js';

/**
 * What the collector takes and how the engine reads a marker, for the
 * Agentrail SDKs, which live outside argus (agentrail-js) and cannot import
 * the engine: they copy this file, with the argus commit it came from, and
 * check what they build against it.
 */

/** Random bytes a marker is minted from: both ends, and two in between. */
const RANDOM = [
  '0000000000000000',
  'ffffffffffffffff',
  '0123456789abcdef',
  'fedcba9876543210',
];

const LANES = [0, 1, 31, 32, MAX_LINK_INDEX];

/**
 * A schema as JSON Schema, as the collector reads a body. Zod writes a tuple
 * of nothing (a browser event serves no marker) with `prefixItems: []`, which
 * JSON Schema forbids, so a strict validator would refuse the whole schema;
 * `items: false` alone already says the array is empty.
 */
function jsonSchemaOf(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    io: 'input',
    override: ({ zodSchema, jsonSchema }) => {
      if (jsonSchema.prefixItems?.length === 0) delete jsonSchema.prefixItems;
      // Both SDK capture inputs reserve the model field only to reject it.
      if (
        zodSchema === browserEventSchema.shape.actor ||
        zodSchema === ingestEventSchema.shape.actor
      )
        delete jsonSchema.properties?.model;
    },
  });
}

function bytesOf(hex: string): Uint8Array {
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
}

function markers() {
  const minted = RANDOM.map((random) => ({
    random,
    marker: mintMarker(bytesOf(random)),
  }));
  const zero = mintMarker(bytesOf('0000000000000000'));
  const sample = mintMarker(bytesOf('0123456789abcdef'));
  const linked = minted.flatMap(({ marker }) =>
    LANES.map((lane) => ({
      marker,
      lane,
      linked: linkMarker(marker, lane),
    })),
  );
  const check = sample.at(-1);
  const raws = [
    sample,
    linkMarker(sample, 7),
    sample.toLowerCase(),
    `${sample.slice(0, 5)}-${sample.slice(5)}`,
    zero.replaceAll('0', 'O'),
    `${sample.slice(0, -1)}${check === 'Z' ? 'Y' : 'Z'}`,
    `U${sample.slice(1)}`,
    sample.slice(0, -1),
    '600',
    'getting-started',
  ];
  return {
    maxLinkIndex: MAX_LINK_INDEX,
    minted,
    linked,
    parsed: raws.map((raw) => ({ raw, result: parseMarker(raw) })),
  };
}

/** A hex digest's first 32 characters, as every CLI SDK and server SDK cuts one. */
function cut(digest: string): string {
  return digest.slice(0, 32);
}

describe('The SDK contract', () => {
  // Fails if someone edits a CLI vector by hand: the SDKs copy them as the
  // truth, and a CLI and a server would derive different sessions.
  it('holds CLI session vectors that hash as they say', () => {
    for (const vector of CLI_HEADER_VECTORS.sessionKeys)
      expect(
        cut(
          createHash('sha256')
            .update(
              `agentrail-cli-session\0${vector.scope}\0${vector.from}\0${vector.source}`,
            )
            .digest('hex'),
        ),
      ).toBe(vector.key);
    for (const vector of CLI_HEADER_VECTORS.sessionFiles)
      expect(
        `cli-session-${createHash('sha256')
          .update(`${vector.scope}\0${vector.agent ?? ''}`)
          .digest('hex')
          .slice(0, 16)}.json`,
      ).toBe(vector.file);
    const { hashKey, session, hash } = CLI_HEADER_VECTORS.keyedSession;
    expect(
      cut(createHmac('sha256', hashKey).update(session).digest('hex')),
    ).toBe(hash);
  });

  // Regenerate after an intended change to what the collector takes or how
  // the engine reads a marker, then copy the file to agentrail-js:
  // pnpm --filter @agentrail/api test:unit -u
  it('matches the committed agentrail/apps/api/sdk-contract.json', async () => {
    for (const fixture of OTLP_FIXTURES.accepted) {
      const batch = normalizeOtlp(fixture);
      expect(batch.spans).toHaveLength(fixture.expected.spans);
      expect(batch.events.map((entry) => entry.event)).toMatchObject(
        fixture.expected.events,
      );
      expect(batch.logs).toMatchObject(fixture.expected.logs);
      if ('mcp' in fixture.expected) {
        expect(batch.events.map((entry) => entry.mcp)).toEqual(
          fixture.expected.mcp,
        );
        expect(batch.events.map((entry) => entry.payload ?? null)).toEqual(
          fixture.expected.payloads,
        );
      }
    }
    for (const fixture of OTLP_FIXTURES.refused)
      expect(() => normalizeOtlp(fixture)).toThrow();
    const contract = {
      notes: [
        'Performance evidence requires source-granted operation permissions and an explicit operation hash/key ID. A resend cannot add or change evidence; the first authenticated producer is retained. Plugin calls without an operation reference remain unassigned. Unknown package releases are never replaced by the latest package.',
        'Location is an annotation: a resent event retains its first stored actor.location even when a later lookup differs. Other event facts must match.',
        'What the Agentrail collector accepts and how it reads a marker. Generated by apps/api/test/sdk-contract.test.ts.',
        'ingestRequest is the body of POST /ingest/events; browserCall is the body of POST /ingest/browser; browserPayloadCall is the body of POST /ingest/browser/payloads?key=<the public key of a browser source>, one WebMCP tool run with the content its page captured, sent as JSON text while the page is open. The key is in the query, never the body, and is checked before the body is read; a call is at most 1 MiB, and a payload is truncated only when the call cannot fit otherwise, its truncated flag set.',
        "A WebMCP tool run (kind agent.tool.executed) carries webmcp: the tool name (null where it does not match http.tool's pattern), how it ended (answered, threw, or is_error for a result that said it failed), and the JSON size of its arguments and result. Never their content, except in browserPayloadCall.",
        'The collector removes and counts unknown fields and refuses invalid values for recognized fields. During Phase 1, POST /ingest/events and POST /ingest/browser reject actor.model with HTTP 400, including when its value is null. The SDK schemas omit actor.model.',
        'The collector also refuses what these schemas cannot say: an event timed more than 30 days before its call arrives, or more than a day after; an event carrying a hashed address, principal or registration in a call whose component names no hashKeyId; a fingerprint naming more than 64 components, or with a component nested more than 32 levels deep; and a string or field name anywhere in a body holding a NUL (U+0000) or half a surrogate pair.',
        'markers.parsed is the engine reading each raw value as an agent sent it back: case ignored, "-" dropped, I and L read as 1 and O as 0.',
      ],
      ingestRequest: jsonSchemaOf(journeyIngestRequestSchema),
      browserCall: jsonSchemaOf(journeyBrowserCallSchema),
      browserPayloadCall: jsonSchemaOf(journeyBrowserPayloadCallSchema),
      otlp: {
        protocolDefinitions: 'open-telemetry/opentelemetry-proto@v1.9.0',
        traces: {
          path: '/ingest/otlp/v1/traces',
          messageType:
            'opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest',
        },
        logs: {
          path: '/ingest/otlp/v1/logs',
          messageType:
            'opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest',
        },
        encodings: ['application/x-protobuf', 'application/json'],
        fixtures: OTLP_FIXTURES,
        resourceAttributes: {
          componentName: 'agentrail.component.name',
          componentVersion: 'agentrail.component.version',
          hashKeyId: 'agentrail.hash_key_id',
          captureSurfaces: 'agentrail.capture.surfaces',
        },
        spanAttributes: {
          verifiedIdentity: 'agentrail.identity.verified',
          principalKind: 'agentrail.principal.kind',
          principalHash: 'agentrail.principal.id_hash',
          actingUserHash: 'agentrail.principal.acting_user_hash',
          clientAddressHash: 'agentrail.client.address_hash',
          explicitStep: 'agentrail.step',
          stepSurface: 'agentrail.step.surface',
          stepKind: 'agentrail.step.kind',
          verifiedIngress: 'agentrail.ingress.verified',
          operationNamespace: 'agentrail.operation.namespace_id',
          operationHash: 'agentrail.operation.hash',
          performanceEnvironment: 'agentrail.environment',
          workflowRole: 'agentrail.workflow.role',
          workflowEventName: 'agentrail.workflow.event_name',
          pluginBinding: 'agentrail.plugin.binding_id',
          pluginInvocation: 'agentrail.plugin.invocation_id',
        },
        mcpAttributes: {
          ...MCP_ATTRIBUTES,
          methodName: 'mcp.method.name',
          rpcMethod: 'rpc.method',
          toolName: 'gen_ai.tool.name',
          promptName: 'gen_ai.prompt.name',
          clientName: 'agentrail.mcp.client.name',
          clientVersion: 'agentrail.mcp.client.version',
          protocolVersion: 'agentrail.mcp.protocol.version',
        },
        mcpSpans: {
          name: 'Transport span: mcp.<method>, or mcp.<method>:<name> for tools/call, resources/read and prompts/get (the tool, the requested resource URI without its userinfo, query or fragment, the prompt), at most 256 UTF-16 units; with no name, mcp.<method> and no colon. Handler span: mcp.<method>:<the name the tool, resource or prompt was registered under>.',
          transport:
            "One span per JSON-RPC message the server received, set as a step (agentrail.step true, agentrail.step.surface mcp, agentrail.step.kind tool.call for tools/call and mcp.<method> otherwise), with layer transport. protocol.version is what that message carried (its _meta, the mcp-protocol-version header, or for initialize its params), never a negotiated value; client.name and client.version are the message's own _meta clientInfo where it carries one, else what the client declared in its initialize. ERROR status for a JSON-RPC error answer, whatever raised it (jsonrpc.error_code set to the code on the wire when it is a 32-bit integer, -2147483648 to 2147483647, and omitted otherwise: the collector refuses an export carrying one outside that range), a tool result with isError (result.is_error true), a tool whose handler threw (error.type the thrown error's own type name, result.is_error kept true where the server answered the throw with an isError result of its own), or a request the transport refused with an HTTP status of 400 or more and no JSON-RPC answer.",
          errorTypes:
            "error.type on an ERROR span: McpJsonRpcError for a JSON-RPC error answer, tool_error for a tool result with isError (older SDKs used McpOperationError or mcp.toolResultError, which remain supported), McpTransportRejected for a request refused with no JSON-RPC answer, otherwise the thrown error's own type name. The collector reads a call's outcome in this order, the first that says one winning: a JSON-RPC error code (error); an ERROR span whose error.type is none of the tool-error names, a handler that threw (error); result.is_error true, or an ERROR span with a tool-error name (tool_error); an HTTP status of 400 or more (error). A thrown tool is a failed call, a result marked isError a failed result.",
          standardNames:
            'mcp.method.name on transport and handler spans; gen_ai.tool.name for tools/call and gen_ai.prompt.name for prompts/get, using the requested name on transport spans and the registered name on handler spans, bounded to 256 UTF-16 units. Resources have no name attribute: mcp.resource.uri is omitted.',
          handler:
            'A tool, resource or prompt callback inside a transport span: its child, layer handler, and no step (no agentrail.step). Alone, as an SDK without the transport wrapper sends it, it is the step itself and carries what a transport span would where the callback can see it: client name, version and protocol, session.id_hash, and result.is_error for a tools/call result with isError.',
          sizes:
            'request.bytes and response.bytes are the UTF-8 length of the JSON-RPC message as the SDK encodes it, without whitespace.',
          requestFacts:
            "On a step span (a transport span, or a handler span that is the step) of a message that came by HTTP: http.request.method and url.full of the HTTP request that carried it, http.response.status_code where it was answered over HTTP, user_agent.original, and the request's header facts: agentrail.http.request.header_names, the names of its headers as the server received them, comma-joined, never a value, in arrival order and case where the runtime keeps them (lower-cased, in any order, where it does not), Host included; agentrail.http.request.accept and agentrail.http.request.accept_encoding, the two headers' values as sent, each absent where the request sent none. agentrail.mcp.jsonrpc.id is the message's JSON-RPC id as text (a number in decimal), absent on a notification; gen_ai.tool.name on a tools/call names the tool asked for. A message over stdio sends none of these. Every message of a batched request carries that request's facts. The collector leaves out what a proxy adds (the names headerNames.addedOnTheWay matches) and keeps the first 40 names within 512 characters; a list holding anything but header names, an id past 128 characters, or a value holding a NUL or half a surrogate pair is not taken, and the event names it in redactions. mcpRequestFacts holds two requests as their clients wrote them and the attributes an SDK sends for each.",
          session:
            'session.id_hash is the keyed hash (the resource hash key, as principal ids are hashed) of the Mcp-Session-Id the server issued, never an id only a request carried; absent where the server issued none (stateless HTTP, stdio, the 2026-07-28 protocol). It needs agentrail.hash_key_id on the resource.',
          payloads:
            "request.payload (the request params) and response.payload (the result, or the error object) are sent only when the application turns payload capture on, which needs a redact hook, as JSON text after it; a hook that drops the payload sends neither, and one that fails or returns what is not JSON is the loss code payload_redact_failed. A request with no answer (a notification, a cancelled request) still sends its request payload. No length of ours bounds them, except that a span's two payloads together are cut to limits.mcpPayloadBytes (UTF-8, on a character boundary), the longer first, with its truncated flag set, so one span always fits an export. An SDK holds at most 64 MiB of payload text per queue (loss code payload_budget). The collector keeps them only for a source whose Admin turned payload capture on.",
        },
        mcpRequestFacts: MCP_REQUEST_FACTS,
        cliAttributes: CLI_ATTRIBUTES,
        cliSpans:
          "On the entry span of a request whose x-agentrail-cli header reads (cliHeader), a server SDK sets cliAttributes from what it said: name, version, command, run_id, sequence (an integer), mode, session.source, agent.name, agent.version, agent.evidence (the names, comma-joined) and sdk.version, each absent where the header has none; and session.id_hash, the keyed hash of the header's ses with the resource hash key, never ses itself. It needs agentrail.hash_key_id on the resource. A header that does not read sends no attribute. The collector takes them as the event's cli and names its session cli:<session.id_hash>:<the UTC day the span started, as days since the epoch>; facts outside what an event holds are not taken, and the event names cli (or cli.session) in redactions.",
        /**
         * Header names no caller writes: what a proxy on the way adds, and
         * Agentrail's own first-party mark. The collector leaves them out of
         * an MCP span's names; an edge leaves them out of its own events.
         */
        headerNames: {
          addedOnTheWay: {
            pattern: ADDED_ON_THE_WAY.source,
            flags: ADDED_ON_THE_WAY.flags,
          },
          maxNames: ACTOR_LIMITS.headerCount,
          maxCharacters: ACTOR_LIMITS.headerNames,
        },
        logAttributes: {
          stableId: 'agentrail.log.id',
          bodyAllowed: 'agentrail.log.body_allowed',
        },
        locationAttributes: {
          country: 'agentrail.client.location.country',
          region: 'agentrail.client.location.region',
          city: 'agentrail.client.location.city',
          source: 'agentrail.client.location.source',
          observedAt: 'entry span start time',
        },
        limits: {
          bodyBytes: 16 * 1024 * 1024,
          records: 10_000,
          recordIdCharacters: 256,
          selectedTextCharacters: 4_096,
          /** A span's request and response payloads together, in UTF-8 bytes. */
          mcpPayloadBytes: 14 * 1024 * 1024,
          /** The most an export batch is let grow to, in estimated encoded bytes. */
          exportBatchBytes: 15 * 1024 * 1024,
        },
      },
      cliHeader: {
        header: 'x-agentrail-cli',
        notes: [
          "What a customer's CLI says of itself on each request to its own API, written by agentrail-cli-sdk (and its Go and Python twins): an RFC 9651 Dictionary. v (Integer, the version, 1), sdk (String, the CLI SDK's version), cli and cliv (Strings, the CLI's name and version), run (String, a UUID minted for the run), seq (Integer from 1, the request's place in the run), ses (String, 32 lowercase hex: the session), sesfrom (Token: agent, ci, local or run), mode (Token: agent, ci, interactive or non-interactive), agent and agentv (Strings: the agent detected, lowercase letters, digits, '.', '_' and '-', and its version), ev (Inner List of Strings: the names of the variables the agent or CI was told by, never their values, 1 to 8) and cmd (String: the command, by the words the CLI's code declared, never its arguments). Strings are printable ASCII, 1 to 64 characters (cmd 1 to 128): run a lowercase UUID, ses 32 lowercase hex, agent `^[a-z0-9._-]{1,64}$`, each ev name `^[A-Za-z_][A-Za-z0-9_]{0,63}$`; seq is 1 to 999999999999999. cliv, agent, agentv, ev and cmd are absent where unknown, and a CLI's root command sends no cmd.",
          'A later version only adds members and never changes what one means: a reader takes any v from 1, ignores the members it does not know (of any RFC 9651 type, Dates and Display Strings included), and reads nothing (no attribute, no cli) from a header that is not a Dictionary, misses a member, holds one outside these rules, or gives one twice, as two header lines a server joins into one value do.',
          'ses is hex(SHA-256("agentrail-cli-session" NUL scope NUL sesfrom NUL source)), its first 32 characters. scope is the CLI\'s session scope (its name unless it names another). source is, for agent, the variable the agent names its own session in and its value as NAME=value; for ci, the CI service and the parts naming its run (sessionKeys); for local, the id of a session the CLI keeps for 30 minutes without a request and a day at most, in the file named by sessionFiles (hex(SHA-256(scope NUL agent-or-empty)), first 16 characters); for run, the run id.',
          'A server SDK sends ses only as its keyed hash (keyedSession; cliSpans). The edge sends a CLI request as an event with cli set and session.id cli:<keyed hash of ses>:<the UTC day the request started, as days since the epoch>, in place of the visit cookie a CLI never sends back.',
          'The CLI sends the header only to the origins it lists, and never what people type. A server SDK never sends it on in the requests its server makes; the edge passes it to the origin it stands in front of, whose server SDK reads it too.',
        ],
        vectors: CLI_HEADER_VECTORS,
      },
      traceHandoff: {
        header: 'x-agentrail-trace-handoff',
        maxAgeMs: 60_000,
        fixtures: [HANDOFF_VECTOR],
      },
      markers: markers(),
      webBotAuth: {
        notes: [
          'Recognized signers identify operators for attribution. SDKs may fetch only default signer directories without opt-in. Canary verification requires opt-in and matches exact hosts only, keeping fetchers separate from crawlers on shared domains.',
        ],
        defaultSigners: [...SDK_DEFAULT_SIGNERS],
        canarySigners: [...CANARY_AGENT_SIGNERS],
        recognizedSigners: SIGNERS.map(
          ({ host, exact, name, operator, type }) => ({
            host,
            exact,
            name,
            operator,
            type,
          }),
        ),
      },
    };
    await expect(`${JSON.stringify(contract, null, 2)}\n`).toMatchFileSnapshot(
      '../sdk-contract.json',
    );
  });
});
