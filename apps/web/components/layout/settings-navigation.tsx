import {
  ADMIN_CAPABILITY,
  allowedDestination,
  navigationItem,
  SETTINGS_PLACEMENTS,
  settingsNavigation,
  type NavigationItem,
} from '../../lib/destinations';
import { destinations } from '@edition/destinations';
import { routes } from '../../lib/routes';

export { settingsNavigation };

// The tabs across the top of Settings, in their four groups. An Admin-only
// tab, such as the hosted product's Usage, is left out for a Member.
export function visibleSettingsTabGroups(
  admin: boolean,
): readonly (readonly NavigationItem[])[] {
  const capabilities = new Set(admin ? [ADMIN_CAPABILITY] : []);
  return SETTINGS_PLACEMENTS.map((placement) =>
    destinations
      .filter(
        (item) =>
          item.placement === placement &&
          allowedDestination(item, capabilities),
      )
      .map(navigationItem),
  );
}

function under(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

// Your own invitations open from Account's Invitations row, so they belong
// to Account. Agents, API keys and Usage live under the account path, so the
// longest tab a path is under wins.
export function activeSettingsDestination(
  pathname: string,
): NavigationItem | undefined {
  if (pathname === routes.organization) return settingsNavigation.workspace;
  const tab = visibleSettingsTabGroups(true)
    .flat()
    .filter((item) => item.href !== routes.organization)
    .filter((item) => under(pathname, item.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  // Core's own tabs answer as themselves; an edition's tab, as its item.
  if (tab)
    return (
      Object.values(settingsNavigation).find(
        (item) => item.href === tab.href,
      ) ?? tab
    );
  if (pathname === routes.invitations) return settingsNavigation.account;
  // A plugin's and a feedback project's own pages belong to their tab.
  if (pathname.startsWith(routes.plugin(''))) return settingsNavigation.plugins;
  if (pathname.startsWith(routes.feedbackProject('')))
    return settingsNavigation.feedback;
  return undefined;
}
