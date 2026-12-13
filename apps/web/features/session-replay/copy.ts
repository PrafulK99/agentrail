// The Session replay list: the workspace's runs with a browser recording.
export const sessionReplayCopy = {
  title: 'Session replay',
  loading: 'Loading recordings…',
  counting: 'Counting recordings…',
  count: (recordings: number) =>
    `${String(recordings)} ${recordings === 1 ? 'recording' : 'recordings'}`,
  search: 'Search recordings',
  timelineUnavailable: 'Timeline unavailable',
  duration: 'Duration',
  interrupted: 'Recording interrupted',
  summary: (pages: number, endedOn: string) =>
    `${String(pages)} ${pages === 1 ? 'page' : 'pages'} · ended on ${endedOn}`,
  scene: (label: string, duration: string, failed: boolean) =>
    `${label} · ${duration}${failed ? ' · Failed' : ''}`,
  empty: 'No recordings yet',
  runAWorkflow: 'Run a workflow',
  noMatches: 'No recordings match.',
  clearFilters: 'Clear filters',
  unavailableTitle: 'Couldn’t load recordings',
  // A refresh failed: the rows read at `time` stay, with what failed.
  stale: (time: string, reason: string) =>
    `Showing recordings from ${time}. Live updates stopped: ${reason}`,
  refresh: 'Refresh',
  pager: (page: number, pages: number) =>
    `Page ${String(page)} of ${String(pages)}`,
  previousPage: 'Previous page',
  nextPage: 'Next page',
  allRecordings: 'All recordings',
  share: 'Share',
  shareCopied: 'Recording link copied.',
  shareCopyFailed: 'Could not copy the recording link.',
  shareFallbackLabel: 'Copy recording link',
  shareUrlLabel: 'Recording link',
  dismissShare: 'Close link',
  openJourney: 'Open journey',
  loadingRecording: 'Loading recording…',
  recordingUnavailable: 'This recording could not be loaded.',
  attemptsUnavailable: 'Attempt details could not be loaded.',
  noSteps: 'This attempt has no recorded steps to play back.',
} as const;
