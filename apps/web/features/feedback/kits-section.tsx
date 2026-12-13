'use client';

import { useState, type ReactNode } from 'react';
import Image from 'next/image';
import { ChevronDown } from 'lucide-react';
import type { FeedbackProject } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { useFeedbackPlacements } from '../../api/feedback/queries';
import { feedbackCopy as copy } from './copy';
import {
  feedbackKits,
  PLACEMENTS,
  type Kit,
  type KitSnippet,
  type Moment,
  type PlacementLabels,
} from './kits';

// Each surface's kit: snippets carrying the label chosen for their moment,
// and the prompt that has a coding agent add them.
export function KitsSection({ project }: { project: FeedbackProject }) {
  const placements = useFeedbackPlacements(project.id);
  const [surface, setSurface] = useState<Kit['surface']>('website');
  const [chosen, setChosen] = useState<Partial<PlacementLabels>>({});
  const kits = feedbackKits(project, chosen);
  const kit = kits.find((one) => one.surface === surface) ?? kits[0];
  const named =
    placements.data?.items.map((placement) => placement.label) ?? [];
  if (!kit) return null;
  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl
        value={kit.surface}
        onValueChange={(value) => setSurface(value as Kit['surface'])}
        aria-label={copy.kitSurfaceGroup}
        className="gap-0.5 rounded-md bg-[var(--color-bg-surface-2)] p-[3px]"
      >
        {kits.map((one) => (
          <SegmentedControlItem
            key={one.surface}
            value={one.surface}
            className="h-8 w-28 justify-center rounded border-transparent bg-transparent px-0 text-sm text-[var(--color-text-secondary)] data-[state=on]:border-[var(--color-border-default)] data-[state=on]:bg-[var(--color-bg-canvas)] data-[state=on]:text-[var(--color-text-primary)] data-[state=on]:shadow-[var(--shadow-segment)]"
          >
            {copy.kitSurface(one.surface)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      {kit.note ? (
        <p className="max-w-3xl text-[13px] text-muted-foreground">
          {kit.note}
        </p>
      ) : null}
      {kit.prompt ? (
        <PromptCard
          title={copy.handToAgent}
          where={copy.kitPromptHint}
          code={kit.prompt}
        />
      ) : null}
      {kit.snippets.length > 0 ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs font-medium text-muted-foreground">
            {copy.orSnippets}
          </p>
          {kit.snippets.map((snippet) => (
            <CodeBlock
              key={snippet.title}
              title={snippet.title}
              where={snippet.where}
              code={snippet.code}
              language={snippet.language}
            >
              {snippet.moments.map((moment) => (
                <MomentPicker
                  key={moment}
                  moment={moment}
                  value={chosen[moment] ?? PLACEMENTS[moment]}
                  named={named}
                  onChoose={(label) =>
                    setChosen((current) => ({ ...current, [moment]: label }))
                  }
                />
              ))}
            </CodeBlock>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PromptCard({
  title,
  where,
  code,
}: {
  title: string;
  where: string;
  code: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="overflow-hidden rounded-md border">
      <div className="flex items-center justify-between gap-4 p-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex shrink-0 gap-1">
            <AgentMark src="/agents/claude-code.svg" />
            <AgentMark src="/agents/codex.svg" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium">{title}</h3>
              <Badge variant="success">{copy.fastest}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{where}</p>
          </div>
        </div>
        <CopyButton
          value={code}
          labels={copy.copyLabels('coding-agent prompt')}
          labeled={{
            text: copy.copyPrompt,
            variant: 'primary',
            size: 'default',
          }}
        />
      </div>
      <div className="relative border-t bg-[var(--color-bg-subtle)]">
        <pre
          tabIndex={0}
          aria-label={copy.kitCode(title)}
          className={
            open
              ? 'overflow-auto p-4 pb-10 font-mono text-xs leading-4 whitespace-pre-wrap text-foreground'
              : 'max-h-[152px] overflow-hidden p-4 font-mono text-xs leading-4 whitespace-pre-wrap text-foreground'
          }
        >
          {code}
        </pre>
        {open ? null : (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-b from-transparent to-[var(--color-bg-subtle)]" />
        )}
        <button
          type="button"
          className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? copy.showLessPrompt : copy.showFullPrompt}
          <ChevronDown
            aria-hidden="true"
            className={open ? 'size-3 rotate-180' : 'size-3'}
          />
        </button>
      </div>
    </div>
  );
}

function AgentMark({ src }: { src: string }) {
  return (
    <span className="flex size-7 items-center justify-center rounded-md bg-[var(--color-bg-subtle)]">
      <Image src={src} alt="" width={16} height={16} />
    </span>
  );
}

// The label a moment's snippets carry: its default, or any named placement.
function MomentPicker({
  moment,
  value,
  named,
  onChoose,
}: {
  moment: Moment;
  value: string;
  named: readonly string[];
  onChoose: (label: string) => void;
}) {
  const options = [...new Set([PLACEMENTS[moment], value, ...named])];
  return (
    <Select value={value} onValueChange={onChoose}>
      <SelectTrigger
        size="sm"
        aria-label={copy.kitPlacementFor(PLACEMENTS[moment])}
        className="h-5 w-auto gap-1 border-0 bg-[var(--color-bg-surface-2)] px-1.5 font-mono text-[11px] shadow-none"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((label) => (
          <SelectItem key={label} value={label} className="font-mono text-xs">
            {copy.inviteLabel(label)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function CodeBlock({
  title,
  where,
  code,
  language,
  children,
}: {
  title: string;
  where: string;
  code: string;
  language?: KitSnippet['language'];
  children?: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-md border">
      <div className="flex items-center justify-between gap-3 py-3 pr-3 pl-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{title}</h3>
            {children}
          </div>
          <p className="text-xs text-muted-foreground">{where}</p>
        </div>
        <CopyButton
          value={code}
          labels={copy.copyLabels(title.toLowerCase())}
          labeled={{ text: copy.copyWord }}
        />
      </div>
      <pre
        tabIndex={0}
        aria-label={copy.kitCode(title)}
        data-language={language}
        className="overflow-auto border-t bg-[var(--color-bg-subtle)] px-4 py-3.5 font-mono text-xs leading-4 whitespace-pre-wrap text-foreground"
      >
        {code}
      </pre>
    </div>
  );
}
