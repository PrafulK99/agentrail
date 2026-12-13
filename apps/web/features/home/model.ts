import {
  Gauge,
  MessageSquareText,
  Swords,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { sidebarNavigation } from '../../components/layout/sidebar-navigation';
import { readyMadeQuestions } from '../ask-agentrail/copy';

// Where Home's chips and slash menu go, and the questions it offers: Ask
// Agentrail's four ready-made ones, with Home's own icons.

export type AskTile =
  'implement' | 'installation' | 'troubleshooting' | 'error';

type Destination = (typeof sidebarNavigation)[keyof typeof sidebarNavigation];

export type QuickAction = Destination;

export const quickActions: readonly QuickAction[] = [
  sidebarNavigation.analytics,
  sidebarNavigation.workflows,
  sidebarNavigation.executions,
];

export type HomeCommandGroup = 'go' | 'insights' | 'activity';

export type HomeCommand = Destination & { group: HomeCommandGroup };

// The slash menu lists the pages in the Figma frame.
export const homeCommands: readonly HomeCommand[] = [
  { ...sidebarNavigation.recommendations, group: 'go' },
  { ...sidebarNavigation.agentReadiness, group: 'insights' },
  { ...sidebarNavigation.executions, group: 'activity' },
  { ...sidebarNavigation.journeys, group: 'activity' },
  { ...sidebarNavigation.feedback, group: 'activity' },
];

export function matchHomeCommands(query: string): HomeCommand[] {
  const needle = query.replace(/^\//, '').trim().toLowerCase();
  if (needle.length === 0) return [...homeCommands];
  return homeCommands.filter((command) =>
    command.label.toLowerCase().includes(needle),
  );
}

export type AskSuggestion = {
  text: string;
  description: string;
  icon: LucideIcon;
  tile: AskTile;
};

export const askSuggestions: readonly AskSuggestion[] = [
  { ...readyMadeQuestions.changes, icon: Gauge, tile: 'implement' },
  { ...readyMadeQuestions.failure, icon: TriangleAlert, tile: 'installation' },
  { ...readyMadeQuestions.standing, icon: Swords, tile: 'error' },
  {
    ...readyMadeQuestions.prompt,
    icon: MessageSquareText,
    tile: 'troubleshooting',
  },
];
