import {
  Bell,
  Bot,
  Building2,
  ChartNoAxesCombined,
  CirclePlay,
  CircleUserRound,
  ContactRound,
  Gauge,
  GitBranch,
  GitPullRequest,
  KeyRound,
  Layers,
  LayoutDashboard,
  ListChecks,
  MonitorPlay,
  Plug,
  RadioTower,
  Route,
  Vault,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { CurrentContextResponse } from '@agentrail/contracts';
import type { ShellBanner } from '../components/layout/system-banners';
import { performanceCopy } from '../features/plugin-performance/copy';
import { contextCopy } from '../features/context/copy';
import { settingsCopy } from '../features/settings/copy';
import { readinessCopy } from '../features/agent-readiness/copy';
import { vaultCopy } from '../features/brand-vault/copy';
import { prChecksCopy } from '../features/pr-checks/copy';
import { getStartedCopy } from '../features/get-started/copy';
import {
  SidebarHome,
  SidebarLightbulb,
  SidebarMessage,
  SidebarSliders,
  SidebarTag,
} from '../components/layout/sidebar-icons';
import { routes } from './routes';

export type NavigationItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  count?: number;
  // The sentence in the top bar's "About {page}" card.
  intro?: string;
};
export type CommandDestinationGroup =
  'go' | 'setup' | 'organization' | 'personal';
// Each sidebar list sits below its own divider: where you start, what agents
// did in test runs, how ready the site is, and the real traffic. Settings'
// tabs come in four groups the same way. A hidden page has no sidebar row but
// still opens at its own route.
export type DestinationPlacement =
  | 'sidebar-start'
  | 'sidebar-work'
  | 'sidebar-readiness'
  | 'sidebar-traffic'
  | 'hidden'
  | 'settings-overview'
  | 'settings-organization'
  | 'settings-build'
  | 'settings-feedback'
  | 'integrations';

export const SIDEBAR_PLACEMENTS = [
  'sidebar-start',
  'sidebar-work',
  'sidebar-readiness',
  'sidebar-traffic',
] as const satisfies readonly DestinationPlacement[];

export const SETTINGS_PLACEMENTS = [
  'settings-overview',
  'settings-organization',
  'settings-build',
  'settings-feedback',
] as const satisfies readonly DestinationPlacement[];
// What an organization may open beyond Core's pages: the names in its
// context's `capabilities`, plus `admin` for an admin. Core's own pages need
// none; an edition's pages name the capability they need.
export type EditionCapabilities = ReadonlySet<string> | 'all';

export const ADMIN_CAPABILITY = 'admin';

export function organizationCapabilities(
  context: Pick<CurrentContextResponse, 'capabilities' | 'role'> | null,
  { withAdmin }: { withAdmin: boolean },
): EditionCapabilities {
  if (!context) return new Set(withAdmin ? [ADMIN_CAPABILITY] : []);
  return new Set([
    ...context.capabilities,
    ...(withAdmin && context.role === 'admin' ? [ADMIN_CAPABILITY] : []),
  ]);
}
export type Destination = {
  route: string;
  id?: 'execution-usage';
  label: string;
  icon: LucideIcon;
  intro?: string;
  placement?: DestinationPlacement;
  command?: CommandDestinationGroup;
  requiredCapability?: string;
};

export function destination(
  { href, ...item }: NavigationItem,
  placement?: DestinationPlacement,
  command?: CommandDestinationGroup,
  requiredCapability?: string,
): Destination {
  return {
    ...item,
    route: href,
    ...(placement ? { placement } : {}),
    ...(command ? { command } : {}),
    ...(requiredCapability ? { requiredCapability } : {}),
  };
}

export function navigationItem({
  route,
  label,
  icon,
  intro,
}: Destination): NavigationItem {
  return { href: route, label, icon, ...(intro ? { intro } : {}) };
}

export function allowedDestination(
  entry: Destination,
  capabilities: EditionCapabilities,
) {
  if (entry.requiredCapability === undefined || capabilities === 'all')
    return true;
  return capabilities.has(entry.requiredCapability);
}

