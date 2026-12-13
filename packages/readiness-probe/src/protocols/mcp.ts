import type { Observation } from '@agentrail/readiness-contracts';
import {
  mcpListMethods,
  mcpResultValid,
  mcpResultReason,
  object,
} from '@agentrail/agent-readiness';
import { createMcpExchange } from '../http-client.js';
import { CaptureNotRecordedError } from '../errors.js';
import type { CollectionContext } from '../types.js';
const runs = new WeakMap<
  CollectionContext,
  Map<string, Promise<readonly Observation[]>>
>();
const modernErrors = new Set([
  -32020, -32021, -32022, -32600, -32601, -32602, -32603,
]);
export function collectMcpMetadata(
  endpoint: string,
  context: CollectionContext,
): Promise<readonly Observation[]> {
  // One run per endpoint. The exchange itself refuses an address the scan may
  // not reach, and records the refusal.
  const key = new URL(endpoint);
  key.hash = '';
  endpoint = key.href;
  let map = runs.get(context);
  if (!map) {
    map = new Map();
    runs.set(context, map);
  }
  const prior = map.get(endpoint);
  if (prior) return prior.then((items) => structuredClone(items));
  const pending = collect(endpoint, context);
  map.set(endpoint, pending);
  return pending.then((items) => structuredClone(items));
}
async function collect(
  endpoint: string,
  context: CollectionContext,
): Promise<readonly Observation[]> {
  const exchange = createMcpExchange(endpoint, context);
  const observations: Observation[] = [];
  const results: { method: string; result: unknown }[] = [];
  let version: '2026-07-28' | '2025-11-25' = '2026-07-28',
    reason: string | null = null;
  async function request(method: string, cursor?: string) {
    const capture = await exchange({
      version,
      method,
      ...(cursor === undefined ? {} : { cursor }),
    });
    observations.push(capture.observation);
    return capture;
  }
  let first = await request('server/discover');
  if (
    !first.reason &&
    first.status !== 401 &&
    first.status !== 403 &&
    first.status !== 402
  ) {
    const error =
      object(first.value) && object(first.value.error)
        ? first.value.error
        : null;
    const supported =
      error?.code === -32022 &&
      object(error.data) &&
      error.data.requested === version &&
      Array.isArray(error.data.supported) &&
      error.data.supported.every(
        (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s),
      )
        ? error.data.supported
        : null;
    if (
      (first.status === 400 &&
        (!error || !modernErrors.has(Number(error.code)))) ||
      (supported?.includes('2025-11-25') && !supported.includes(version))
    ) {
      version = '2025-11-25';
      first = await request('initialize');
    }
  }
  reason = first.reason;
  const envelope = first.value;
  let capabilities: Record<string, unknown> | null = null;
  if (!reason) {
    if (!object(envelope) || !object(envelope.result))
      reason = 'mcp.unsupported_negotiation';
    else if (mcpResultReason(version, envelope.result))
      reason = mcpResultReason(version, envelope.result);
    else if (
      version === '2025-11-25' &&
      envelope.result.protocolVersion !== version
    )
      reason = 'mcp.unsupported_version';
    else if (
      version === '2026-07-28' &&
      (!Array.isArray(envelope.result.supportedVersions) ||
        !envelope.result.supportedVersions.includes(version))
    )
      reason = 'mcp.unsupported_version';
    else if (
      !mcpResultValid(
        version,
        version === '2025-11-25' ? 'initialize' : 'server/discover',
        envelope.result,
      )
    )
      reason = 'mcp.invalid_metadata';
    else {
      capabilities = object(envelope.result.capabilities)
        ? envelope.result.capabilities
        : {};
      results.push({
        method: version === '2025-11-25' ? 'initialize' : 'server/discover',
        result: envelope.result,
      });
    }
  }
  if (!reason && version === '2025-11-25') {
    const initialized = await request('notifications/initialized');
    reason = initialized.reason;
  }
  if (!reason && capabilities) {
    outer: for (const method of mcpListMethods) {
      if (!Object.hasOwn(capabilities, method.slice(0, method.indexOf('/'))))
        continue;
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (;;) {
        const capture = await request(method, cursor);
        if (capture.reason) {
          reason = capture.reason;
          break outer;
        }
        if (!object(capture.value) || !object(capture.value.result)) {
          reason = 'mcp.unsupported_metadata_error';
          break outer;
        }
        const value = capture.value.result;
        const resultReason = mcpResultReason(version, value);
        if (resultReason) {
          reason = resultReason;
          break outer;
        }
        if (!mcpResultValid(version, method, value)) {
          reason = 'mcp.invalid_metadata';
          break outer;
        }
        results.push({ method, result: value });
        if (value.nextCursor === undefined) break;
        if (
          typeof value.nextCursor !== 'string' ||
          !value.nextCursor.length ||
          value.nextCursor.length > 2048
        ) {
          reason = 'mcp.invalid_cursor';
          break outer;
        }
        cursor = value.nextCursor;
        if (seen.has(cursor)) {
          reason = 'mcp.pagination_cycle';
          break outer;
        }
        seen.add(cursor);
      }
    }
  }
  // The probes, in the same session: every listed resource read once (an MCP
  // read method), then one request without the uri resources/read requires,
  // to see whether the server answers a bad request with a JSON-RPC error.
  // Their exchanges are not the handshake's: they never make it incomplete.
  const reads: { uri: string; reasonCode: string | null; result: unknown }[] =
    [];
  let malformed: {
    status: number | null;
    reasonCode: string | null;
    error: unknown;
  } | null = null;
  if (!reason && capabilities) {
    for (const listed of results) {
      if (listed.method !== 'resources/list' || !object(listed.result))
        continue;
      const resources = listed.result.resources;
      if (!Array.isArray(resources)) continue;
      for (const resource of resources) {
        if (!object(resource) || typeof resource.uri !== 'string') continue;
        const capture = await exchange({
          version,
          method: 'resources/read',
          uri: resource.uri,
        });
        const value = object(capture.value) ? capture.value : null;
        reads.push({
          uri: resource.uri,
          reasonCode:
            capture.reason ?? (object(value?.error) ? 'mcp.read_error' : null),
          result: object(value?.result) ? value.result : null,
        });
      }
    }
    // Each ui:// view a tool names (MCP Apps `_meta.ui.resourceUri`) that
    // the listing left out, read once too: MCP Apps lets a server omit
    // UI-only resources from resources/list.
    for (const listed of results) {
      if (listed.method !== 'tools/list' || !object(listed.result)) continue;
      const tools = listed.result.tools;
      if (!Array.isArray(tools)) continue;
      for (const tool of tools) {
        const meta = object(tool) && object(tool._meta) ? tool._meta : null;
        const uri = meta
          ? object(meta.ui)
            ? meta.ui.resourceUri
            : meta['ui/resourceUri']
          : undefined;
        if (
          typeof uri !== 'string' ||
          !uri.startsWith('ui://') ||
          reads.some((r) => r.uri === uri)
        )
          continue;
        const capture = await exchange({
          version,
          method: 'resources/read',
          uri,
        });
        const value = object(capture.value) ? capture.value : null;
        reads.push({
          uri,
          reasonCode:
            capture.reason ?? (object(value?.error) ? 'mcp.read_error' : null),
          result: object(value?.result) ? value.result : null,
        });
      }
    }
    const bad = await exchange({ version, method: 'resources/read' });
    malformed = {
      status: bad.status,
      reasonCode: bad.reason,
      error:
        object(bad.value) && object(bad.value.error) ? bad.value.error : null,
    };
  }
  // Every exchange stays immutable; only the last handshake observation
  // bears the aggregate protocol summary. Raw instructions never drive
  // operation choice.
  const last = observations.at(-1);
  // The first request always records an exchange.
  if (!last)
    throw new CaptureNotRecordedError(
      'Reading MCP metadata failed: the handshake recorded no exchange',
    );
  observations[observations.length - 1] = {
    ...last,
    kind: 'protocol',
    payload: {
      ...(last.payload as object),
      mcp: {
        schemaVersion: 1,
        version,
        complete: !reason,
        reasonCode: reason,
        results,
        ...(malformed ? { reads, malformed } : {}),
      },
      metadata: {
        operation: 'mcp.runtime',
        sourceObservationId: last.id,
        contextUrl: endpoint,
        expectedIdentifier: null,
        advertised: true,
      },
    },
  };
  return observations;
}
