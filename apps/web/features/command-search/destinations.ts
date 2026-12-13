import type { LucideIcon } from 'lucide-react';
import {
  ADMIN_CAPABILITY,
  allowedDestination,
  navigationItem,
  type CommandDestinationGroup,
  type EditionCapabilities,
} from '../../lib/destinations';
import { destinations } from '@edition/destinations';
import { routes } from '../../lib/routes';

export type { CommandDestinationGroup };

export type CommandDestination = {
  href: string;
  label: string;
  icon: LucideIcon;
  group: CommandDestinationGroup;
};

// Routes that require Admin permissions in command search; hidden from a
// Member. An edition's Admin-only page, such as Usage, needs the capability.
const ADMIN_ONLY_HREFS: ReadonlySet<string> = new Set([
  routes.apiKeys,
  routes.sources,
  routes.runAccess,
]);

// Pages follow the sidebar, then the Setup tabs and the Settings tabs. Hidden
// pages such as PR checks have no command group. An edition's entry shows only
// when the organization has the capability it names; `admin` is one of them.
export function visibleCommandDestinations(
  capabilities: EditionCapabilities,
): readonly CommandDestination[] {
  const admin = capabilities === 'all' || capabilities.has(ADMIN_CAPABILITY);
  return destinations.flatMap((entry) =>
    entry.command &&
    allowedDestination(entry, capabilities) &&
    (admin || !ADMIN_ONLY_HREFS.has(entry.route))
      ? [{ ...navigationItem(entry), group: entry.command }]
      : [],
  );
}

// Every page command search can list, with every capability.
export const commandDestinations = visibleCommandDestinations('all');

export function filterCommandDestinations(
  destinations: readonly CommandDestination[],
  query: string,
): CommandDestination[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...destinations];
  return destinations.filter((destination) =>
    destination.label.toLowerCase().includes(needle),
  );
}

export type CommandModifier = 'meta' | 'ctrl';

export function commandModifier(platform: string): CommandModifier {
  return /Mac|iPhone|iPad|iPod/.test(platform) ? 'meta' : 'ctrl';
}

type ShortcutEvent = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

function isModifierChord(
  event: ShortcutEvent,
  modifier: CommandModifier,
  key: string,
): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== key) {
    return false;
  }
  if (modifier === 'meta') return event.metaKey && !event.ctrlKey;
  return event.ctrlKey && !event.metaKey;
}

export function isCommandSearchShortcut(
  event: ShortcutEvent,
  modifier: CommandModifier,
): boolean {
  return isModifierChord(event, modifier, 'k');
}

export function isSettingsShortcut(
  event: ShortcutEvent,
  modifier: CommandModifier,
): boolean {
  return isModifierChord(event, modifier, ',');
}

/** The chord that opens and closes Coon. Home does not listen for it. */
export function isChatShortcut(
  event: ShortcutEvent,
  modifier: CommandModifier,
): boolean {
  return isModifierChord(event, modifier, 'j');
}

export function chatShortcutLabel(modifier: CommandModifier): string {
  return modifier === 'meta' ? '⌘J' : 'Ctrl J';
}

export function commandShortcutLabel(modifier: CommandModifier): string {
  return modifier === 'meta' ? '⌘K' : 'Ctrl K';
}

export function settingsShortcutLabel(modifier: CommandModifier): string {
  return modifier === 'meta' ? '⌘ ,' : 'Ctrl ,';
}
