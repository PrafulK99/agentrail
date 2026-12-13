const vaultLabels: Readonly<Record<string, string>> = {
  api: 'API',
  api_via_sdk: 'API through SDK',
  sdk: 'SDK',
  cli: 'CLI',
  mcp_server: 'MCP server',
  website: 'Website',
  docs: 'Documentation',
  web_app: 'Web app',
  sign_up: 'Sign-up',
  platform_app: 'Platform app',
  agent_skill: 'Agent skill',
  extension: 'Extension',
  product: 'Product',
  company: 'Company',
  capability: 'Capability',
  competitor: 'Competitor',
  plan: 'Plan',
  access_path: 'Access path',
  marker: 'Usage sign',
  claim: 'Claim',
  host: 'Domain',
  github_org: 'GitHub org',
  competes_with: 'Why it competes',
  plan_limit: 'Limit',
  sign_up_url: 'Sign-up page',
  page: 'Page',
  file: 'File',
  registry: 'Package registry',
  model: 'Model',
  research: 'Research',
  run: 'Agent run',
  person: 'Person',
};
/** `plan_terms` → "Plan terms". */
function sentence(value: string) {
  const words = value.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
const kindHeadings: Readonly<Record<string, string>> = {
  capability: 'Capabilities',
  claim: 'Claims',
  marker: 'Usage signs',
  product: 'Products',
  competitor: 'Competitors',
  plan: 'Plans',
  access_path: 'Access paths',
};
export const vaultCopy = {
  optional: '(optional)',
  notStated: 'Not stated',
  yes: 'Yes',
  no: 'No',
  operationType: 'Operation type',
  schemaHelp: 'Enter the JSON Schema stated by the API or tool.',
  linesHelp: 'Enter one value per line.',
  modes: {
    operation: 'API, CLI or MCP operation',
    web: 'Web app action',
    remote: 'Remote server',
    local: 'Local command',
  },
  title: 'Brand Vault',
  description:
    'The product facts Agentrail uses to build workflows and check runs.',
  loading: 'Loading the Brand Vault.',
  noFacts: 'Nothing is in the Brand Vault yet',
  empty: 'Nothing here',
  emptyDetail: '',
  readOnly: 'You can read facts and their sources. An Admin can change them.',
  sections: {
    products: 'Products',
    competitors: 'Competitors',
    plans: 'Plans',
    access: 'Access paths',
    company: 'Company',
  },
  kindHeading: (kind: string) =>
    kindHeadings[kind] ?? vaultLabels[kind] ?? sentence(kind),
  alias: 'Also called',
  whatItDoes: 'What it does',
  entityType: 'Type',
  noCapabilities: 'No capabilities recorded for this product',
  noCompetitors: 'No competitors recorded in the Brand Vault',
  productFacts: 'Other product facts',
  relatedItems: 'Related items',
  inspect: 'Inspect',
  inspectProduct: 'Inspect product',
  inspectFor: (name: string) => `Inspect ${name}`,
  factActions: (name: string) => `Actions for ${name}`,
  inspectorDescription:
    'Read every fact and open its actions to view sources or make a correction.',
  belongsTo: (name: string) => `In ${name}`,
  move: 'Move',
  removePlacement: 'Remove',
  addTo: (name: string) => `Add a fact to ${name}`,
  sourcesFor: (name: string) => `Sources for ${name}`,
  deleteFor: (name: string) => `Delete ${name}`,
  add: 'Add fact',
  addCompetitor: 'Add competitor',
  addCompetitorDescription:
    'Enter the competitor’s name and website, such as dockyard.example.org. It is added to your Brand Vault right away.',
  competitorNameLabel: 'Name',
  competitorNamePlaceholder: 'Dockyard',
  competitorDomainPlaceholder: 'dockyard.example.org',
  competesWithLabel: 'Competes with',
  saveCompetitor: 'Add competitor',
  edit: 'Edit fact',
  editName: 'Edit name',
  editDomain: 'Edit domain',
  deleteName: 'Delete name',
  domainDescription:
    'Enter the company website, such as dockyard.example.org. The competitor keeps its facts there, and the previous website is no longer listed.',
  domainLabel: 'Website',
  saveDomain: 'Save domain',
  editorDescription:
    'A saved fact is used right away by workflows and run checks.',
  delete: 'Delete',
  deleting: 'Deleting…',
  deleteTitle: 'Delete this fact?',
  deleteDescription:
    'Workflows and run checks stop using it, and research won’t add it back.',
  research: 'Research again',
  startResearch: 'Start research',
  requesting: 'Requesting…',
  confirmResearch: 'Run research again?',
  confirmStartResearch: 'Start research?',
  researchWarning:
    'This starts a new research run using your website and connected sources. Your facts stay as they are while it runs.',
  awaitingResearch: 'Waiting for the requested research to start',
  researchQueued:
    'Your request was received. Research has not started yet; this page will keep checking.',
  running: 'Research is running',
  runningDetail: 'New facts appear here when it finishes.',
  failed: 'Research failed',
  unread: 'Research could not read',
  unreadDetail:
    'These sources could not be read, so their facts are missing from your Brand Vault.',
  unreadDetails: 'Pages research could not read',
  sourcesLoading: 'Loading fact sources.',
  sources: 'Sources',
  pickSourceFact: 'Choose a fact to see its sources.',
  claimsOnWebsite: 'Claims on your website',
  claimsHint: 'Agents may repeat these',
  sharedSurfacesHint: 'Not tied to one product',
  companySurfaces: {
    mcp_server: 'MCP servers',
    sdk: 'SDKs',
    docs: 'Docs',
    website: 'Website',
    web_app: 'Web app',
    sign_up: 'Sign-up',
    api: 'API',
    cli: 'CLI',
  },
  moreSurfaces: (count: number) => `+${count} more`,
  sourcesTitle: 'Fact sources',
  sourcesDescription: 'Where research found this fact.',
  noSources: 'No sources were returned for this fact.',
  sourceRead: 'Read',
  person: 'Added by a person',
  run: 'Agent run',
  entity: 'About',
  attribute: 'Fact',
  linkedEntity: 'Linked to',
  noLink: 'Nothing linked',
  invalidJson: 'Enter valid JSON.',
  invalidValue: 'The value does not match this fact.',
  save: 'Save fact',
  saving: 'Saving…',
  cancel: 'Cancel',
  retry: 'Read again',
  label: (value: string) => vaultLabels[value] ?? sentence(value),
  /** "Email API. For developers who need to send transactional email." */
  lineSentence: (
    category: { category: string; need: string } | undefined,
    audiences: string[],
  ) => {
    const who = audiences.join(' and ');
    const need = category?.need;
    const parts = category?.category ? [`${sentence(category.category)}.`] : [];
    if (who && need) parts.push(`For ${who} who need to ${need}.`);
    else if (need) parts.push(`Helps people ${need}.`);
    else if (who) parts.push(`For ${who}.`);
    return parts.join(' ');
  },
  sentence,
  /** Research text with its first letter raised, nothing else changed. */
  capitalize: (value: string) => value.charAt(0).toUpperCase() + value.slice(1),
  signIn: {
    oauth: 'OAuth',
    header: 'a key in a request header',
    variable: 'a key in a variable',
    none: 'no sign-in',
  },
  productLines: 'Product lines',
  whereAgentsUseIt: 'Where agents use it',
  sameKinds: 'The same seven kinds for every brand',
  noneFound: 'None found',
  whatAgentsCanDo: 'What agents can do',
  job: 'Job',
  doneThrough: 'Done through',
  stepsWritten: 'Steps written',
  allLines: (count: number) => `All ${String(count)} product lines`,
  wholeCompany: 'Whole company',
  sharedSurfaces: 'Surfaces shared by the whole company',
  showAll: (count: number, what: string) => `Show all ${String(count)} ${what}`,
  showFewer: 'Show fewer',
  details: (key: string) => `${sentence(key)} detail`,
  /** One line under a surface's address, from the facts research stored. */
  surfaceSummary: {
    api: (operations: number, auth: string[]) =>
      [
        `${String(operations)} ${operations === 1 ? 'operation' : 'operations'}`,
        auth.length > 0 ? `signs in with ${auth.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    mcp_server: (tools: number, signIn: string[]) =>
      [
        `${String(tools)} ${tools === 1 ? 'tool' : 'tools'}`,
        signIn.length > 0 ? `signs in with ${signIn.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    cli: (commands: number, binary: string | undefined) =>
      [
        binary ? `${binary} command` : '',
        commands > 0
          ? `${String(commands)} ${commands === 1 ? 'command' : 'commands'}`
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    sdk: (language: string | undefined, version: string | undefined) =>
      [
        language ? `${language} library` : 'Library',
        version ? `version ${version}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    docs: (pages: number) =>
      pages > 0
        ? `${String(pages)} key ${pages === 1 ? 'page' : 'pages'}`
        : 'Docs home',
    website: () => 'Public site',
    web_app: () => 'Signed-in app',
  },
  listHeadings: {
    api_operation: 'operations',
    tool_name: 'tools',
    cli_command: 'commands',
    key_page: 'key pages',
  },
  price: 'Price',
  limits: 'Limits',
  free: 'Free',
  paid: 'Paid',
  noLimits: 'None stated',
  planCount: (count: number, free: number) =>
    `${String(count)} ${count === 1 ? 'plan' : 'plans'}, ${String(free)} free.`,
  signUpPages: 'Sign-up pages',
  noSignUp: 'No sign-up page recorded',
  howAgentGetsKey: 'How an agent gets a key',
  whereKeyShown: 'Where the key is shown',
  needsPerson: 'Needs a person',
  step: (order: number) => `Step ${String(order)}`,
  noAccess: 'No access paths recorded in the Brand Vault',
  noPlans: 'No plans recorded in the Brand Vault',
} as const;
