'use client';

import type {
  SimulationNetworkRow,
  SimulationRenderedRow,
  SimulationRowContent,
} from '@agentrail/contracts';
import { Markdown } from '@agentrail/ui/components/markdown';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  TranscriptCall,
  TranscriptNote,
  TranscriptOutput,
  TranscriptPrompt,
  TranscriptText,
} from '@agentrail/ui/components/transcript';
import { useSessionFile } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { executionDetailCopy as copy } from './copy';
import { NetworkLine } from './execution-network';
import { placeNetwork } from './network-timeline';
import { readFailure } from '../../lib/api-error-message';

type Output = Extract<SimulationRowContent, { type: 'output' }>;

/**
 * The rows as the agent's terminal showed them. An output opens under the call
 * it answers when that call is loaded too; otherwise it stands where it was
 * recorded. Given the attempt's network record, each network row
 * stands among the rows at the time it happened.
 */
export function ExecutionTranscript({
  runId,
  attempt,
  rows,
  network,
}: {
  runId: string;
  attempt: number | undefined;
  rows: readonly SimulationRenderedRow[];
  network?: {
    rows: readonly SimulationNetworkRow[];
    logComplete: boolean;
  };
}) {
  const outputs = outputsByCall(rows);
  const entries = network
    ? placeNetwork(rows, network.rows, network.logComplete)
    : rows.map((row) => ({ kind: 'log' as const, row }));
  // A step's first entry is marked with its number, so a link to the step
  // has a place to scroll to; entries are keyed by their place in the log
  // as well.
  const marked = new Set<number>();
  return (
    <>
      {entries.flatMap((entry, position) => {
        if (entry.kind === 'network') {
          return (
            <TranscriptNote key={`net:${String(entry.row.seq)}`}>
              <NetworkLine row={entry.row} />
            </TranscriptNote>
          );
        }
        const seq = entry.row.seq;
        const marker = marked.has(seq) ? null : (
          <span
            key={`step:${String(seq)}`}
            data-seq={seq}
            aria-hidden="true"
            className="block h-0 scroll-mt-4"
          />
        );
        marked.add(seq);
        return [
          marker,
          ...entry.row.content.map((content, index) =>
            standsAlone(content, outputs) ? (
              <Entry
                key={`${String(seq)}:${String(position)}:${String(index)}`}
                content={content}
                outputs={outputs}
                runId={runId}
                attempt={attempt}
              />
            ) : null,
          ),
        ];
      })}
    </>
  );
}

// Each loaded call's outputs, by the agent's id for the call.
function outputsByCall(rows: readonly SimulationRenderedRow[]) {
  const contents = rows.flatMap((row) => row.content);
  const calls = new Set(
    contents.flatMap((one) =>
      one.type === 'call' && one.callId !== undefined ? [one.callId] : [],
    ),
  );
  const outputs = new Map<string, Output[]>();
  for (const one of contents) {
    if (one.type !== 'output' || one.callId === undefined) continue;
    if (!calls.has(one.callId)) continue;
    outputs.set(one.callId, [...(outputs.get(one.callId) ?? []), one]);
  }
  return outputs;
}

// Claude's reasoning arrives withheld, as empty text, and an output whose
// call is loaded opens under it: neither is shown in its own place.
function standsAlone(
  content: SimulationRowContent,
  outputs: ReadonlyMap<string, readonly Output[]>,
) {
  switch (content.type) {
    case 'message':
    case 'user':
    case 'thinking':
      return content.text !== '';
    case 'output':
      return content.callId === undefined || !outputs.has(content.callId);
    case 'call':
    case 'error':
    case 'event':
    case 'persona':
      return true;
  }
}

function Entry({
  content,
  outputs,
  runId,
  attempt,
}: {
  content: SimulationRowContent;
  outputs: ReadonlyMap<string, readonly Output[]>;
  runId: string;
  attempt: number | undefined;
}) {
  switch (content.type) {
    case 'message':
      return <Markdown>{content.text}</Markdown>;
    case 'user':
      return <TranscriptPrompt>{content.text}</TranscriptPrompt>;
    case 'thinking':
      return (
        <TranscriptNote>
          <Markdown>{content.text}</Markdown>
        </TranscriptNote>
      );
    case 'call':
      return (
        <Call
          call={content}
          answers={
            content.callId === undefined
              ? undefined
              : outputs.get(content.callId)
          }
          runId={runId}
          attempt={attempt}
        />
      );
    case 'output':
      return <CallOutput output={content} runId={runId} attempt={attempt} />;
    case 'error':
      return <TranscriptNote tone="danger">{content.text}</TranscriptNote>;
    case 'event':
      return <TranscriptNote>{content.text}</TranscriptNote>;
    case 'persona':
      return <PersonaTurn persona={content} />;
  }
}

