export const viewCopy = {
  connecting: 'Connecting…',
  loading: 'Loading…',
  notConnected: 'This view could not connect to the conversation.',
  unreadable: 'This view could not read what the tool returned.',
  cancelled: (reason: string | undefined) =>
    reason
      ? `The request was cancelled (${reason}).`
      : 'The request was cancelled.',
  openInAgentrail: 'Open in Agentrail',
  fullScreen: 'Full screen',
  actionFailed: 'That did not work. Try again.',
  run: {
    title: 'Simulation run',
    queued: 'Queued',
    running: 'Running',
    finished: 'Finished',
    endings: {
      finished: 'Finished',
      agent_failed: 'Agent failed',
      time_limit_reached: 'Time limit reached',
      could_not_start: 'Could not start',
      interrupted: 'Interrupted',
      cancelled: 'Cancelled',
    },
    stages: {
      preparing: 'Preparing the session',
      running: 'Running the agent',
      finishing: 'Finishing',
    },
    agent: 'Agent',
    model: 'Model',
    repository: 'Repository',
    started: 'Started',
    ended: 'Ended',
    tokens: 'Tokens in / out',
    providerCalls: 'Provider calls',
    timeBudget: 'Time budget',
    seconds: (count: number) => `${String(count)} s`,
    notYet: '—',
    /** The run's default persona at one of the agent's questions. */
    persona: (reply: string | null, failed: string | undefined) =>
      failed !== undefined
        ? `Persona could not answer: ${failed}`
        : reply === null
          ? 'Persona: no reply needed'
          : `Persona answered: ${reply}`,
    attempts: 'Attempts',
    attempt: 'Attempt',
    outcome: 'Outcome',
    cause: 'Cause',
    stagesOf: (attempt: number) => `Stages of attempt ${String(attempt)}`,
    recordIncomplete: 'The record is incomplete.',
    showLog: 'Show log',
    showChanges: 'Show changes',
    log: 'Log',
    changes: 'Changes',
    noRows: 'The log has no rows to show.',
    noChanges: 'The agent changed no files.',
    noRecord: (reason: string) =>
      `This attempt has no record to read: ${reason}.`,
    file: 'File',
    status: 'Status',
    lines: 'Lines',
    binary: 'binary',
    moreRows: (shown: number, total: number) =>
      `Showing ${String(shown)} of ${String(total)} rows. The full log is in Agentrail.`,
  },
} as const;
