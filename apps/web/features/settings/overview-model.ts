import type { SettingsOverviewResponse } from '@agentrail/contracts';
import { routes } from '../../lib/routes';
import { settingsCopy } from './copy';

const copy = settingsCopy.overviewRows;

export type OverviewArea =
  | 'general'
  | 'members'
  | 'account'
  | 'agents'
  | 'sources'
  | 'plugins'
  | 'feedback';

export type OverviewRow = {
  area: OverviewArea;
  title: string;
  detail: string;
  href: string;
  // The link on a row that needs someone; none on a row that is all set.
  action?: string;
  // The short confirmation label on a row that is all set.
  status?: string;
};

export type OverviewRows = { needsYou: OverviewRow[]; allSet: OverviewRow[] };

const general: OverviewRow = {
  area: 'general',
  title: copy.general.title,
  detail: copy.general.done,
  href: routes.organization,
  status: copy.general.status,
};

const account: OverviewRow = {
  area: 'account',
  title: copy.account.title,
  detail: copy.account.done,
  href: routes.account,
  status: copy.account.status,
};

/**
 * Which areas need someone, from the Admin-only setup counts. General and
 * Account have nothing to finish, so they are always set. A Member has no
 * counts and sees only those two.
 */
export function overviewRows(
  counts: SettingsOverviewResponse | undefined,
): OverviewRows {
  if (counts === undefined) return { needsYou: [], allSet: [general, account] };
  const needsYou: OverviewRow[] = [];
  const allSet: OverviewRow[] = [general];
  const place = (row: OverviewRow, needs: boolean) =>
    (needs ? needsYou : allSet).push(row);

  const { pending } = counts.members;
  place(
    pending > 0
      ? {
          area: 'members',
          title: copy.members.title,
          detail: copy.members.pending(pending),
          href: `${routes.members}?status=pending`,
          action: copy.members.action,
        }
      : {
          area: 'members',
          title: copy.members.title,
          detail: copy.members.done,
          href: routes.members,
          status: copy.members.status,
        },
    pending > 0,
  );
  allSet.push(account);

  const { connected } = counts.agents;
  place(
    connected === 0
      ? {
          area: 'agents',
          title: copy.agents.title,
          detail: copy.agents.none,
          href: routes.agents,
          action: copy.agents.action,
        }
      : {
          area: 'agents',
          title: copy.agents.title,
          detail: copy.agents.connected(connected),
          href: routes.agents,
          status: copy.agents.status,
        },
    connected === 0,
  );

  const { total, awaitingFirstEvent } = counts.sources;
  place(
    total === 0
      ? {
          area: 'sources',
          title: copy.sources.title,
          detail: copy.sources.none,
          href: routes.sources,
          action: copy.sources.add,
        }
      : awaitingFirstEvent > 0
        ? {
            area: 'sources',
            title: copy.sources.title,
            detail: copy.sources.waiting(awaitingFirstEvent),
            href: `${routes.sources}?state=awaiting_first_event`,
            action: copy.sources.action,
          }
        : {
            area: 'sources',
            title: copy.sources.title,
            detail: copy.sources.receiving(total),
            href: routes.sources,
            status: copy.sources.status,
          },
    total === 0 || awaitingFirstEvent > 0,
  );

  const plugins = counts.plugins.total;
  place(
    plugins === 0
      ? {
          area: 'plugins',
          title: copy.plugins.title,
          detail: copy.plugins.none,
          href: routes.plugins,
          action: copy.plugins.action,
        }
      : {
          area: 'plugins',
          title: copy.plugins.title,
          detail: copy.plugins.registered(plugins),
          href: routes.plugins,
          status: copy.plugins.status,
        },
    plugins === 0,
  );

  const projects = counts.feedback.projects;
  place(
    projects === 0
      ? {
          area: 'feedback',
          title: copy.feedback.title,
          detail: copy.feedback.none,
          href: routes.feedback,
          action: copy.feedback.action,
        }
      : {
          area: 'feedback',
          title: copy.feedback.title,
          detail: copy.feedback.projects(projects),
          href: routes.feedback,
          status: copy.feedback.status,
        },
    projects === 0,
  );

  return { needsYou, allSet };
}
