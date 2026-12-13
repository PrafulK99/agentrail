import { Readable } from 'node:stream';

import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';

import type { OrganizationAccessContext } from '../src/access/access-context-service.js';
import {
  NotFoundError,
  RetryableThirdPartyError,
} from '../src/errors/index.js';
import { agentTools } from '../src/modules/agent-tools/catalog.js';
import {
  createToolHandlers,
  type AgentToolServices,
  type ToolHandler,
} from '../src/modules/agent-tools/handlers.js';
import {
  createAgentMcpServer,
  type McpCallState,
} from '../src/modules/agent-tools/mcp-server.js';
import { readPatchFilePage } from '../src/modules/simulations/patch-parsing.js';
import { readArchivePage } from '../src/modules/simulations/workspace-archive-reading.js';
import { buildWorkflowContent } from '../src/modules/workflows/workflow-content.js';
import {
  MAILER_FACT,
  mailerSnapshot,
} from './support/brand-vault-snapshots.js';
import { buildTar } from './support/tar.js';

const context = { orgId: 'org-handlers-test' } as OrganizationAccessContext;
const run = {
  workspaceId: '01a1012c-32a3-71aa-a34a-3cf036570a6d',
  runId: '01a1012c-353a-7308-b0b7-7a0cb7671c4a',
};

/** Only the run reader the two tools use; the others are never reached. */
function handlersReading(read: object) {
  return createToolHandlers({
    simulations: { read },
  } as unknown as AgentToolServices);
}

/** A stored patch whose one file adds the given text as its one line. */
function patchAdding(path: string, line: string): Buffer {
  return Buffer.from(
    [
      `diff --git a/${path} b/${path}`,
      '--- /dev/null',
      `+++ b/${path}`,
      '@@ -0,0 +1 @@',
      `+${line}`,
      '',
    ].join('\n'),
  );
}

/** The real paged readers over records held in memory. */
function handlersOver(records: { patch?: Buffer; archive?: Buffer }) {
  return handlersReading({
    diffFilePage: async (
      _scope: unknown,
      path: string,
      page: { from: number; limit: number },
    ) => ({
      kind: 'read',
      value: await readPatchFilePage(
        Readable.from([records.patch ?? Buffer.alloc(0)]),
        path,
        page,
      ),
    }),
    filesPage: async (
      _scope: unknown,
      page: { from: number; limit: number },
    ) => ({
      kind: 'read',
      value: await readArchivePage({
        body: Readable.from([records.archive ?? Buffer.alloc(0)]),
        hadRepository: false,
        ...page,
      }),
    }),
  });
}

