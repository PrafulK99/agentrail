export const simulationCopy = {
  agentModels: 'Agents and models',
  agentModelsHint:
    'Each run is one agent with one model. Running starts one run for each one ticked.',
  runsEachTime: (count: number) =>
    count === 1
      ? '1 run each time this runs.'
      : `${String(count)} runs each time this runs, one per model.`,
  agentModelsDefaultHint:
    'The ticked ones are the defaults, used unless you change them.',
  agentModelsUnavailable: 'Agents and models could not be loaded.',
  noAgentModels: 'No agents are registered in this environment yet.',
  loadingAgentModels: 'Loading agents and models…',
  agentModel: (agent: string, model: string) => `${agent} · ${model}`,
  noneLinked: 'None. Nothing can run until one is chosen.',
  repository: 'Repository',
  repositoryHint: 'The codebase each run starts from.',
  emptyProject: 'Empty project',
  repositoriesUnavailable: 'The starter repositories could not be loaded.',
  loadingRepositories: 'Loading the starter repositories…',
  run: 'Run',
  started: (count: number) =>
    count === 1 ? 'Started 1 run.' : `Started ${String(count)} runs.`,
  runUnconfirmed:
    'The runs may have started. Check Executions before running it again.',
  retiredLinked: (count: number) =>
    count === 1
      ? 'One agent and model it runs with has been retired. It is not listed, and changing this list removes it.'
      : `${String(count)} agents and models it runs with have been retired. They are not listed, and changing this list removes them.`,
} as const;
