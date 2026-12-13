// The tool areas of the agent tool catalog, plus Agentrail's docs: what the
// chat is looking at while an answer is written, in customer words.
const lookingAt: Record<string, string> = {
  workspaces: 'Looking at your workspace…',
  organizations: 'Looking at your organizations…',
  readiness: 'Looking at your agent readiness…',
  leaderboard: 'Looking at the leaderboard…',
  simulations: 'Looking at your runs…',
  topics: 'Looking at your topics…',
  tags: 'Looking at your tags…',
  evaluations: 'Looking at your workflows…',
  brand: 'Looking at your Brand Vault…',
  feedback: 'Looking at your feedback…',
  analytics: 'Looking at your real traffic…',
  docs: 'Reading Agentrail’s docs…',
  chart: 'Drawing a chart…',
};

export const askAgentrailCopy = {
  name: 'Coon',
  nudge: {
    greeting: (needsFix: boolean, firstName?: string | null) =>
      firstName
        ? `Hey ${firstName}, ${needsFix ? 'fix this' : 'quick one'}`
        : needsFix
          ? 'Fix this'
          : 'Quick one',
    dismiss: 'Dismiss Coon nudge',
    fix: 'Ask Coon to fix',
    help: 'Ask Coon to help',
    viewAlerts: 'View alerts',
  },
  readsWorkspace: 'Reads your workspace',
  open: 'Ask Coon',
  close: 'Close',
  newAnswers: 'New in Ask Coon',
  resize: 'Resize chat',
  history: 'History',
  newChat: 'New chat',
  seeAll: 'See all',
  recent: 'Recent chats',
  suggested: 'Suggested',
  morning: 'Good morning',
  afternoon: 'Good afternoon',
  evening: 'Good evening',
  intro: 'Ask about agent runs, competitors or what to fix next.',
  back: 'Back to the chat',
  search: 'Search chats',
  noMatch: (query: string) => `No chats match “${query}”`,
  noMatchDetail: 'Try a different word, or start a new chat.',
  emptyHistory: 'No chats yet',
  emptyHistoryDetail: 'Start one from the box below.',
  loadingHistory: 'Loading your chats…',
  loadingThread: 'Loading the conversation…',
  showMore: 'Show more',
  deleteChat: (title: string) => `Delete ${title}`,
  confirmDelete: 'Delete this chat?',
  delete: 'Delete',
  cancel: 'Cancel',
  thread: 'Conversation',
  copyAnswer: 'Copy answer',
  copied: 'Answer copied',
  copyFailed: 'Couldn’t copy that answer. Try again.',
  composer: {
    label: 'Ask Coon',
    placeholder:
      'Ask Coon to investigate a run, compare competitors or plan a fix…',
    hint: 'Enter sends. Shift and Enter starts a new line.',
    send: 'Send',
    sending: 'Sending…',
    stop: 'Stop',
    page: (page: string) => `Asking from ${page}`,
    record: (page: string, record: string) =>
      `Asking from ${page}, about ${record}`,
    removeRecord: (record: string) => `Don't ask about ${record}`,
    autoApprove: 'Auto-approve',
    autoApproveOn:
      'Scenario edits, topics, tags and fix prompts run at once, unless they add runs; everything else asks',
    autoApproveOff: 'Every change asks first',
  },
  writing: 'Writing…',
  lookingAt: (area: string) => {
    const line = lookingAt[area];
    // A new tool area needs its words here before the chat can use it.
    if (line === undefined) throw new Error(`No status line for area ${area}.`);
    return line;
  },
  stopped: 'Stopped.',
  failed: 'This answer couldn’t finish.',
  retry: 'Retry',
  rateUp: 'Good answer',
  rateDown: 'Bad answer',
  thanks: 'Thanks for the feedback',
  chart: {
    /** The bar that holds every bar after the largest seven. */
    others: (count: number) => `${String(count)} others`,
  },
  card: {
    approve: 'Approve',
    reject: 'Reject',
    approved: 'Approved',
    rejected: 'Rejected',
    unchanged: (count: number) =>
      count === 1
        ? '1 other field stays as it is'
        : String(count) + ' other fields stay as they are',
    spends: (runs: number) =>
      'Spends model runs · ' + String(runs) + (runs === 1 ? ' run' : ' runs'),
    // A schedule change that adds runs: the runs it adds each day
    // or week, from then on.
    adds: (runs: number, every: 'day' | 'week') =>
      'Adds model runs · ' +
      String(runs) +
      (runs === 1 ? ' more run a ' : ' more runs a ') +
      every,
    agent: 'Agent',
    runs: 'Runs',
    runsEach: (every: 'day' | 'week') => 'More runs a ' + every,
    perRun: 'Measured spend a run',
    measured: (usd: string, days: number, pricedRuns: number) =>
      usd +
      ' a run · last ' +
      String(days) +
      ' days, ' +
      String(pricedRuns) +
      (pricedRuns === 1 ? ' priced run' : ' priced runs'),
    notPriced: 'Not priced yet',
    approveAndAuto: 'Approve and turn on auto-approve',
    done: 'Done · auto-approved',
    // An approved run-now card following its run ( to).
    spent: (usd: string) => 'Spent ' + usd,
    notPricedSpend: 'Not priced',
    nothingSpent: 'Nothing spent',
    openRun: 'Open the run',
    runLoading: 'Reading the run',
    notRun: 'Nothing ran',
    runUnavailable: 'The run could not be read.',
    explain: 'Explain the result',
    explainQuestion: 'Explain the result of this run.',
  },
} as const;

/** The four ready-made questions, the same in every workspace. */
export const readyMadeQuestions = {
  changes: {
    text: 'What changed this week?',
    description: 'Agent readiness, executions and results since Monday',
  },
  failure: {
    text: 'Why did the last run fail?',
    description: 'The latest failed execution, explained step by step',
  },
  standing: {
    text: 'How do we stack up?',
    description: 'Your brand against the competitors you track',
  },
  prompt: {
    text: 'Draft a scenario',
    description: 'Turn a buyer question into a scenario agents can run',
  },
} as const;

export type ReadyMadeQuestion = keyof typeof readyMadeQuestions;
