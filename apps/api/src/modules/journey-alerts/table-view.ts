import type {
  JourneyAlertJobStep,
  JourneyAlertLine,
  JourneyAlertOutsideStop,
  JourneyAlertsReadQuery,
  JourneyAlertsTableResponse,
  JourneyAlertStopStatus,
  JourneyAlertTableRow,
} from '@agentrail/contracts';

import { answerWords, answersWords, sentence, surfaceWords } from './words.js';

export type NumberedStopStatus = JourneyAlertStopStatus & {
  readonly number: number;
};

export function jobAlertRow(
  status: NumberedStopStatus,
  jobTitle: string,
  step: Pick<JourneyAlertJobStep, 'key' | 'title'>,
  line: JourneyAlertLine,
): JourneyAlertTableRow {
  const fallbackReason = {
    refused: 'Request refused',
    did_not_continue: 'Did not continue',
    waiting_on_sign_in: 'Waiting on sign-in (401)',
  }[line.kind];

  return {
    ...status,
    stopId: line.stopId,
    kind: 'job',
    category: line.kind,
    title: `${jobTitle} → ${step.title ?? step.key}`,
    reason:
      line.answers.length === 0
        ? fallbackReason
        : sentence(answersWords(line.answers)),
    surface: null,
    host: null,
    stopped: line.stopped,
    previousStopped: line.previousStopped,
    agents: new Set(line.agents.map((agent) => agent.name)).size,
    firstSeenAt: line.firstSeenAt,
  };
}

export function outsideAlertRow(
  status: NumberedStopStatus,
  outside: JourneyAlertOutsideStop,
): JourneyAlertTableRow {
  return {
    ...status,
    stopId: outside.stopId,
    kind: 'outside',
    category: 'outside',
    title: outside.host,
    reason: sentence(answerWords(outside.answer)),
    surface: outside.surface,
    host: outside.host,
    stopped: outside.stopped,
    previousStopped: outside.previousStopped,
    agents: new Set(outside.agents.map((agent) => agent.name)).size,
    firstSeenAt: outside.firstSeenAt,
  };
}

export function tableFacets(
  rows: readonly JourneyAlertTableRow[],
  { q, tab: selectedTab = 'open', kind }: JourneyAlertsReadQuery,
): Pick<JourneyAlertsTableResponse, 'alerts' | 'counts' | 'kindCounts'> {
  const counts = { open: 0, resolved: 0, muted: 0 };
  const kindCounts = { job: 0, outside: 0 };
  const alerts: JourneyAlertTableRow[] = [];
  const search = q?.toLowerCase();

  for (const row of rows) {
    const tab = row.muted ? 'muted' : row.state;
    if (tab === 'open' && row.stopped === 0) continue;

    if (
      search !== undefined &&
      ![
        row.title,
        row.reason,
        row.surface === null ? null : surfaceWords(row.surface),
        row.surface,
        row.host,
        `ALR-${String(row.number)}`,
      ].some((field) => field?.toLowerCase().includes(search))
    )
      continue;

    const matchesKind = kind === undefined || row.kind === kind;
    if (matchesKind) counts[tab] += 1;
    if (tab !== selectedTab) continue;
    kindCounts[row.kind] += 1;
    if (matchesKind) alerts.push(row);
  }

  return {
    alerts: alerts.sort((a, b) => b.stopped - a.stopped || a.number - b.number),
    counts,
    kindCounts,
  };
}
