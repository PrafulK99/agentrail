import type {
  pluginListSchema,
  PluginDetail,
  PluginEnvironment,
  PluginPerformance,
  connectorInspectionListSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { hoursAgo, ids, sampleId, workflowTitle } from './company.js';

export function plugins(): z.infer<typeof pluginListSchema> {
  return {
    items: [
      {
        id: sampleId(111),
        name: 'Kestrel repository tools',
        platform: 'claude',
        serverUrl: 'https://mcp.kestrel.example.com',
        updatedAt: '2026-05-12T12:00:00.000Z',
      },
      {
        id: sampleId(112),
        name: 'Kestrel for ChatGPT',
        platform: 'chatgpt',
        serverUrl: null,
        updatedAt: '2026-05-10T12:00:00.000Z',
      },
    ],
    nextCursor: null,
  };
}

export function pluginDetail(id: string): PluginDetail | undefined {
  const plugin = plugins().items.find((item) => item.id === id);
  if (!plugin) return undefined;
  return {
    id: plugin.id,
    name: plugin.name,
    platform: plugin.platform,
    bindings: [],
    mcpSurface: {
      id: sampleId(175),
      url: 'https://mcp.kestrel.example.com',
      linked: true,
      credential: 'login',
    },
  };
}

export function pluginPerformance(
  now: Date,
  id: string,
  environment: PluginEnvironment,
): PluginPerformance | undefined {
  if (!plugins().items.some((item) => item.id === id)) return undefined;
  return {
    pluginId: id,
    environment,
    window: { from: hoursAgo(now, 168), to: now.toISOString() },
    freshness: {
      pendingEvents: 0,
      overdueAttempts: 0,
      oldestPendingAt: null,
      projectedAt: now.toISOString(),
      runId: null,
      runState: null,
      stale: false,
    },
    attempts: {
      items:
        environment === 'production'
          ? [
              {
                id: sampleId(113),
                workflowId: ids.workflow,
                workflowTitle,
                trackingVersionId: sampleId(114),
                trackingVersion: 1,
                environment,
                state: 'completed',
                diagnostic: null,
                startedAt: hoursAgo(now, 2),
                observationEndsAt: hoursAgo(now, 1),
                correctionEndsAt: now.toISOString(),
                completedAt: hoursAgo(now, 1.9),
                completedWithinWindow: true,
                durationMs: 360000,
                projectionRunId: sampleId(115),
              },
            ]
          : [],
      nextCursor: null,
    },
    unassignedInvocations: 0,
  };
}

export function pluginInspections(
  now: Date,
  id: string,
): z.infer<typeof connectorInspectionListSchema> | undefined {
  const plugin = pluginDetail(id);
  if (!plugin) return undefined;
  return {
    items: [
      {
        id: sampleId(116),
        pluginId: id,
        platform: plugin.platform,
        state: 'finished',
        outcome: 'inspected',
        finishedAt: hoursAgo(now, 2),
        results: [
          {
            id: 'server',
            title: 'Server metadata is available',
            state: 'passed',
            platforms: [plugin.platform],
            sourceUrl: 'https://kestrel.example.com/docs/plugin',
            detail: 'The server returned its manifest.',
            fix: null,
            area: 'server',
          },
          {
            id: 'tools',
            title: 'Tool definitions are available',
            state: 'passed',
            platforms: [plugin.platform],
            sourceUrl: 'https://kestrel.example.com/docs/plugin',
            detail: 'The server returned the repository tools.',
            fix: null,
            area: 'tools',
          },
        ],
      },
    ],
    nextCursor: null,
  };
}
