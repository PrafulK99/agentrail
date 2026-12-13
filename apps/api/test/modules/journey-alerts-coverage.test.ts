import type { WorkflowStep, WorkflowStepMatch } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';
import { baseEvent } from '../support/journey-paired-fixture.js';
import {
  alertJobsOf,
  matchedStepKey,
} from '../../src/modules/journey-alerts/matcher.js';

import {
  diagnoseWorkflowCoverage,
  type WorkflowCoverageCode,
  type WorkflowCoverageRow,
} from '../../src/modules/journey-alerts/coverage.js';

const FACT = '0196a1f2-7c3e-7a10-8b2d-4f5e6a7b8c9d';

function step(key: string, ...matches: WorkflowStepMatch[]): WorkflowStep {
  return {
    key,
    title: key,
    cites: [FACT],
    alternatives: matches.map((match, index) => ({
      key: `${key}_${String(index)}`,
      surface: match.kind === 'mcp_call' ? 'mcp_server' : 'api',
      match,
    })),
  };
}

const request = (
  method: string,
  path: string,
  host = 'api.example.com',
): WorkflowStepMatch => ({ kind: 'request', method, host, path });
const page = (path: string, host = 'app.example.com'): WorkflowStepMatch => ({
  kind: 'browser',
  host,
  path,
  action: 'Open',
});
const tool = (name: string): WorkflowStepMatch => ({
  kind: 'mcp_call',
  server: 'example',
  tool: name,
});

/**
 * A workflow in use as `listJobsInUse` returns it: a version 1 document for
 * steps, or a version 2 one written from the job alone when it has none.
 */
function workflow(
  id: string,
  steps: readonly WorkflowStep[],
): WorkflowCoverageRow {
  const last = steps.at(-1);
  const judge = (slot: string) => ({
    kind: 'judge',
    key: 'job_done_signal',
    templateId: 'job_done',
    slot,
  });
  return {
    workflowId: id,
    workflowVersionId: `${id}-v`,
    title: `Workflow ${id}`,
    content:
      last === undefined
        ? {
            schemaVersion: 2,
            job: { text: 'Publish an item', outcome: 'The item is live' },
            writtenFrom: { kind: 'job' },
            steps: [],
            results: [
              {
                key: 'job_done',
                title: 'Done',
                confirms: null,
                signals: [judge('outcome')],
              },
            ],
            claimKeys: [],
            seed: [],
          }
        : {
            schemaVersion: 1,
            steps,
            results: [
              {
                key: 'job_done',
                title: 'Done',
                confirms: last.key,
                signals: [judge('done')],
              },
            ],
            claimKeys: [],
            seed: [],
          },
  };
}

function codesOf(
  rows: readonly WorkflowCoverageRow[],
  workflowId: string,
): WorkflowCoverageCode[] {
  const report = diagnoseWorkflowCoverage(rows).workflows.find(
    (each) => each.workflowId === workflowId,
  );
  if (report === undefined) throw new Error(`no report for ${workflowId}`);
  return report.issues.map((issue) => issue.code);
}

