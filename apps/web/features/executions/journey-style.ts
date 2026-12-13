import {
  BookOpen,
  FilePen,
  FileText,
  Flag,
  Globe,
  ListChecks,
  MousePointerClick,
  Plug,
  MessageSquare,
  Package,
  Search,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react';
import type {
  SimulationJourneyAction,
  SimulationJourneyStage,
  SimulationJourneySurface,
} from '@agentrail/contracts';
import type { TouchKind } from './journey-report';

/** Each action's icon, on its chip and in the inspector. */
export const ACTION_ICONS: Readonly<
  Record<SimulationJourneyAction, LucideIcon>
> = {
  read_project: FileText,
  read_package_docs: BookOpen,
  web_search: Search,
  web_fetch: Globe,
  browse: MousePointerClick,
  mcp_call: Plug,
  install: Package,
  check: ListChecks,
  edit_files: FilePen,
  command: SquareTerminal,
  message: MessageSquare,
  final_answer: Flag,
};

// Six stage colours: comparing and deciding are part of researching.
const STAGE_TOKENS: Readonly<Record<SimulationJourneyStage, string>> = {
  understand: 'understand',
  research: 'research',
  compare: 'research',
  decide: 'research',
  install: 'install',
  build: 'build',
  verify: 'verify',
  finish: 'finish',
};

/** A stage's colour, wherever the stage is drawn. */
export const stageColour = (stage: SimulationJourneyStage) =>
  `var(--stage-${STAGE_TOKENS[stage]})`;

/** The text colour that reads on a stage's colour. */
export const stageTextColour = (stage: SimulationJourneyStage) =>
  `var(--stage-${STAGE_TOKENS[stage]}-foreground)`;

/** What a step did to a thing, as the map colours it. */
export const TOUCH_COLOURS: Readonly<Record<TouchKind, string>> = {
  read: 'var(--chart-2)',
  edited: 'var(--chart-4)',
  ran: 'var(--foreground)',
  connected: 'var(--chart-3)',
  failed: 'var(--destructive)',
};

/** Each surface's colour, on the Browser card's lanes, strip and dots. */
export const SURFACE_COLOURS: Readonly<
  Record<SimulationJourneySurface, string>
> = {
  computer: 'var(--tag-added-0-dot)',
  website: 'var(--tag-research-dot)',
  signup: 'var(--tag-installation-dot)',
  docs: 'var(--tag-integration-dot)',
  api: 'var(--tag-troubleshooting-dot)',
  mcp: 'var(--tag-implement-dot)',
  other: 'var(--dot-neutral)',
};
