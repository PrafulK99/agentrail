import { expect, it } from 'vitest';
import {
  activeSettingsDestination,
  settingsNavigation,
  visibleSettingsTabGroups,
} from '../../components/layout/settings-navigation';
import { routes } from '../../lib/routes';

// Fails if someone reorders or regroups the Settings tabs. Usage is the
// edition's additional tab, Admins' only.
it("shows Core's ten Settings tabs in their four groups", () => {
  const labels = (admin: boolean) =>
    visibleSettingsTabGroups(admin).map((group) =>
      group.map((tab) => tab.label),
    );
  expect(labels(true)).toEqual([
    ['Overview'],
    ['General', 'Members', 'Account'],
    ['Agents', 'API keys', 'Integrations', 'Sources', 'Plugins'],
    ['Feedback'],
  ]);
  expect(labels(false)).toEqual(labels(true));
});

// Fails if a plugin's or a project's own page, or your invitations, lose the
// tab they belong to, so the top bar stops reading Settings › that tab.
it('puts each Settings page and its detail pages under their tab', () => {
  expect(activeSettingsDestination(routes.overview)).toBe(
    settingsNavigation.overview,
  );
  expect(activeSettingsDestination(routes.organization)).toBe(
    settingsNavigation.workspace,
  );
  expect(activeSettingsDestination(routes.invitations)).toBe(
    settingsNavigation.account,
  );
  expect(activeSettingsDestination(routes.plugin('plug_1'))).toBe(
    settingsNavigation.plugins,
  );
  expect(activeSettingsDestination(routes.feedbackProject('proj_1'))).toBe(
    settingsNavigation.feedback,
  );
  expect(activeSettingsDestination(routes.sources)).toBe(
    settingsNavigation.sources,
  );
  expect(activeSettingsDestination(routes.journeys)).toBeUndefined();
});