describe('agent tool handlers', () => {
  // Agent-produced content is returned in bounded pages: the reply
  // says where the next page starts, which is where this one really ended.
  it("pages a file's diff and a run's file list, each next page starting where the last ended", async () => {
    // The page would end between the emoji's two halves at character 20,000.
    const before = patchAdding('big.ts', '').length - 1;
    const line = `${'x'.repeat(19_999 - before)}😀${'y'.repeat(5_000)}`;
    const patch = patchAdding('big.ts', line);
    const archive = buildTar(
      Array.from(
        { length: 250 },
        (_, index) =>
          [`file-${String(index)}.txt`, Buffer.from('a\n')] as const,
      ),
    );
    const handlers = handlersOver({ patch, archive });
    const page = async (tool: string, input: Record<string, unknown>) => {
      const outcome = await handlers[tool]?.(context, input);
      if (outcome?.kind !== 'result') throw new Error(`${tool} did not answer`);
      return outcome.data as Record<string, unknown> & {
        diff?: string;
        files?: unknown[];
        nextCursor: string | null;
      };
    };

    const diffPages: string[] = [];
    let cursor: string | null | undefined;
    do {
      const reply = await page('simulations_get_changes', {
        ...run,
        path: 'big.ts',
        ...(cursor ? { cursor } : {}),
      });
      diffPages.push(reply.diff ?? '');
      cursor = reply.nextCursor;
    } while (cursor);
    expect(diffPages.map((text) => text.length)).toEqual([
      19_999,
      patch.toString('utf8').length - 19_999,
    ]);
    expect(diffPages[1]?.startsWith('😀')).toBe(true);
    expect(diffPages.join('')).toBe(patch.toString('utf8'));

    const firstFiles = await page('simulations_list_files', run);
    expect(firstFiles.files).toHaveLength(200);
    expect(firstFiles.nextCursor).toBe('200');
    const restOfFiles = await page('simulations_list_files', {
      ...run,
      cursor: '200',
    });
    expect(restOfFiles.files).toHaveLength(50);
    expect(restOfFiles.nextCursor).toBeNull();
  });

  // Evidence is what a third-party site sent back: its body, and a
  // payload too long to return whole, come a window at a time on one cursor.
  it("pages a readiness evidence's body and long payload together", async () => {
    const body = 'b'.repeat(45_000);
    const payload = { text: 'p'.repeat(30_000) };
    const observation = {
      id: 'evidence-1',
      attemptId: 'attempt-1',
      resourceId: 'resource-1',
      surfaceIds: [],
      requestedUrl: 'https://example.com/',
      finalUrl: 'https://example.com/',
      capturedAt: '2026-10-08T00:00:00.000Z',
      kind: 'browser',
      request: { method: 'GET', headers: [], bodySha256: null },
      response: { status: 200, headers: [], text: body },
      state: 'complete',
      reasonCode: null,
      payload,
    };
    const handlers = createToolHandlers({
      simulations: {},
      readiness: {
        read: {
          evidence: () => Promise.resolve({ kind: 'read', value: observation }),
        },
      },
    } as unknown as AgentToolServices);

    const pages: (Record<string, unknown> & {
      response: { text: string };
      payloadJsonExcerpt?: string;
      nextCursor: string | null;
    })[] = [];
    let cursor: string | null | undefined;
    do {
      const outcome = await handlers.readiness_get_evidence?.(context, {
        workspaceId: run.workspaceId,
        scanId: run.runId,
        evidenceId: 'evidence-1',
        ...(cursor ? { cursor } : {}),
      });
      if (outcome?.kind !== 'result') throw new Error('no evidence answer');
      const page = outcome.data as (typeof pages)[number];
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);

    expect(pages.map((page) => page.response.text.length)).toEqual([
      20_000, 20_000, 5_000,
    ]);
    expect(pages.map((page) => page.response.text).join('')).toBe(body);
    expect(pages.map((page) => page.payloadJsonExcerpt).join('')).toBe(
      JSON.stringify(payload),
    );
    expect(pages[0]).not.toHaveProperty('payload');
  });

  // Fails if someone returns a scan's whole result for view summary, or drops
  // the finding ids a check that did not pass needs for a fix prompt: a scan
  // of 1,669 pages was too large for the chat to read on every try (prod,
  // 2026-11-25).
  it("reads a readiness scan's summary without its findings, keeping a failed check's finding ids", async () => {
    const check = {
      layer: 'access',
      tier: 'required',
      label: null,
      bonus: false,
      whatWeChecked: 'Whether robots.txt lets agents in.',
      earned: 0,
      points: 4,
      fixGain: 4,
      fix: [
        {
          steps: 'Allow agents.',
          reference: 'https://example.com/fix',
          caveat: 'None.',
        },
      ],
    };
    const failed = {
      ...check,
      id: 'robots-allows-agents',
      name: 'Robots let agents in',
      status: 'failed',
      detail: 'robots.txt blocks GPTBot.',
      findingIds: ['finding-1'],
    };
    const passed = {
      ...check,
      id: 'llms-txt',
      name: 'Has llms.txt',
      status: 'passed',
      earned: 4,
      fixGain: null,
      detail: 'Found /llms.txt.',
      findingIds: ['finding-2'],
    };
    const scan = { id: run.runId, state: 'ended' };
    const detail = {
      scan,
      result: {
        method: 3,
        scanKind: 'full',
        score: 85,
        grade: 'B',
        summary: 'Strong on access; misses robots.',
        layers: [
          { id: 'access', weight: 30, score: 50, earned: 4, possible: 8 },
        ],
        checks: [failed, passed],
        otherChecks: [{ id: 'old-family', name: 'Old family', fix: [] }],
        findings: [{ id: 'finding-1' }, { id: 'finding-2' }],
        pageCoverage: {
          found: 1700,
          captured: 1669,
          complete: 1600,
          incomplete: 69,
          rendered: 12,
        },
      },
    };
    const handlers = createToolHandlers({
      simulations: {},
      readiness: {
        read: {
          detail: () => Promise.resolve({ kind: 'read', value: detail }),
        },
      },
    } as unknown as AgentToolServices);

    const outcome = await handlers.readiness_get_scan?.(context, {
      workspaceId: run.workspaceId,
      scanId: run.runId,
      view: 'summary',
    });

    if (outcome?.kind !== 'result') throw new Error('no scan answer');
    expect(outcome.data).toEqual({
      scan,
      result: {
        method: 3,
        scanKind: 'full',
        score: 85,
        grade: 'B',
        summary: 'Strong on access; misses robots.',
        layers: detail.result.layers,
        pageCoverage: detail.result.pageCoverage,
        checks: [
          failed,
          {
            id: 'llms-txt',
            name: 'Has llms.txt',
            layer: 'access',
            tier: 'required',
            label: null,
            bonus: false,
            status: 'passed',
            earned: 4,
            points: 4,
          },
        ],
      },
    });
  });

  // Fails if someone filters the live vault and not a version, or the other
  // way round: a whole vault was too large for the chat to read on prod.
  it.each(['live', 'version'] as const)(
    'keeps only the Brand Vault entities of the kinds asked for (%s)',
    async (read) => {
      const entities = [
        { id: 'company', kind: 'company', facts: [] },
        { id: 'posthog', kind: 'competitor', facts: [] },
        { id: 'mailer', kind: 'product', facts: [] },
      ];
      const vault = { versionId: 'version-1', entities };
      const handlers = createToolHandlers({
        simulations: {},
        brandVaults: {
          get: () => Promise.resolve(vault),
          version: () => Promise.resolve(vault),
        },
      } as unknown as AgentToolServices);

      const outcome = await handlers.brand_get_vault?.(context, {
        workspaceId: run.workspaceId,
        kinds: ['competitor'],
        ...(read === 'version'
          ? { versionId: '01a1012c-353a-7308-b0b7-7a0cb7671c4b' }
          : {}),
      });

      if (outcome?.kind !== 'result') throw new Error('no vault answer');
      expect(outcome.data).toEqual({
        versionId: 'version-1',
        entities: [{ id: 'posthog', kind: 'competitor', facts: [] }],
      });
    },
  );

  // Where readiness does not run its routes are absent, and its tools say so
  // instead of failing as our error.
  it('refuses every readiness tool where readiness does not run', async () => {
    const handlers = createToolHandlers({
      simulations: {},
    } as unknown as AgentToolServices);
    const readinessTools = agentTools.filter((tool) =>
      tool.name.startsWith('readiness_'),
    );

    expect(readinessTools).toHaveLength(9);
    for (const tool of readinessTools) {
      const outcome = await handlers[tool.name]?.(context, {});
      if (outcome?.kind !== 'error') throw new Error(`${tool.name} answered`);
      expect(outcome.message).toContain(
        'does not run on this Agentrail server',
      );
    }
  });
});

