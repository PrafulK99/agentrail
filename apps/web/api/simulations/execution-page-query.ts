import type { ExecutionFilters, ExecutionWindow } from './keys';

/** The query string of one numbered executions page, including the date menu. */
export function executionPageQuery(input: {
  filters: ExecutionFilters;
  search: string;
  page: number;
  pageSize: number;
  window?: ExecutionWindow;
  // Only runs with a browser recording: the Session replay list.
  recording?: 'browser';
}) {
  const query = new URLSearchParams({
    page: String(input.page),
    pageSize: String(input.pageSize),
  });
  const { filters } = input;
  if (input.recording) query.set('recording', input.recording);
  if (filters.agentModelId) query.set('agentModelId', filters.agentModelId);
  if (filters.repository) query.set('repository', filters.repository);
  if (filters.status) query.set('status', filters.status);
  if (filters.askType) query.set('askType', filters.askType);
  if (filters.judgingStatus) query.set('judgingStatus', filters.judgingStatus);
  if (input.search) query.set('q', input.search);
  if (input.window?.from) query.set('from', input.window.from);
  if (input.window?.to) query.set('to', input.window.to);
  return query;
}
