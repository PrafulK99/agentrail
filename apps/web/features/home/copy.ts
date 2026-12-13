export const homeCopy = {
  greeting: (firstName: string | null) =>
    firstName ? `Hello, ${firstName}` : 'Hello there',
  subtitle: (organization: string) =>
    `Ask Agentrail about ${organization}, or jump straight back into your work.`,
  hints: ['psst… ask me', 'whatcha need?', 'I’m all ears'] as const,
  composer: {
    label: 'Ask Agentrail',
    searchLabel: 'Search pages',
    askPlaceholder: 'What can I help you with?',
    searchPlaceholder: 'Search pages…',
    slash: '/',
    commands: 'commands',
    tab: 'Tab',
    search: 'search',
    escape: 'Esc',
    ask: 'ask',
    askHint:
      'Type / for commands. With the field empty, press Tab to search pages instead.',
    searchHint: 'Press Escape to ask Agentrail instead.',
    slashHint: 'Press Tab to search every page instead.',
    send: 'Send',
    stop: 'Stop',
    pages: 'Pages',
    noPages: 'No pages match that search.',
  },
  quickActions: 'Jump to',
  ask: {
    title: 'Ask Agentrail',
  },
  commands: {
    go: 'Go to',
    insights: 'Insights',
    activity: 'Activity',
    empty: 'No matching page. Press Tab to search everything instead.',
  },
  continue: {
    label: 'Continue your last conversation',
    loading: 'Loading your last conversation…',
  },
  trust: {
    workspace: 'Reads only your workspace',
    sources: 'Every answer cites its sources',
  },
  thread: {
    newChat: 'New chat',
  },
} as const;
