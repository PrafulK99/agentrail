import {
  journeyAlertEmailsSchema,
  journeyAlertsBadgeResponseSchema,
  journeyAlertsSeenResponseSchema,
  journeyAlertsTableResponseSchema,
  journeyAlertStopJourneysResponseSchema,
  journeyAlertStopStatusSchema,
  journeyAlertStopTableResponseSchema,
  slackAlertChannelSchema,
  slackChannelListSchema,
  type JourneyAlertPeriod,
  type JourneyAlertsReadQuery,
  type JourneyAlertStopState,
  type JourneyAlertTableRow,
} from '@agentrail/contracts';
import type { Api } from '../client';

export type JourneyAlertTab = NonNullable<JourneyAlertsReadQuery['tab']>;

/** What the Alerts table asks for: its tab, period, category and search. */
export interface JourneyAlertsListFilters {
  readonly period: JourneyAlertPeriod;
  readonly tab: JourneyAlertTab;
  readonly kind: JourneyAlertTableRow['kind'] | undefined;
  /** The search as typed, trimmed; empty for none. */
  readonly q: string;
}

function alertsPath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/journey-alerts`;
}

function slackPath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/integrations/slack`;
}

// The table projection: one row per alert in the tab, with every tab's and
// category's count. Search and category are filtered on the server.
export const listJourneyAlerts = (
  api: Api,
  workspaceId: string,
  { period, tab, kind, q }: JourneyAlertsListFilters,
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({ view: 'table', period, tab });
  if (kind !== undefined) query.set('kind', kind);
  if (q) query.set('q', q);
  return api(
    `${alertsPath(workspaceId)}?${query.toString()}`,
    journeyAlertsTableResponseSchema,
    { signal },
  );
};

export const getJourneyAlertsBadge = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${alertsPath(workspaceId)}/badge`, journeyAlertsBadgeResponseSchema, {
    signal,
  });

export const getJourneyAlertStop = (
  api: Api,
  workspaceId: string,
  stopId: string,
  period: JourneyAlertPeriod,
  signal: AbortSignal,
) =>
  api(
    `${alertsPath(workspaceId)}/stops/${encodeURIComponent(stopId)}?${new URLSearchParams({ view: 'table', period }).toString()}`,
    journeyAlertStopTableResponseSchema,
    { signal },
  );

function stopPath(workspaceId: string, stopId: string) {
  return `${alertsPath(workspaceId)}/stops/${encodeURIComponent(stopId)}`;
}

// Mark as expected (resolved) or Mark as open, for the whole workspace.
export const setJourneyAlertStopState = (
  api: Api,
  workspaceId: string,
  stopId: string,
  state: JourneyAlertStopState,
) =>
  api(`${stopPath(workspaceId, stopId)}/state`, journeyAlertStopStatusSchema, {
    method: 'PUT',
    body: { state },
  });

// Mute or unmute, for the whole workspace and with no end time.
export const setJourneyAlertStopMuted = (
  api: Api,
  workspaceId: string,
  stopId: string,
  muted: boolean,
) =>
  api(
    `${stopPath(workspaceId, stopId)}/${muted ? 'mute' : 'unmute'}`,
    journeyAlertStopStatusSchema,
    { method: 'POST' },
  );

export const listJourneyAlertStopJourneys = (
  api: Api,
  workspaceId: string,
  stopId: string,
  period: JourneyAlertPeriod,
  cursor: string,
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({ period });
  if (cursor) query.set('cursor', cursor);
  return api(
    `${alertsPath(workspaceId)}/stops/${encodeURIComponent(stopId)}/journeys?${query.toString()}`,
    journeyAlertStopJourneysResponseSchema,
    { signal },
  );
};

export const markJourneyAlertsSeen = (api: Api, workspaceId: string) =>
  api(`${alertsPath(workspaceId)}/seen`, journeyAlertsSeenResponseSchema, {
    method: 'PUT',
  });

export const setJourneyAlertEmails = (
  api: Api,
  orgId: string,
  enabled: boolean,
) =>
  api(
    `/v1/organizations/${encodeURIComponent(orgId)}/membership/journey-alert-emails`,
    journeyAlertEmailsSchema,
    { method: 'PUT', body: { enabled } },
  );

export const listSlackAlertChannels = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${slackPath(workspaceId)}/channels`, slackChannelListSchema, { signal });

export const setSlackAlertChannel = (
  api: Api,
  workspaceId: string,
  channelId: string,
) =>
  api(`${slackPath(workspaceId)}/alert-channel`, slackAlertChannelSchema, {
    method: 'PUT',
    body: { channelId },
  });

export const clearSlackAlertChannel = (api: Api, workspaceId: string) =>
  api(`${slackPath(workspaceId)}/alert-channel`, slackAlertChannelSchema, {
    method: 'DELETE',
  });
