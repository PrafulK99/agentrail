import type { BrandSurfaceKind, GetStartedStep } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  checklistOf,
  type ChecklistEvidence,
  type SourceEvidence,
} from '../../src/modules/get-started/steps.js';

const SENT = '2026-11-17T09:00:00.000Z';

function evidence(input: {
  surfaces?: BrandSurfaceKind[];
  research?: ChecklistEvidence['research'];
  sources?: Partial<SourceEvidence>[];
  github?: ChecklistEvidence['github'];
  readiness?: Partial<ChecklistEvidence['readiness']>;
  agent?: Partial<ChecklistEvidence['agent']>;
}): ChecklistEvidence {
  return {
    surfaceKinds:
      input.surfaces === undefined ? undefined : new Set(input.surfaces),
    research: input.research ?? 'finished',
    sources: (input.sources ?? []).map((source) => ({
      kind: 'edge',
      lastSeenAt: null,
      surfaces: [],
      ...source,
    })),
    github: input.github ?? null,
    readiness: {
      enabled: true,
      ended: false,
      active: false,
      ...input.readiness,
    },
    feedback: { invited: false, accepting: false, reported: false },
    agent: { accessEnabled: true, connected: false, ...input.agent },
  };
}

function stepOf(input: ChecklistEvidence, id: GetStartedStep['id']) {
  return checklistOf(input).steps.find((step) => step.id === id);
}

describe('the Get started checklist rules', () => {
  // Each row names what it fails on if someone changes the rule.
  it.each([
    [
      // counts a source without reading lastSeenAt
      'an edge with no event yet is waiting',
      evidence({ surfaces: ['website'], sources: [{ kind: 'edge' }] }),
      'every_request',
      { applies: 'yes', state: 'waiting', reason: null },
    ],
    [
      // makes MCP calls apply without the surface
      'no mcp_server surface: MCP calls do not apply',
      evidence({ surfaces: ['website', 'api'] }),
      'mcp_calls',
      { applies: 'no', state: 'to_do', reason: 'no_mcp_server' },
    ],
    [
      // decides servers from the Brand Vault alone
      'a server source makes servers apply without an API surface',
      evidence({ surfaces: ['website'], sources: [{ kind: 'node' }] }),
      'servers',
      { applies: 'yes', state: 'waiting', reason: null },
    ],
    [
      // stops calling recordingGap
      'only the browser script has sent: every request needs attention',
      evidence({
        surfaces: ['website'],
        sources: [{ kind: 'browser', lastSeenAt: SENT }],
      }),
      'every_request',
      { applies: 'yes', state: 'attention', reason: 'browser_only' },
    ],
    [
      // lets research override what is installed
      'no version yet, a browser source that has sent: done',
      evidence({ sources: [{ kind: 'browser', lastSeenAt: SENT }] }),
      'browser_script',
      { applies: 'yes', state: 'done', reason: null },
    ],
    [
      // treats a missing version as "no surfaces"
      'no version yet and nothing installed: waiting on research',
      evidence({ sources: [{ kind: 'browser', lastSeenAt: SENT }] }),
      'servers',
      { applies: 'waiting_on_research', state: 'to_do', reason: null },
    ],
    [
      // treats a missing version as "no surfaces" for a captured surface
      'no version yet and nothing captures MCP calls: waiting on research',
      evidence({ sources: [{ kind: 'browser', lastSeenAt: SENT }] }),
      'mcp_calls',
      { applies: 'waiting_on_research', state: 'to_do', reason: null },
    ],
    [
      // reads only the Brand Vault for MCP calls
      'a sending server source that captures mcp makes MCP calls apply',
      evidence({
        surfaces: ['website'],
        sources: [
          { kind: 'node', lastSeenAt: SENT, surfaces: ['http', 'mcp'] },
        ],
      }),
      'mcp_calls',
      { applies: 'yes', state: 'done', reason: null },
    ],
    [
      // reads only whether a version exists
      'a failed research run needs attention',
      evidence({ surfaces: ['website'], research: 'failed' }),
      'research',
      { applies: 'yes', state: 'attention', reason: 'research_failed' },
    ],
    [
      // treats any live GitHub row as done
      'a paused GitHub connection needs attention',
      evidence({ surfaces: ['website'], github: 'paused' }),
      'github',
      { applies: 'yes', state: 'attention', reason: 'github_paused' },
    ],
    [
      // ignores the organization's agent access switch
      'agent access off: connecting your own agent does not apply',
      evidence({ surfaces: ['website'], agent: { accessEnabled: false } }),
      'own_agent',
      { applies: 'no', state: 'to_do', reason: 'agent_access_off' },
    ],
    [
      // keeps the step where no scan can start
      'readiness off: a readiness scan does not apply',
      evidence({ surfaces: ['website'], readiness: { enabled: false } }),
      'readiness_scan',
      { applies: 'no', state: 'to_do', reason: 'readiness_off' },
    ],
    [
      // counts a scan as done before it ends
      'the first scan under way is waiting',
      evidence({ surfaces: ['website'], readiness: { active: true } }),
      'readiness_scan',
      { applies: 'yes', state: 'waiting', reason: null },
    ],
  ] as const)('%s', (_case, input, id, expected) => {
    expect(stepOf(input, id)).toEqual({ id, ...expected });
  });
});
