import { contextCopy } from '../../features/context/copy';
import { settingsCopy } from '../../features/settings/copy';
import { routes } from '../../lib/routes';
import { activeSettingsDestination } from './settings-navigation';
import {
  activeSetupDestination,
  activeSidebarDestination,
} from './sidebar-navigation';

export type LoadingPresentation = 'form' | 'table' | 'summary';

export type RouteLoadingFrame = {
  heading: string;
  presentation: LoadingPresentation;
  page: 'recommendations' | 'default';
} & ({ section: string } | { section?: undefined });

// The context and setup gates replace the product shell. The heading and
// skeleton have to be the page being opened, not Overview for every other
// route.
export function routeLoadingFrame(pathname: string): RouteLoadingFrame {
  const settings = activeSettingsDestination(pathname);
  if (settings) {
    return {
      heading: settings.label,
      section: settingsCopy.title,
      presentation: settings.href === routes.organization ? 'form' : 'table',
      page: 'default',
    };
  }
  const setup = activeSetupDestination(pathname);
  if (setup) {
    return {
      heading: setup.label,
      section: contextCopy.setup,
      presentation: setup.href === routes.brandVault ? 'summary' : 'table',
      page: 'default',
    };
  }
  const destination = activeSidebarDestination(pathname);
  if (
    pathname === routes.recommendations ||
    pathname.startsWith(`${routes.recommendations}/`)
  ) {
    return {
      heading: destination.label,
      presentation: 'table',
      page: 'recommendations',
    };
  }
  return {
    heading: destination.label,
    presentation:
      destination.href === routes.executions ||
      destination.href === routes.agentReadiness
        ? 'table'
        : 'summary',
    page: 'default',
  };
}