describe('workflow write tools', () => {
  // The update tool's one input carries the workflow it names and the fields
  // of the route's body; the readiness tool names the version to check.
  it('passes the workflow, the base version and the version to check to the workflow service', async () => {
    const built = buildWorkflowContent(mailerSnapshot(), {
      title: 'Send an email',
      steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
      results: [
        {
          title: 'The email was accepted',
          confirmsStep: 1,
          confirmedBy: MAILER_FACT.sendApi,
          readBack: null,
          repoFile: null,
        },
      ],
      seeds: [],
      starter: 'nextjs',
      personFirst: [],
      overlayFiles: [],
    });
    const ids = {
      workflowId: '01a1012c-3a1e-7c2b-9d4e-5f6a7b8c9d01',
      baseVersionId: '01a1012c-3a1e-7c2b-9d4e-5f6a7b8c9d02',
      brandVaultVersionId: '01a1012c-3a1e-7c2b-9d4e-5f6a7b8c9d03',
    };
    const calls: unknown[][] = [];
    const record =
      (answer: unknown) =>
      (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve(answer);
      };
    const handlers = createToolHandlers({
      workflows: {
        update: record({ id: ids.workflowId }),
        readiness: record({ lastAttempt: null }),
      },
    } as unknown as AgentToolServices);
    const admin = { ...context, role: 'admin' } as OrganizationAccessContext;
    const fields = {
      title: 'Send a transactional email',
      productKey: 'mailer',
      brandVaultVersionId: ids.brandVaultVersionId,
      content: built.content,
      starterRepositoryId: null,
      productStart: built.productStart,
      browser: built.browserSetup !== null,
    };

    await handlers.evaluations_update_workflow?.(admin, {
      workspaceId: run.workspaceId,
      workflowId: ids.workflowId,
      baseVersionId: ids.baseVersionId,
      ...fields,
    });
    await handlers.evaluations_check_workflow_readiness?.(admin, {
      workspaceId: run.workspaceId,
      workflowId: ids.workflowId,
      workflowVersionId: ids.baseVersionId,
    });

    expect(calls).toEqual([
      [
        { ...admin, role: 'admin' },
        { workspaceId: run.workspaceId, workflowId: ids.workflowId },
        { ...fields, baseVersionId: ids.baseVersionId },
      ],
      [
        { ...admin, role: 'admin' },
        {
          workspaceId: run.workspaceId,
          workflowId: ids.workflowId,
          workflowVersionId: ids.baseVersionId,
        },
      ],
    ]);
  });
});

