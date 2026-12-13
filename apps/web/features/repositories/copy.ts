export const repositoryCopy = {
  title: 'Repositories',
  loading: 'Loading repositories…',
  unavailableTitle: 'Couldn’t load repositories',
  unavailableDetail:
    'Something went wrong on our side. Nothing was lost; try again in a moment.',
  refreshFailed:
    'Repositories could not be refreshed. Showing the last loaded list.',
  empty: 'No starter repositories yet',
  emptyDetail:
    'Repositories appear here once your workspace is set up. Each one is prepared ahead of time so runs start at once.',
  contactSupport: 'Contact support',
  supportContact: 'https://www.agentrail.co/contact',
  columns: {
    repository: 'Repository',
    stack: 'Framework',
    tags: 'Tags',
    state: 'State',
  },
  states: {
    ready: 'Ready',
    preparing: 'Preparing',
    failed: 'Setup failed',
  },
  default: 'Default',
  none: '—',
  all: 'All',
  search: 'Find a repository',
  filter: 'Filter',
  filterActive: (count: number) =>
    `${String(count)} ${count === 1 ? 'filter' : 'filters'} active`,
  clearFilters: 'Clear filters',
  noMatches: 'No repositories match this search.',
  summary: (total: number, ready: number) =>
    `${total} ${total === 1 ? 'repository' : 'repositories'}${total === 0 ? '' : ready === total ? ' · all ready' : ` · ${ready} ready`}`,
  stackFilter: 'Filter by framework',
  emptyStack: 'No repositories use this framework.',
  sort: 'Sort',
  sortBy: 'Sort repositories by',
  sorts: {
    name: 'Name',
    state: 'State',
    framework: 'Framework',
    prepared: 'Last prepared',
  },
  sortMenu: {
    name: 'Name (A–Z)',
    state: 'State',
    framework: 'Framework',
    prepared: 'Last prepared',
  },
  actions: (name: string) => `Actions for ${name}`,
  editTags: 'Edit tags',
  setDefault: 'Set as default',
  rerun: 'Re-run setup',
  retry: 'Retry',
  retrySetup: 'Retry setup',
  setupFailed: (name: string) =>
    `Setup failed for ${name}. Runs can’t start from it until setup succeeds.`,
  tagsTitle: (name: string) => `Tags for ${name}`,
  pickTags: 'Pick from your workspace tags.',
  noWorkspaceTags: 'Your workspace has no tags yet.',
  noTagsTitle: 'No tags to pick from',
  noTagsDetail:
    'Create tags such as Stage: Installation on the Tags page, then label this repository.',
  manageTags: 'Manage tags',
  goToTags: 'Go to Tags',
  cancel: 'Cancel',
  saveTags: 'Save tags',
  tagsSaved: (name: string) => `Saved tags for ${name}.`,
  alreadyDefault: (name: string) => `${name} is already the default.`,
  defaultUnchanged: (name: string, current: string | undefined) =>
    current
      ? `Couldn’t set ${name} as the default. ${current} is still the default.`
      : `Couldn’t set ${name} as the default.`,
  setupNotStarted: (name: string) =>
    `Setup can’t be started again for ${name} from here.`,
} as const;
