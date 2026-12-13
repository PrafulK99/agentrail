import { pageFor } from '../foundations/http.js';
import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import type { CheckDefinition } from '../../domain/check.js';
import {
  assertion,
  finding,
  notReached,
  unavailable,
} from '../foundations/http.js';
import { metadata } from '../api-auth/metadata.js';
import lock from '../../specifications/lock.json' with { type: 'json' };
import { inspectMcpCard } from './mcp-card.js';
import { inspectMcpRuntime } from './mcp-runtime.js';
import { inspectA2a } from './a2a.js';
import { inspectAgentSkill } from './agent-skills.js';
import { inspectWebMcp } from './webmcp.js';
import { inspectArd } from './ard.js';
const families = [
  ['mcp-card', 'MCP server card', 'mcp.card', inspectMcpCard],
  ['mcp-runtime', 'MCP server', 'mcp.runtime', inspectMcpRuntime],
  ['a2a', 'A2A agent card', 'a2a.card', inspectA2a],
  ['agent-skills', 'Agent Skills', 'agent.skill', inspectAgentSkill],
  ['webmcp', 'WebMCP', 'browser', inspectWebMcp],
  ['ard', 'ARD metadata', 'ard.manifest', inspectArd],
] as const;
function selected(o: Observation, operation: string) {
  return operation === 'ard.manifest' && o.kind === 'dns'
    ? o.payload.queryName.startsWith('_entries._agents.')
    : operation === 'browser'
      ? o.kind === 'browser' && !notReached(o)
      : metadata(o)?.operation === operation;
}
export const agentInterfaceProtocolDefinitions: readonly CheckDefinition[] =
  families.map(([family, name, operation, inspect]) => ({
    id: 'protocol.' + family,
    name,
    version: '1.0.0',
    family,
    maturity:
      family === 'a2a' || family === 'mcp-runtime'
        ? 'standard'
        : 'experimental',
    supportedVersions: lock
      .filter((s) => s.family === family)
      .map((s) => s.specVersion + '+sha256:' + s.sha256),
    mergesRepeats: true,
    parts: null,
    evaluate: (b) =>
      b.observations
        .filter((o) => selected(o, operation))
        .map((o) =>
          finding(
            'protocol.' + family,
            o.resourceId,
            o.surfaceIds,
            inspect(o, b),
          ),
        ),
  }));
function aggregate(b: CaptureBundle) {
  return b.surfaces.map((surface) => {
    const entry = pageFor(b, surface.url);
    const items = b.observations.filter(
      (o) =>
        o.surfaceIds.includes(surface.id) &&
        families.some(([, , operation]) => selected(o, operation)) &&
        (o.kind === 'browser' || o.kind === 'dns' || metadata(o)?.advertised),
    );
    const assertions = items.flatMap((o) => {
      const f = families.find(([, , op]) => selected(o, op));
      return f ? f[3](o, b) : [];
    });
    const incomplete =
      b.observations.some(
        (o) =>
          o.surfaceIds.includes(surface.id) &&
          // A page the budget cut off counts neither way; a metadata
          // request it cut off leaves discovery incomplete.
          !(notReached(o) && metadata(o) === null) &&
          o.response.headers.some(
            (h) =>
              [
                'x-agentrail-metadata-coverage',
                'x-agentrail-link-coverage',
              ].includes(h.name) && h.value === 'incomplete',
          ),
      ) ||
      !entry ||
      !!unavailable(entry) ||
      !entry.response.headers.some(
        (h) =>
          h.name === 'x-agentrail-metadata-coverage' && h.value === 'complete',
      );
    return finding(
      'capability.agent-interfaces',
      surface.url,
      [surface.id],
      ['metadata-shape', 'metadata-consistency'].map((id) => {
        const a = assertions.filter((a) => a.id === id);
        const failure = a.find((a) => a.outcome === 'fail');
        if (failure) return failure;
        const unknown = a.find((a) => a.outcome === 'unverified');
        if (unknown) return unknown;
        if (incomplete)
          return assertion(
            id,
            'unverified',
            'agent.discovery_incomplete',
            items,
          );
        const applies = a.some((a) => a.outcome === 'pass');
        return assertion(
          id,
          applies ? 'pass' : 'not_applicable',
          applies ? 'agent.valid' : 'agent.not_advertised',
          items,
        );
      }),
    );
  });
}
export const agentInterfaceCapabilityDefinition: CheckDefinition = {
  id: 'capability.agent-interfaces',
  name: 'Agent interfaces',
  version: '1.0.2',
  family: 'agent-interfaces',
  maturity: 'standard',
  supportedVersions: ['agentrail-agent-interfaces-v1'],
  mergesRepeats: false,
  parts: ['metadata-shape', 'metadata-consistency'],
  evaluate: aggregate,
};