describe('submission check tools', () => {
  const plugin = {
    workspaceId: run.workspaceId,
    pluginId: '01a1012c-3a1e-7c2b-9d4e-5f6a7b8c9d11',
  };
  const check = (id: string) => ({
    id,
    pluginId: plugin.pluginId,
    platform: 'claude',
    state: 'queued',
    outcome: null,
    results: null,
    finishedAt: null,
  });
  const one = check('01a1012c-3a1e-7c2b-9d4e-5f6a7b8c9d12');
  const page = {
    items: [check('01a1012c-3a1e-7c2b-9d4e-5f6a7b8c9d13')],
    nextCursor: null,
  };
  const handlers = (requested: 'created' | 'already_running') =>
    createToolHandlers({
      inspections: {
        get: () => Promise.resolve(one),
        list: () => Promise.resolve(page),
        request: () => Promise.resolve({ kind: requested, inspection: one }),
      },
    } as unknown as AgentToolServices);
  const dataOf = (outcome: Awaited<ReturnType<ToolHandler>> | undefined) =>
    outcome?.kind === 'result' ? outcome.data : outcome;

  // One read tool covers both routes: an inspectionId reads that check, and
  // none lists the plugin's checks.
  it('reads the named check, and lists the checks when none is named', async () => {
    const tools = handlers('created');

    const named = await tools.evaluations_get_submission_check?.(context, {
      ...plugin,
      inspectionId: one.id,
    });
    const listed = await tools.evaluations_get_submission_check?.(
      context,
      plugin,
    );

    expect(dataOf(named)).toEqual(one);
    expect(dataOf(listed)).toEqual(page);
  });

  // The route answers 200 instead of 201 for a check already under way; the
  // tool has no status code, so it says so in the result.
  it('says whether the check it returns was already running', async () => {
    const started = await handlers(
      'created',
    ).evaluations_start_submission_check?.(context, plugin);
    const running = await handlers(
      'already_running',
    ).evaluations_start_submission_check?.(context, plugin);

    expect(dataOf(started)).toEqual({ ...one, alreadyRunning: false });
    expect(dataOf(running)).toEqual({ ...one, alreadyRunning: true });
  });
});

