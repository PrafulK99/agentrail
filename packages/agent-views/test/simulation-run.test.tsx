import { afterEach, expect, it } from 'vitest';
import { viewCopy } from '../src/shared/copy';
import {
  SimulationRun,
  simulationRunDataSchema,
  type SimulationRunData,
} from '../src/simulation-run/simulation-run';
import { fakeHost, render } from './render';
import { ViewFrame } from '../src/shared/view-frame';

const runId = '01a1012c-353a-7308-b0b7-7a0cb7671c4a';
const workspaceId = '01a1012c-32a3-71aa-a34a-3cf036570a6d';

function runData(promptText = 'Add a pricing page'): SimulationRunData {
  return {
    run: {
      runId,
      agentModelId: '01a1012c-353a-7308-b0b7-7a0cb7671c4b',
      scenarioId: '01a1012c-353a-7308-b0b7-7a0cb7671c4c',
      promptText,
      agent: 'claude-code',
      agentImageDigest: 'sha256:0',
      agentReportedVersion: null,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      repository: null,
      timeBudgetSeconds: 600,
      execution: {
        state: 'ended',
        ending: 'agent_failed',
        cause: 'The agent exited with code 1',
        endedAt: '2026-10-03T10:05:00.000Z',
        attempt: 2,
        startedAt: '2026-10-03T10:00:00.000Z',
        stages: [{ stage: 'running', enteredAt: '2026-10-03T10:01:00.000Z' }],
      },
      evidence: { complete: true, note: null, files: [] },
      evaluation: { state: 'not_available', reason: 'Not built yet' },
      usage: {
        tokensIn: '1200',
        tokensOut: '300',
        cacheReadTokens: '0',
        cacheWriteTokens: '0',
        providerCalls: 4,
        cost: '0.0105',
      },
      createdAt: '2026-10-03T09:59:00.000Z',
      testSide: null,
    },
    attempts: { attempts: [] },
    results: {
      attempt: 2,
      recordComplete: true,
      judgingStatus: 'unobservable',
      runValidity: 'valid',
      askType: 'job',
      recordObservability: 'unobservable',
      conclusion: {
        kind: 'unobservable',
        label: 'Outcome unavailable',
        tone: 'neutral',
      },
      consistencyFlags: [],
      state: 'judged',
      cause: null,
      sections: [
        {
          kind: 'outcome',
          label: 'Workflow completion',
          state: 'judged',
          cause: null,
          items: [
            {
              subject: null,
              value: 'Undetermined',
              seq: null,
              evidence: null,
            },
          ],
        },
      ],
    },
  };
}

let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(() => view?.unmount());

// Fails if someone drops the workspace the agent asked about, or reads an
// attempt other than the one shown: the log would be the default workspace's,
// or a newer attempt's under this one's outcome.
it('shows the log of the run and attempt shown, in the workspace the agent asked about', async () => {
  const { host, callTool } = fakeHost({
    simulations_get_logs: {
      content: [],
      structuredContent: {
        rows: [
          {
            seq: 7,
            at: '2026-10-03T10:02:00.000Z',
            kind: 'tools',
            content: [{ type: 'call', tool: 'bash', input: 'npm test' }],
          },
        ],
        counts: {
          kinds: [{ kind: 'tools', count: 1, inFocus: true }],
          focus: 1,
          all: 1,
        },
        total: 1,
        nextSeq: null,
        damagedLines: [],
      },
    },
  });
  view = await render(
    <SimulationRun
      data={runData()}
      input={{ runId, workspaceId }}
      webAppUrl={undefined}
      host={host}
      fullScreen
    />,
  );

  await view.click(viewCopy.run.showLog);

  expect(callTool).toHaveBeenCalledWith('simulations_get_logs', {
    runId,
    workspaceId,
    attempt: 2,
  });
  expect(view.container.textContent).toContain('bash: npm test');
});

// Fails if someone renders what an agent wrote as markup: a prompt or a log
// line is data an agent or a third party produced, never HTML. Also fails
// if the strict view contract rejects the Results field the tool returns.
it('reads the complete tool result and shows agent-produced text as text', async () => {
  const { host } = fakeHost();
  view = await render(
    <ViewFrame
      view={{
        host,
        error: null,
        input: { runId },
        cancelled: null,
        fullScreen: false,
        result: {
          content: [],
          structuredContent: runData('<img src=x onerror="alert(1)">'),
        },
      }}
      schema={simulationRunDataSchema}
    >
      {(data) => (
        <SimulationRun
          data={data}
          input={{ runId }}
          webAppUrl={undefined}
          host={host}
          fullScreen={false}
        />
      )}
    </ViewFrame>,
  );

  expect(view.container.textContent).not.toContain(viewCopy.unreadable);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.textContent).toContain(
    '<img src=x onerror="alert(1)">',
  );
});

// Fails if someone shows a record the server could not read as an empty one:
// "the agent changed no files" would be a claim about evidence nobody has.
it('says why there is no record instead of showing an empty one', async () => {
  const { host } = fakeHost({
    simulations_get_changes: {
      content: [],
      structuredContent: { files: [], unavailable: 'the record was lost' },
    },
  });
  view = await render(
    <SimulationRun
      data={runData()}
      input={{ runId }}
      webAppUrl={undefined}
      host={host}
      fullScreen
    />,
  );

  await view.click(viewCopy.run.showChanges);

  expect(view.container.textContent).toContain(
    viewCopy.run.noRecord('the record was lost'),
  );
  expect(view.container.textContent).not.toContain(viewCopy.run.noChanges);
});

// Fails if someone gives a missing ending a default: an ended run whose
// ending the server did not say would show as a success.
it('never shows an ending the server did not give as finished', async () => {
  const data = runData();
  view = await render(
    <SimulationRun
      data={{
        ...data,
        run: {
          ...data.run,
          execution: { ...data.run.execution, ending: null },
        },
      }}
      input={{ runId }}
      webAppUrl={undefined}
      host={fakeHost().host}
      fullScreen={false}
    />,
  );

  expect(view.container.textContent).toContain(viewCopy.run.ended);
  expect(view.container.textContent).not.toContain(
    viewCopy.run.endings.finished,
  );
});