function PersonaTip() {
  return (
    <InfoTip label={aboutLabel(copy.personaTerm)}>
      {tooltips.glossary.persona}
    </InfoTip>
  );
}

// What the persona did at the agent's question: its reply goes back into the
// session as the person's turn; no reply, or no answer, is a note.
function PersonaTurn({
  persona,
}: {
  persona: Extract<SimulationRowContent, { type: 'persona' }>;
}) {
  if (persona.failed !== undefined)
    return (
      <TranscriptNote tone="danger">
        {copy.persona.failed(persona.failed)}
        <PersonaTip />
      </TranscriptNote>
    );
  if (persona.reply === null)
    return (
      <TranscriptNote>
        {copy.persona.noReply}
        <PersonaTip />
      </TranscriptNote>
    );
  return (
    <TranscriptPrompt>
      {copy.persona.answered(persona.reply)}
      <PersonaTip />
    </TranscriptPrompt>
  );
}

// A call with what came back under it. Its dot says whether anything came
// back yet, and whether it failed. When the tool was given more than its line
// shows, the line opens to all of it.
function Call({
  call,
  answers,
  runId,
  attempt,
}: {
  call: Extract<SimulationRowContent, { type: 'call' }>;
  answers: readonly Output[] | undefined;
  runId: string;
  attempt: number | undefined;
}) {
  const state =
    answers === undefined
      ? 'pending'
      : answers.some((one) => one.failed)
        ? 'failed'
        : 'succeeded';
  return (
    <TranscriptCall
      tool={call.tool}
      input={call.input}
      state={state}
      stateLabel={copy.callState[state]}
      fullInput={
        call.fullInput === undefined ? undefined : (
          <TranscriptText>{call.fullInput}</TranscriptText>
        )
      }
      hints={copy.openHints}
    >
      {answers?.map((one, index) => (
        <CallOutput key={index} output={one} runId={runId} attempt={attempt} />
      ))}
    </TranscriptCall>
  );
}

// Its first line, and the whole of it on request.
function CallOutput({
  output,
  runId,
  attempt,
}: {
  output: Output;
  runId: string;
  attempt: number | undefined;
}) {
  const lines = output.text.trimEnd().split('\n');
  const preview = lines.find((line) => line.trim() !== '');
  if (preview === undefined && !output.failed) return null;
  const more = lines.length > 1 || output.storedResult !== undefined;
  return (
    <TranscriptOutput
      preview={preview ?? copy.failed}
      failed={output.failed}
      failedLabel={copy.failed}
      hints={copy.openHints}
    >
      {more ? (
        output.storedResult === undefined ? (
          <TranscriptText>{output.text}</TranscriptText>
        ) : (
          <StoredResult
            runId={runId}
            attempt={attempt}
            path={output.storedResult}
          />
        )
      ) : undefined}
    </TranscriptOutput>
  );
}

// The whole of an output the agent kept out of its stream, read when opened.
function StoredResult({
  runId,
  attempt,
  path,
}: {
  runId: string;
  attempt: number | undefined;
  path: string;
}) {
  const file = useSessionFile(runId, attempt, path);
  const retry = () => void file.refetch();
  if (file.isPending)
    return (
      <div role="status" className="flex flex-col gap-2">
        <span className="sr-only">{copy.loadingFullOutput}</span>
        <Skeleton aria-hidden="true" className="h-4 w-full" />
        <Skeleton aria-hidden="true" className="h-4 w-full" />
        <Skeleton aria-hidden="true" className="h-4 w-11/12" />
        <Skeleton aria-hidden="true" className="h-4 w-4/5" />
        <Skeleton aria-hidden="true" className="h-4 w-2/3" />
      </div>
    );
  if (hasBlockingQueryError(file) || file.data === undefined)
    return (
      <RequestError
        error={file.error}
        message={readFailure(file.error, copy.fullOutputUnavailable)}
        retry={retry}
      />
    );
  return (
    <>
      {file.isError ? (
        <RequestError
          error={file.error}
          message={readFailure(file.error, copy.fullOutputUnavailable)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {typeof file.data === 'string' ? (
        <TranscriptText>{file.data}</TranscriptText>
      ) : (
        <p className="text-muted-foreground">{file.data.unavailable}</p>
      )}
    </>
  );
}
