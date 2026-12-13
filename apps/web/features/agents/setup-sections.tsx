'use client';

import { useState, type ReactNode } from 'react';
import type { AgentSetup } from '@agentrail/contracts';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { StepMarker } from '@agentrail/ui/components/step-marker';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { agentsCopy as copy } from './copy';
import { cliCommands, mcpCommands, type McpCommands } from './setup-commands';

type Access = 'full' | 'readOnly';
type Way = 'mcp' | 'cli';
type Host = 'claude' | 'codex' | 'cursor' | 'other';

const ACCESS_LEVELS: readonly Access[] = ['full', 'readOnly'];
const WAYS: readonly Way[] = ['mcp', 'cli'];
const HOSTS: readonly Host[] = ['claude', 'codex', 'cursor', 'other'];

function isAccess(value: string): value is Access {
  return (ACCESS_LEVELS as readonly string[]).includes(value);
}

function isWay(value: string): value is Way {
  return (WAYS as readonly string[]).includes(value);
}

/** Text to copy, one line or several, in the light bordered block. */
function Snippet({ value }: { value: string }) {
  return (
    <div className="flex w-full min-w-0 items-start gap-2 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
      <pre className="min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-xs leading-5 whitespace-pre">
        {value}
      </pre>
      <CopyButton value={value} labels={copy.copy} />
    </div>
  );
}

function hostCommand(host: Host, mcp: McpCommands) {
  if (host === 'claude') return mcp.claudeCode;
  if (host === 'codex') return mcp.codex;
  if (host === 'cursor') return mcp.cursor;
  return mcp.url;
}

/** One agent: its name, what to run or add, and how it signs in. */
function HostCard({ host, mcp }: { host: Host; mcp: McpCommands }) {
  const step =
    host === 'codex' ? copy.hostSteps.codex(mcp.name) : copy.hostSteps[host];
  return (
    <section
      aria-labelledby={`agent-host-${host}`}
      className="flex min-w-0 flex-col gap-2.5 rounded-md border border-[var(--color-border-subtle)] p-4"
    >
      <h3 id={`agent-host-${host}`} className="text-sm font-semibold">
        {host === 'other' ? copy.otherHost : copy.hosts[host]}
      </h3>
      {host === 'other' ? (
        <span className="text-xs text-muted-foreground">{copy.serverUrl}</span>
      ) : null}
      <Snippet value={hostCommand(host, mcp)} />
      <p className="text-xs text-muted-foreground">{step}</p>
    </section>
  );
}

/** Where this deployment cannot offer a way in, and where to read more. */
function Unavailable({ children }: { children: ReactNode }) {
  return (
    <div className="flex max-w-prose flex-col gap-1.5 rounded-md border border-[var(--color-border-subtle)] p-4 text-sm text-muted-foreground">
      <p>{children}</p>
      <a
        className="self-start font-medium text-foreground underline underline-offset-2"
        href={copy.connectionsDocsUrl}
        target="_blank"
        rel="noreferrer"
      >
        {copy.connectionsDocs}
      </a>
    </div>
  );
}

function CliSteps({
  cli,
}: {
  cli: NonNullable<ReturnType<typeof cliCommands>>;
}) {
  return (
    <ol className="flex w-full min-w-0 flex-col gap-4">
      {[
        { label: copy.install, command: cli.install },
        { label: copy.signIn, command: cli.signIn },
        { label: copy.setUpAgents, command: cli.setUp },
      ].map((step, index) => (
        <li key={step.label} className="flex w-full min-w-0 gap-3">
          <StepMarker number={index + 1} />
          <div className="flex w-full min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium">{step.label}</span>
            <Snippet value={step.command} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * How to connect an agent to this deployment, through the MCP server or the
 * CLI. Every URL and environment comes from the API, so nothing here can name
 * another deployment's server. No card says whether its agent is connected:
 * Your connections lists the apps acting for you.
 */
export function SetupSections({ setup }: { setup: AgentSetup }) {
  const [access, setAccess] = useState<Access>('full');
  const [way, setWay] = useState<Way>('mcp');
  const readOnly = access === 'readOnly';
  const mcp = mcpCommands(setup, readOnly);
  const cli = cliCommands(setup, readOnly);
  return (
    <div className="flex min-w-0 flex-col gap-6 pb-7">
      <div className="flex items-center gap-2">
        <SegmentedControl
          aria-label={copy.way}
          value={way}
          onValueChange={(value) => {
            if (isWay(value)) setWay(value);
          }}
        >
          {WAYS.map((one) => (
            <SegmentedControlItem key={one} value={one}>
              {copy.ways[one]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <InfoTip label={aboutLabel(copy.ways[way])}>
          {way === 'mcp' ? tooltips.glossary.mcp : tooltips.glossary.cli}
        </InfoTip>
      </div>
      {way === 'mcp' ? (
        mcp ? (
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            {HOSTS.map((host) => (
              <HostCard key={host} host={host} mcp={mcp} />
            ))}
          </div>
        ) : (
          <Unavailable>{copy.mcpUnavailable}</Unavailable>
        )
      ) : cli ? (
        <CliSteps cli={cli} />
      ) : (
        <Unavailable>{copy.cliUnavailable}</Unavailable>
      )}
      <section
        aria-labelledby="agent-access-level"
        className="flex min-w-0 flex-col gap-2"
      >
        <h3 id="agent-access-level" className="text-sm font-semibold">
          {copy.access}
        </h3>
        <SegmentedControl
          aria-labelledby="agent-access-level"
          value={access}
          onValueChange={(value) => {
            if (isAccess(value)) setAccess(value);
          }}
        >
          {ACCESS_LEVELS.map((level) => (
            <SegmentedControlItem key={level} value={level}>
              {copy.accessLevels[level]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </section>
    </div>
  );
}