export const sidebarNavigation = {
  home: {
    href: routes.productHome,
    label: contextCopy.home,
    icon: SidebarHome,
  },
  recommendations: {
    href: routes.recommendations,
    label: contextCopy.recommendations,
    icon: SidebarLightbulb,
    intro: contextCopy.intros.recommendations,
  },
  agentReadiness: {
    href: routes.agentReadiness,
    label: readinessCopy.navigation,
    icon: Gauge,
    intro: contextCopy.intros.agentReadiness,
  },
  feedback: {
    href: routes.feedback,
    label: contextCopy.feedback,
    icon: SidebarMessage,
  },
  brandVault: {
    href: routes.brandVault,
    label: vaultCopy.title,
    icon: Vault,
  },
  workflows: {
    href: routes.workflows,
    label: contextCopy.workflows,
    icon: Workflow,
    intro: contextCopy.intros.workflows,
  },
  topics: {
    href: routes.topics,
    label: contextCopy.topics,
    icon: Layers,
  },
  tags: {
    href: routes.tags,
    label: contextCopy.tags,
    icon: SidebarTag,
  },
  analytics: {
    href: routes.analytics,
    label: contextCopy.analytics,
    icon: ChartNoAxesCombined,
    intro: contextCopy.intros.analytics,
  },
  executions: {
    href: routes.executions,
    label: contextCopy.executions,
    icon: CirclePlay,
    intro: contextCopy.intros.executions,
  },
  prChecks: {
    href: routes.prChecks,
    label: prChecksCopy.navigation,
    icon: GitPullRequest,
  },
  repositories: {
    href: routes.repositories,
    label: contextCopy.repositories,
    icon: GitBranch,
  },
  plugins: { href: routes.plugins, label: performanceCopy.plugins, icon: Plug },
  journeys: {
    href: routes.journeys,
    label: contextCopy.journeys,
    icon: Route,
    intro: contextCopy.intros.journeys,
  },
  sessionReplay: {
    href: routes.sessionReplay,
    label: contextCopy.sessionReplay,
    icon: MonitorPlay,
    intro: contextCopy.intros.sessionReplay,
  },
  alerts: {
    href: routes.alerts,
    label: contextCopy.alerts,
    icon: Bell,
    intro: contextCopy.intros.alerts,
  },
  sources: {
    href: routes.sources,
    label: contextCopy.sources,
    icon: RadioTower,
  },
  runAccess: {
    href: routes.runAccess,
    label: contextCopy.runAccess,
    icon: KeyRound,
  },
  // One sidebar link. It opens Brand Vault; the other setup pages are tabs
  // on those screens, not rows in the sidebar.
  setup: {
    href: routes.brandVault,
    label: contextCopy.setup,
    icon: SidebarSliders,
  },
  // Reached from its own sidebar section and page search, so it is in no
  // group below.
  getStarted: {
    href: routes.getStarted,
    label: getStartedCopy.navigation,
    icon: ListChecks,
  },
} as const;

// Settings are reached from the account menu, not the sidebar.
export const settingsNavigation = {
  overview: {
    href: routes.overview,
    label: settingsCopy.overview,
    icon: LayoutDashboard,
  },
  workspace: {
    href: routes.organization,
    label: settingsCopy.general,
    icon: Building2,
  },
  members: {
    href: routes.members,
    label: settingsCopy.members,
    icon: ContactRound,
  },
  account: {
    href: routes.account,
    label: settingsCopy.account,
    icon: CircleUserRound,
  },
  agents: {
    href: routes.agents,
    label: settingsCopy.agents,
    icon: Bot,
  },
  apiKeys: {
    href: routes.apiKeys,
    label: settingsCopy.apiKeys,
    icon: KeyRound,
  },
  integrations: {
    href: routes.integrations,
    label: contextCopy.integrations,
    icon: Plug,
  },
  // Sources, Plugins and Feedback were sidebar pages; they keep their label
  // and icon as tabs.
  sources: sidebarNavigation.sources,
  plugins: sidebarNavigation.plugins,
  feedback: sidebarNavigation.feedback,
} as const satisfies Record<string, NavigationItem>;

// In order: the sidebar's lists, then hidden pages, Setup's tabs and
// Settings' tabs. Command search lists the ones with a group in this order.
export const destinations: readonly Destination[] = [
  destination(sidebarNavigation.home, 'sidebar-start', 'go'),
  destination(sidebarNavigation.analytics, 'sidebar-work', 'go'),
  destination(sidebarNavigation.recommendations, 'sidebar-work', 'go'),
  destination(sidebarNavigation.workflows, 'sidebar-work', 'go'),
  destination(sidebarNavigation.executions, 'sidebar-work', 'go'),
  destination(sidebarNavigation.agentReadiness, 'sidebar-readiness', 'go'),
  destination(sidebarNavigation.journeys, 'sidebar-traffic', 'go'),
  destination(sidebarNavigation.sessionReplay, 'sidebar-traffic', 'go'),
  destination(sidebarNavigation.alerts, 'sidebar-traffic', 'go'),
  // PR checks is hidden for now: no sidebar row and no command.
  destination(sidebarNavigation.prChecks, 'hidden'),
  destination(sidebarNavigation.getStarted, undefined, 'setup'),
  destination(sidebarNavigation.brandVault, undefined, 'setup'),
  destination(sidebarNavigation.topics, undefined, 'setup'),
  destination(sidebarNavigation.tags, undefined, 'setup'),
  destination(sidebarNavigation.repositories, undefined, 'setup'),
  destination(sidebarNavigation.runAccess, undefined, 'setup'),
  destination(settingsNavigation.overview, 'settings-overview', 'organization'),
  destination(
    settingsNavigation.workspace,
    'settings-organization',
    'organization',
  ),
  destination(
    settingsNavigation.members,
    'settings-organization',
    'organization',
  ),
  destination(settingsNavigation.account, 'settings-organization', 'personal'),
  destination(settingsNavigation.agents, 'settings-build', 'personal'),
  destination(settingsNavigation.apiKeys, 'settings-build', 'organization'),
  destination(
    settingsNavigation.integrations,
    'settings-build',
    'organization',
  ),
  destination(settingsNavigation.sources, 'settings-build', 'organization'),
  destination(settingsNavigation.plugins, 'settings-build', 'organization'),
  destination(settingsNavigation.feedback, 'settings-feedback', 'organization'),
];

/**
 * The messages an edition puts in the strip above the app, before Core's
 * setup messages. Core has none of its own: its runs have no cap.
 */
export function useEditionBanners(): readonly ShellBanner[] {
  return [];
}