describe('diagnoseWorkflowCoverage', () => {
  it('reports a version with no steps, which alert jobs silently omit', () => {
    const { workflows } = diagnoseWorkflowCoverage([workflow('empty', [])]);

    expect(workflows).toEqual([
      expect.objectContaining({
        workflowId: 'empty',
        title: 'Workflow empty',
        status: 'unmatchable',
        stepCount: 0,
        issues: [expect.objectContaining({ code: 'zero_steps' })],
      }),
    ]);
  });

  it('finds no issue in a workflow of specific API and MCP steps', () => {
    const { workflows } = diagnoseWorkflowCoverage([
      workflow('clean', [
        step('create', request('POST', '/v1/items')),
        step('publish', tool('publish_item')),
      ]),
    ]);

    expect(workflows[0]).toMatchObject({ status: 'matchable', issues: [] });
  });

  it('calls a workflow unmatchable when every step is a wildcard or never reaches live traffic', () => {
    const rows = [
      workflow('offline', [
        step('install', {
          kind: 'package_install',
          registry: 'npm',
          package: 'example',
        }),
        step('run', { kind: 'command', binary: 'example', args: ['init'] }),
        step('config', {
          kind: 'repo',
          file: 'example.json',
          check: { kind: 'exists' },
        }),
        step(
          'touch',
          request('POST', '*'),
          request('GET', '/*'),
          page('*'),
          tool('*'),
        ),
      ]),
    ];

    const [report] = diagnoseWorkflowCoverage(rows).workflows;

    expect(report?.status).toBe('unmatchable');
    expect(report?.issues).toEqual([
      expect.objectContaining({ code: 'no_live_matchable_steps' }),
      expect.objectContaining({ code: 'unmatchable_step', stepKey: 'install' }),
      expect.objectContaining({ code: 'unmatchable_step', stepKey: 'run' }),
      expect.objectContaining({ code: 'unmatchable_step', stepKey: 'config' }),
      expect.objectContaining({ code: 'unmatchable_step', stepKey: 'touch' }),
    ]);
  });

  it('names one unmatchable step in a workflow other steps can match', () => {
    const [report] = diagnoseWorkflowCoverage([
      workflow('mixed', [
        step('install', {
          kind: 'package_install',
          registry: 'npm',
          package: 'example',
        }),
        step('create', request('POST', '/v1/items')),
      ]),
    ]).workflows;

    expect(report).toMatchObject({
      status: 'matchable',
      issues: [{ code: 'unmatchable_step', stepKey: 'install' }],
    });
  });

  it('says the last step is shared when another workflow matches the same request, whatever the host port, case or method case', () => {
    const rows = [
      workflow('send', [
        step('create', request('POST', '/v1/drafts')),
        step('send', request('post', '/v1/messages', 'API.example.com:443')),
      ]),
      workflow('reply', [step('reply', request('POST', '/v1/messages/'))]),
    ];

    const [send] = diagnoseWorkflowCoverage(rows).workflows;

    expect(send?.issues).toEqual([
      expect.objectContaining({
        code: 'shared_terminal_step',
        stepKey: 'send',
        siblingWorkflowIds: ['reply'],
      }),
    ]);
    expect(codesOf(rows, 'reply')).toEqual(['shared_terminal_step']);
  });

  it('keeps requests apart on a different method, host, non-default port or path', () => {
    const rows = [
      workflow('a', [step('a', request('POST', '/v1/messages'))]),
      workflow('b', [step('b', request('GET', '/v1/messages'))]),
      workflow('c', [
        step('c', request('POST', '/v1/messages', 'other.example.com')),
      ]),
      workflow('d', [
        step('d', request('POST', '/v1/messages', 'api.example.com:8443')),
      ]),
      workflow('e', [step('e', request('POST', '/v1/messages/{id}'))]),
    ];

    expect(diagnoseWorkflowCoverage(rows).summary.withSharedTerminal).toBe(0);
  });

  it('shares a step whose parameterised template overlaps another workflow’s', () => {
    const rows = [
      workflow('by-id', [
        step('read', request('GET', '/items/{id}')),
        step('finish', request('POST', '/v1/finish')),
      ]),
      workflow('by-slug', [step('read', request('GET', '/items/{slug}'))]),
      workflow('done', [step('done', request('GET', '/items/done'))]),
    ];

    const [byId, , done] = diagnoseWorkflowCoverage(rows).workflows;

    expect(byId?.issues).toEqual([
      expect.objectContaining({
        code: 'shared_step',
        stepKey: 'read',
        siblingWorkflowIds: ['by-slug', 'done'],
      }),
    ]);
    // The literal side of the pair sees the template it falls under too.
    expect(done?.issues).toEqual([
      expect.objectContaining({
        code: 'shared_terminal_step',
        stepKey: 'done',
        siblingWorkflowIds: ['by-id', 'by-slug'],
      }),
    ]);
  });

  it('compares a page by its host and path, not its query, against a GET request', () => {
    const rows = [
      workflow('analytics', [step('view', page('/analytics?view=tools'))]),
      workflow('report', [
        step('view', request('GET', '/analytics', 'APP.example.com:80')),
      ]),
    ];

    expect(codesOf(rows, 'analytics')).toEqual([
      'shared_terminal_step',
      'generic_browser_page',
    ]);
  });

  it('does not share an MCP step through its POST /mcp fallback, but still detects real HTTP API overlaps', () => {
    const mcpOnly = [
      workflow('publish', [
        step('publish', tool('publish_item'), request('POST', '/mcp')),
      ]),
      workflow('archive', [
        step('archive', tool('archive_item'), request('POST', '/mcp')),
      ]),
    ];

    expect(diagnoseWorkflowCoverage(mcpOnly).summary).toMatchObject({
      matchable: 2,
      withSharedTerminal: 0,
      withAmbiguousMcpTool: 0,
    });

    // Coverage must not hide a shared request that the live matcher accepts.
    for (const job of alertJobsOf(mcpOnly)) {
      expect(
        matchedStepKey(
          {
            ...baseEvent,
            surface: 'http',
            http: {
              ...baseEvent.http!,
              method: 'POST',
              host: 'api.example.com',
              path: '/mcp',
            },
          },
          job.steps,
        ),
      ).toBeNull();
    }
    const mixedApi = [
      workflow('mcp-and-api', [
        step('create', tool('create_item'), request('POST', '/v1/items')),
      ]),
      workflow('rest-only', [step('create', request('POST', '/v1/items'))]),
    ];
    expect(diagnoseWorkflowCoverage(mixedApi).workflows[0]?.issues).toEqual([
      expect.objectContaining({
        code: 'shared_terminal_step',
        stepKey: 'create',
        siblingWorkflowIds: ['rest-only'],
      }),
    ]);
  });

  it('calls an MCP tool two workflows name ambiguous', () => {
    const rows = [
      workflow('publish', [
        step('publish', tool('publish_item')),
        step('confirm', request('GET', '/v1/items/{id}/status')),
      ]),
      workflow('republish', [step('again', tool('publish_item'))]),
    ];

    const [publish] = diagnoseWorkflowCoverage(rows).workflows;

    expect(publish?.issues).toEqual([
      expect.objectContaining({
        code: 'shared_step',
        stepKey: 'publish',
        siblingWorkflowIds: ['republish'],
      }),
      expect.objectContaining({
        code: 'ambiguous_mcp_tool',
        stepKey: 'publish',
        tool: 'publish_item',
        siblingWorkflowIds: ['republish'],
      }),
    ]);
  });

  it('flags a step reached by a bare page load', () => {
    const rows = [
      workflow('signup', [
        step('open', page('/signup')),
        step('create', request('POST', '/v1/accounts')),
      ]),
    ];

    expect(diagnoseWorkflowCoverage(rows).workflows[0]?.issues).toEqual([
      expect.objectContaining({
        code: 'generic_browser_page',
        stepKey: 'open',
      }),
    ]);
  });

  it('counts workflows by outcome and by issue', () => {
    const rows = [
      workflow('empty', []),
      workflow('offline', [
        step('run', { kind: 'command', binary: 'example', args: [] }),
      ]),
      workflow('clean', [step('create', request('POST', '/v1/items'))]),
      workflow('publish', [
        step('open', page('/publish')),
        step('publish', tool('publish_item')),
      ]),
      workflow('republish', [
        step('again', tool('publish_item')),
        step('check', request('GET', '/v1/status')),
      ]),
    ];

    expect(diagnoseWorkflowCoverage(rows).summary).toEqual({
      total: 5,
      matchable: 3,
      zeroStep: 1,
      unmatchable: 1,
      withSharedTerminal: 1,
      withSharedStep: 1,
      withGenericBrowserPage: 1,
      withAmbiguousMcpTool: 2,
    });
  });
});
