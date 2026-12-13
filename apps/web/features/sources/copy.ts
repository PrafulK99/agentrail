export const sourcesCopy = {
  title: 'Sources',
  count: (count: number) =>
    count === 1 ? '1 source' : `${String(count)} sources`,
  search: 'Search sources',
  add: 'Add a source',
  stateFilter: 'State',
  kindFilter: 'Kind',
  anyState: 'Any state',
  anyKind: 'Any kind',
  states: {
    awaiting_first_event: 'Waiting',
    receiving: 'Receiving',
  },
  filteredEmpty: 'No sources match these filters',
  columns: { name: 'Name', kind: 'Kind', key: 'Key', state: 'State' },
  maskedKey: (hint: string) => `••••${hint}`,
  received: (when: string) => `Events received · ${when}`,
  finishSetup: 'Finish setup',
  finishSetupLabel: (name: string) => `Finish setting up ${name}`,
  finishSetupTitle: (name: string) => `Finish setting up ${name}`,
  finishSetupConfirm:
    'Then visit a page or send a request through it. This list updates when you come back to it.',
  done: 'Done',
  openSource: (name: string) => `Open ${name}`,
  sheet: {
    previous: 'Previous source',
    next: 'Next source',
    close: 'Close',
    kind: 'Kind',
    key: 'Key',
    state: 'State',
  },
} as const;
