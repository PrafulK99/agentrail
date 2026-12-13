'use client';

import { useLayoutEffect, useRef } from 'react';
import type { SimulationRunHeader } from '@agentrail/contracts';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Transcript,
  TranscriptBanner,
  TranscriptCursor,
  TranscriptNote,
  TranscriptPrompt,
  TranscriptTitleBar,
  TranscriptWindow,
} from '@agentrail/ui/components/transcript';
import { liveRowsOf } from '../../api/simulations/live-log';
import { useRunLiveLog } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { ModelName } from '../../components/named-logo';
import { AgentLogo } from '../simulations/agent-logo';
import { executionCopy, executionDetailCopy as copy } from './copy';
import { ExecutionProgress } from './execution-progress';
import { ExecutionTranscript } from './execution-transcript';
import { repositoryName } from './format';
import { readFailure } from '../../lib/api-error-message';

// How close to the end, in pixels, still counts as reading the newest rows.
const AT_END = 24;

/**
 * A run that has not ended: how far it has got, and the agent's log so far,
 * which grows as the agent finishes each message and command.
 */
export function ExecutionLive({ header }: { header: SimulationRunHeader }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      <ExecutionProgress header={header} />
      <LiveLog header={header} />
    </div>
  );
}

function LiveLog({ header }: { header: SimulationRunHeader }) {
  const live = useRunLiveLog(header.runId);
  const scrollback = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const rows = liveRowsOf(live.data, header.execution.attempt);
  // New rows keep the newest in view while the reader is at the end; reading
  // further up stays where it is.
  useLayoutEffect(() => {
    const element = scrollback.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [rows.length]);
  if (live.isPending)
    return (
      <div role="status">
        <span className="sr-only">{copy.loadingLive}</span>
        <Skeleton aria-hidden="true" className="h-[72vh]" />
      </div>
    );
  if (hasBlockingQueryError(live) || !live.data)
    return (
      <RequestError
        error={live.error}
        message={readFailure(live.error, copy.liveUnavailable)}
        presentation="blocking"
        retry={() => void live.refetch()}
      />
    );
  const project = header.repository
    ? repositoryName(header.repository.url)
    : executionCopy.emptyProject;
  const waiting = live.data.status === 'waiting';
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      {live.isError ? (
        <RequestError
          error={live.error}
          message={readFailure(live.error, copy.liveRefreshFailed)}
          presentation="refresh"
          retry={() => void live.refetch()}
        />
      ) : null}
      <TranscriptWindow className="h-[72vh]">
        <TranscriptTitleBar>
          {copy.terminalTitle(header.agent, project)}
        </TranscriptTitleBar>
        <Transcript
          ref={scrollback}
          aria-label={copy.scrollback}
          onScroll={(event) => {
            const element = event.currentTarget;
            following.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              AT_END;
          }}
        >
          <TranscriptBanner
            icon={
              <AgentLogo
                agent={header.agent}
                provider={header.provider}
                className="size-10"
              />
            }
            title={header.agent}
          >
            <ModelName model={header.model} provider={header.provider} />
            <MetaSeparator />
            <span className="min-w-0 truncate">{project}</span>
          </TranscriptBanner>
          <TranscriptPrompt>{header.promptText}</TranscriptPrompt>
          {rows.length > 0 && header.execution.attempt !== null ? (
            <ExecutionTranscript
              runId={header.runId}
              attempt={header.execution.attempt}
              rows={rows}
            />
          ) : null}
          <TranscriptNote>
            {waiting ? copy.waitingForRunner : copy.liveNote}
          </TranscriptNote>
          {waiting ? null : <TranscriptCursor />}
        </Transcript>
      </TranscriptWindow>
    </div>
  );
}
