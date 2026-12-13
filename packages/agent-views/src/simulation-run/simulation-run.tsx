import { useState } from 'react';
import {
  simulationAttemptListResponseSchema,
  simulationDiffResponseSchema,
  simulationLogsResponseSchema,
  simulationRunHeaderSchema,
  simulationRunResultsSchema,
  type SimulationDiffResponse,
  type SimulationRenderedRow,
  type SimulationRunHeader,
} from '@agentrail/contracts';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { viewCopy } from '../shared/copy';
import { ToolCallError, webPaths, type ViewHost } from '../shared/host';
import { useAction } from '../shared/use-action';

const copy = viewCopy.run;

/** What simulations_get_run returns. */
export const simulationRunDataSchema = z
  .object({
    run: simulationRunHeaderSchema,
    attempts: simulationAttemptListResponseSchema,
    results: simulationRunResultsSchema,
  })
  .strict();

export type SimulationRunData = z.infer<typeof simulationRunDataSchema>;

type ChangedFile = SimulationDiffResponse['files'][number];

/**
 * What a panel shows. `unavailable` is the server's reason the attempt has no
 * record to read — still running, never started, or lost — which is not the
 * same as an empty one.
 */
type Panel =
  | {
      readonly kind: 'log';
      readonly rows: readonly SimulationRenderedRow[];
      readonly total: number;
      readonly unavailable: string | undefined;
    }
  | {
      readonly kind: 'changes';
      readonly files: readonly ChangedFile[];
      readonly unavailable: string | undefined;
    };

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const at = (value: string | null) =>
  value ? dateTime.format(new Date(value)) : copy.notYet;

/** One line per log row: what the agent wrote, ran, or got back. */
function rowText(row: SimulationRenderedRow): string {
  return row.content
    .map((block) =>
      block.type === 'call'
        ? `${block.tool}: ${block.input}`
        : block.type === 'persona'
          ? copy.persona(block.reply, block.failed)
          : block.text,
    )
    .join('\n');
}

function stateOf(execution: SimulationRunHeader['execution']): {
  label: string;
  tone: 'danger' | 'success' | undefined;
} {
  if (execution.state === 'queued')
    return { label: copy.queued, tone: undefined };
  if (execution.state === 'running')
    return { label: copy.running, tone: undefined };
  // An ending the server does not give is never shown as a success.
  if (execution.ending === null) return { label: copy.ended, tone: undefined };
  return {
    label: copy.endings[execution.ending],
    tone:
      execution.ending === 'finished'
        ? 'success'
        : execution.ending === 'cancelled'
          ? undefined
          : 'danger',
  };
}

/**
 * What the actions read: the run in the workspace the agent asked about, at
 * the attempt this view shows, even if the run has started another since.
 */
function runArguments(
  run: SimulationRunHeader,
  input: Record<string, unknown>,
): Record<string, unknown> {
  return {
    runId: run.runId,
    ...(typeof input.workspaceId === 'string'
      ? { workspaceId: input.workspaceId }
      : {}),
    ...(run.execution.attempt === null
      ? {}
      : { attempt: run.execution.attempt }),
  };
}

function panelOf(kind: Panel['kind'], result: CallToolResult): Panel {
  if (kind === 'log') {
    const logs = simulationLogsResponseSchema.parse(result.structuredContent);
    return {
      kind,
      rows: logs.rows,
      total: logs.total,
      unavailable: 'unavailable' in logs ? logs.unavailable : undefined,
    };
  }
  const changes = simulationDiffResponseSchema.parse(result.structuredContent);
  return { kind, files: changes.files, unavailable: changes.unavailable };
}

/**
 * A simulation run: inline, its outcome and the prompt; full screen, its
 * attempts and their stages, with its log and its changes a click away.
 */
