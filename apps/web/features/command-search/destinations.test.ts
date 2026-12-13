import { describe, expect, it, vi } from 'vitest';

import {
  commandDestinations,
  commandModifier,
  filterCommandDestinations,
  isCommandSearchShortcut,
  isSettingsShortcut,
  visibleCommandDestinations,
} from './destinations';

vi.mock('@edition/destinations', async (importOriginal) => {
  const core = await importOriginal<typeof import('@edition/destinations')>();
  return {
    ...core,
    destinations: [
      ...core.destinations,
      core.destination(
        {
          href: '/edition-page',
          label: 'Edition page',
          icon: core.sidebarNavigation.alerts.icon,
        },
        undefined,
        'go',
        'edition-feature',
      ),
    ],
  };
});

const key = (
  partial: Partial<{
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  }>,
) => ({
  key: 'k',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...partial,
});

describe('command search destinations', () => {
  it('keeps every shell page when the query is blank', () => {
    expect(filterCommandDestinations(commandDestinations, '  ')).toEqual([
      ...commandDestinations,
    ]);
  });

  it('matches a page name without regard to case', () => {
    expect(
      filterCommandDestinations(commandDestinations, 'TOP').map(
        (destination) => destination.label,
      ),
    ).toEqual(['Topics']);
  });

  // Fails if Session replay drops out of the palette or leaves its place
  // between Journeys and Alerts, as in the sidebar.
  it('offers Session replay between Journeys and Alerts', () => {
    const labels = commandDestinations.map((destination) => destination.label);
    expect(
      labels.slice(labels.indexOf('Journeys'), labels.indexOf('Alerts') + 1),
    ).toEqual(['Journeys', 'Session replay', 'Alerts']);
  });

  it('drops pages whose names do not contain the query', () => {
    expect(
      filterCommandDestinations(commandDestinations, 'members').map(
        (destination) => destination.label,
      ),
    ).toEqual(['Members']);
  });

  // Fails if an edition page's capability is ignored or satisfied by another one.
  it('lists an edition destination only when its capability is present', () => {
    const enabled = visibleCommandDestinations(new Set(['edition-feature']));
    const disabled = visibleCommandDestinations(new Set(['another-feature']));

    expect(enabled.map((destination) => destination.href)).toContain(
      '/edition-page',
    );
    expect(disabled.map((destination) => destination.href)).not.toContain(
      '/edition-page',
    );
  });

  // Fails if Admin-only routes (API keys, Sources, Access) leak to Members.
  // Additional edition settings tabs are verified in their own edition suite.
  it('hides Admin-only destinations for Members', () => {
    const adminLabels = visibleCommandDestinations(new Set(['admin'])).map(
      (destination) => destination.label,
    );
    expect(adminLabels).toContain('API keys');
    expect(adminLabels).toContain('Sources');
    expect(adminLabels).toContain('Access');

    const memberLabels = visibleCommandDestinations(new Set()).map(
      (destination) => destination.label,
    );
    expect(memberLabels).not.toContain('API keys');
    expect(memberLabels).not.toContain('Sources');
    expect(memberLabels).not.toContain('Access');
  });
});

describe('command search shortcut', () => {
  it('uses Command on Apple platforms and Control elsewhere', () => {
    expect(commandModifier('MacIntel')).toBe('meta');
    expect(commandModifier('iPhone')).toBe('meta');
    expect(commandModifier('Win32')).toBe('ctrl');
    expect(commandModifier('Linux x86_64')).toBe('ctrl');
  });

  it('accepts only the modifier for this platform', () => {
    expect(isCommandSearchShortcut(key({ metaKey: true }), 'meta')).toBe(true);
    expect(isCommandSearchShortcut(key({ ctrlKey: true }), 'meta')).toBe(false);
    expect(isCommandSearchShortcut(key({ ctrlKey: true }), 'ctrl')).toBe(true);
    expect(isCommandSearchShortcut(key({ metaKey: true }), 'ctrl')).toBe(false);
  });

  it('opens Settings only on comma with the platform modifier', () => {
    expect(isSettingsShortcut(key({ key: ',', metaKey: true }), 'meta')).toBe(
      true,
    );
    expect(isSettingsShortcut(key({ key: ',', ctrlKey: true }), 'ctrl')).toBe(
      true,
    );
    expect(isSettingsShortcut(key({ key: ',', ctrlKey: true }), 'meta')).toBe(
      false,
    );
    expect(isSettingsShortcut(key({ metaKey: true }), 'meta')).toBe(false);
  });

  it('ignores other keys and modified chords', () => {
    expect(
      isCommandSearchShortcut(key({ key: 'j', metaKey: true }), 'meta'),
    ).toBe(false);
    expect(
      isCommandSearchShortcut(key({ metaKey: true, shiftKey: true }), 'meta'),
    ).toBe(false);
    expect(
      isCommandSearchShortcut(key({ ctrlKey: true, altKey: true }), 'ctrl'),
    ).toBe(false);
  });
});