describe('agent tool failures', () => {
  // A refusal the caller can act on is the tool's answer, in its own words; a
  // 5xx or anything unexpected is kept for the route to raise, and its message
  // never reaches the client.
  const refusal = 'This topic does not exist or you do not have access to it.';
  it.each([
    ['a 404', 'answer', new NotFoundError(refusal)],
    ['a 503', 'raise', new RetryableThirdPartyError('internal detail')],
    ['an unexpected error', 'raise', new Error('internal detail')],
  ] as const)(
    'treats %s as a failure to %s',
    async (_case, expected, failure) => {
      const failing: ToolHandler = () => Promise.reject(failure);
      const state: McpCallState = {};
      const server = createAgentMcpServer({
        context,
        readOnly: false,
        tools: agentTools,
        handlers: Object.fromEntries(
          agentTools.map((tool) => [tool.name, failing]),
        ),
        state,
        views: {
          'simulation-run': '<html></html>',
        },
        agentrailFeedback: false,
        sdkSetup: false,
        webAppUrl: 'https://app.example.com',
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      const client = new Client({ name: 'failure-test', version: '0.0.0' });
      await client.connect(clientTransport);

      const result = await client.callTool({
        name: 'topics_list',
        arguments: {},
      });

      expect(result.isError).toBe(true);
      if (expected === 'answer') {
        expect(JSON.stringify(result.content)).toContain(refusal);
      } else {
        expect(JSON.stringify(result.content)).not.toContain('internal detail');
      }
      expect(state.unexpected).toBe(expected === 'raise' ? failure : undefined);
      await client.close();
    },
  );
});

describe('journeys and alerts tool handlers', () => {
  const workspaceId = run.workspaceId;
  const stopId = '01a1012c-353a-7308-b0b7-7a0cb7671c4a';

  it('forwards JSON array filters as comma-separated queries for journeys_list and routes view=summary to summary', async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const handlers = createToolHandlers({
      journeys: {
        list: (...args: unknown[]) => {
          calls.push({ method: 'list', args });
          return Promise.resolve({
            items: [],
            total: 0,
            page: 2,
            pageSize: 25,
          });
        },
        summary: (...args: unknown[]) => {
          calls.push({ method: 'summary', args });
          return Promise.resolve({
            total: 4,
            agents: 3,
            allProven: 2,
            withInferred: 1,
            withAmbiguous: 0,
            surfaces: [],
            recent: [],
          });
        },
      },
    } as unknown as AgentToolServices);

    const listOutcome = await handlers.journeys_list?.(context, {
      workspaceId,
      who: ['agent', 'crawler'],
      surface: ['mcp', 'http'],
      evidence: ['all_proven'],
      page: 2,
      pageSize: 25,
    });
    expect(listOutcome?.kind).toBe('result');
    expect(calls[0]).toEqual({
      method: 'list',
      args: [
        context,
        workspaceId,
        {
          who: 'agent,crawler',
          surface: 'mcp,http',
          evidence: 'all_proven',
          page: 2,
          pageSize: 25,
        },
      ],
    });

    const summaryOutcome = await handlers.journeys_list?.(context, {
      workspaceId,
      view: 'summary',
      who: ['agent'],
    });
    expect(summaryOutcome?.kind).toBe('result');
    expect(calls[1]).toEqual({
      method: 'summary',
      args: [context, workspaceId, { who: 'agent' }],
    });
  });

  it('handles merged journeys, steps paging, and NotFoundError on journeys_get and journeys_get_steps', async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const handlers = createToolHandlers({
      journeys: {
        inspect: (_ctx: unknown, params: { journeyId: string }) => {
          if (params.journeyId === 'j-moved') {
            return Promise.resolve({ movedTo: 'j-target' });
          }
          return Promise.reject(new NotFoundError('Journey not found.'));
        },
        steps: (...args: unknown[]) => {
          calls.push({ method: 'steps', args });
          return Promise.resolve({ items: [], nextCursor: null });
        },
      },
    } as unknown as AgentToolServices);

    const moved = await handlers.journeys_get?.(context, {
      workspaceId,
      journeyId: 'j-moved',
    });
    expect(moved).toMatchObject({
      kind: 'result',
      untrusted: true,
      data: { movedTo: 'j-target' },
    });
    expect(moved?.kind === 'result' ? moved.summary : '').toContain(
      'Journey j-moved was merged into j-target.',
    );

    const missing = await handlers.journeys_get?.(context, {
      workspaceId,
      journeyId: 'j-missing',
    });
    expect(missing).toEqual({ kind: 'error', message: 'Journey not found.' });

    const steps = await handlers.journeys_get_steps?.(context, {
      workspaceId,
      journeyId: 'j-1',
    });
    expect(steps).toMatchObject({ kind: 'result', untrusted: true });
    expect(calls[0]).toEqual({
      method: 'steps',
      args: [context, { workspaceId, journeyId: 'j-1' }, { limit: 50 }],
    });
  });

  it('requests table view for alerts_list and alerts_get_stop and maps NotFoundError on stop reads', async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const handlers = createToolHandlers({
      journeyAlerts: {
        read: (...args: unknown[]) => {
          calls.push({ method: 'read', args });
          return Promise.resolve({
            period: '30d',
            alerts: [],
            jobs: [],
            outside: [],
            probes: 0,
            newStops: 0,
            hasAnyStops: false,
            settlementWindowMinutes: 15,
            counts: { open: 0, resolved: 0, muted: 0 },
            kindCounts: { job: 0, outside: 0 },
          });
        },
        stop: (_ctx: unknown, params: { stopId: string }, query: unknown) => {
          calls.push({ method: 'stop', args: [params, query] });
          if (params.stopId === stopId) {
            return Promise.resolve({ stopId, stopped: 5 });
          }
          return Promise.reject(new NotFoundError('Stop not found.'));
        },
        stopJourneys: (...args: unknown[]) => {
          calls.push({ method: 'stopJourneys', args });
          return Promise.resolve({ items: [], nextCursor: null });
        },
      },
    } as unknown as AgentToolServices);

    const listed = await handlers.alerts_list?.(context, {
      workspaceId,
      period: '30d',
      tab: 'open',
      kind: 'outside',
      q: '400',
    });
    expect(listed?.kind).toBe('result');
    expect(calls[0]).toEqual({
      method: 'read',
      args: [
        context,
        workspaceId,
        {
          period: '30d',
          view: 'table',
          tab: 'open',
          kind: 'outside',
          q: '400',
        },
      ],
    });

    const stop = await handlers.alerts_get_stop?.(context, {
      workspaceId,
      stopId,
      period: '24h',
    });
    expect(stop).toMatchObject({ kind: 'result', untrusted: true });
    expect(calls[1]).toEqual({
      method: 'stop',
      args: [
        { workspaceId, stopId },
        { period: '24h', view: 'table' },
      ],
    });

    const missing = await handlers.alerts_get_stop?.(context, {
      workspaceId,
      stopId: '01a1012c-353a-7308-b0b7-7a0cb7671c4b',
    });
    expect(missing).toEqual({ kind: 'error', message: 'Stop not found.' });

    const journeys = await handlers.alerts_list_stop_journeys?.(context, {
      workspaceId,
      stopId,
      limit: 10,
    });
    expect(journeys).toMatchObject({ kind: 'result', untrusted: true });
    expect(calls[3]).toEqual({
      method: 'stopJourneys',
      args: [context, { workspaceId, stopId }, { period: '7d', limit: 10 }],
    });
  });

  it('rejects empty or whitespace-only q on alerts_list at catalog input validation', () => {
    const tool = agentTools.find((item) => item.name === 'alerts_list');
    expect(tool).toBeDefined();
    expect(tool?.input.safeParse({ workspaceId, q: '' }).success).toBe(false);
    expect(tool?.input.safeParse({ workspaceId, q: '   ' }).success).toBe(
      false,
    );
    expect(tool?.input.safeParse({ workspaceId, q: '400' }).success).toBe(true);
  });
});