export function SimulationRun({
  data,
  input,
  webAppUrl,
  host,
  fullScreen,
}: {
  data: SimulationRunData;
  input: Record<string, unknown>;
  webAppUrl: string | undefined;
  host: ViewHost;
  fullScreen: boolean;
}) {
  const { run } = data;
  const attempts = data.attempts.attempts;
  const [panel, setPanel] = useState<Panel>();
  const action = useAction();
  const state = stateOf(run.execution);
  const show = (kind: Panel['kind']) =>
    action.run(async () => {
      const toolName =
        kind === 'log' ? 'simulations_get_logs' : 'simulations_get_changes';
      const result = await host.callTool(toolName, runArguments(run, input));
      if (result.isError) throw new ToolCallError(toolName, result);
      setPanel(panelOf(kind, result));
    });

  return (
    <main className="view">
      <header>
        <h1>{copy.title}</h1>
        <p className="muted">
          <span className="badge" data-tone={state.tone}>
            {state.label}
          </span>{' '}
          {run.agent} · {run.model}
        </p>
      </header>
      <p className="prompt">{run.promptText}</p>
      <dl className="facts">
        <dt>{copy.started}</dt>
        <dd>{at(run.execution.startedAt)}</dd>
        <dt>{copy.ended}</dt>
        <dd>{at(run.execution.endedAt)}</dd>
        {run.repository ? (
          <>
            <dt>{copy.repository}</dt>
            <dd>
              {run.repository.url} @ {run.repository.revision}
            </dd>
          </>
        ) : null}
        {run.execution.cause ? (
          <>
            <dt>{copy.cause}</dt>
            <dd>{run.execution.cause}</dd>
          </>
        ) : null}
      </dl>
      {fullScreen ? (
        <>
          <dl className="facts">
            <dt>{copy.tokens}</dt>
            <dd>
              {run.usage.tokensIn ?? copy.notYet} /{' '}
              {run.usage.tokensOut ?? copy.notYet}
            </dd>
            <dt>{copy.providerCalls}</dt>
            <dd>{run.usage.providerCalls ?? copy.notYet}</dd>
            <dt>{copy.timeBudget}</dt>
            <dd>{copy.seconds(run.timeBudgetSeconds)}</dd>
          </dl>
          {run.evidence?.complete === false ? (
            <p className="error">
              {run.evidence.note ?? copy.recordIncomplete}
            </p>
          ) : null}
          <section aria-labelledby="attempts">
            <h2 id="attempts">{copy.attempts}</h2>
            <table>
              <thead>
                <tr>
                  <th scope="col">{copy.attempt}</th>
                  <th scope="col">{copy.started}</th>
                  <th scope="col">{copy.ended}</th>
                  <th scope="col">{copy.outcome}</th>
                </tr>
              </thead>
              <tbody>
                {attempts.map((attempt) => (
                  <tr key={attempt.attempt}>
                    <td>{attempt.attempt}</td>
                    <td>{at(attempt.startedAt)}</td>
                    <td>{at(attempt.endedAt)}</td>
                    <td>
                      {attempt.ending
                        ? copy.endings[attempt.ending]
                        : copy.running}
                      {attempt.cause ? ` — ${attempt.cause}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {run.execution.attempt !== null ? (
            <section aria-labelledby="stages">
              <h2 id="stages">{copy.stagesOf(run.execution.attempt)}</h2>
              <ol className="list">
                {run.execution.stages.map((stage) => (
                  <li key={stage.stage}>
                    {copy.stages[stage.stage]}{' '}
                    <span className="muted">{at(stage.enteredAt)}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {panel?.kind === 'log' ? (
            <section aria-labelledby="log">
              <h2 id="log">{copy.log}</h2>
              {panel.unavailable ? (
                <p className="error">{copy.noRecord(panel.unavailable)}</p>
              ) : panel.rows.length === 0 ? (
                <p className="muted">{copy.noRows}</p>
              ) : (
                <ol className="log">
                  {panel.rows.map((row) => (
                    <li key={row.seq}>
                      <span className="muted">{row.kind}</span> {rowText(row)}
                    </li>
                  ))}
                </ol>
              )}
              {panel.total > panel.rows.length ? (
                <p className="muted">
                  {copy.moreRows(panel.rows.length, panel.total)}
                </p>
              ) : null}
            </section>
          ) : panel?.kind === 'changes' ? (
            <section aria-labelledby="changes">
              <h2 id="changes">{copy.changes}</h2>
              {panel.unavailable ? (
                <p className="error">{copy.noRecord(panel.unavailable)}</p>
              ) : panel.files.length === 0 ? (
                <p className="muted">{copy.noChanges}</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{copy.file}</th>
                      <th scope="col">{copy.status}</th>
                      <th scope="col">{copy.lines}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {panel.files.map((file) => (
                      <tr key={file.path}>
                        <td>{file.path}</td>
                        <td>{file.status}</td>
                        <td>
                          {file.binary
                            ? copy.binary
                            : `+${String(file.linesAdded)} −${String(file.linesRemoved)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          ) : null}
        </>
      ) : null}
      {action.failed ? (
        <p className="error" role="alert">
          {viewCopy.actionFailed}
        </p>
      ) : null}
      <div className="actions">
        {fullScreen ? (
          <>
            <button
              type="button"
              disabled={action.pending}
              onClick={() => show('log')}
            >
              {copy.showLog}
            </button>
            <button
              type="button"
              disabled={action.pending}
              onClick={() => show('changes')}
            >
              {copy.showChanges}
            </button>
          </>
        ) : host.expand ? (
          <button
            type="button"
            onClick={() => {
              const expand = host.expand;
              if (expand) action.run(expand);
            }}
          >
            {viewCopy.fullScreen}
          </button>
        ) : null}
        {webAppUrl ? (
          <button
            type="button"
            onClick={() =>
              action.run(() =>
                host.openLink(`${webAppUrl}${webPaths.execution(run.runId)}`),
              )
            }
          >
            {viewCopy.openInAgentrail}
          </button>
        ) : null}
      </div>
    </main>
  );
}
