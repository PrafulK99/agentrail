import { getStartedChecklistSchema } from '@agentrail/contracts';
import type { Api } from '../client';

// The workspace's Get started checklist, worked out by the API on each read.
// The product opens only once Setup has started, so a 404 here is a failure
// like any other, not a state of the checklist.
export const getChecklist = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/get-started`,
    getStartedChecklistSchema,
    { signal },
  );

// Closes the sidebar section for everyone in the workspace. A close that
// finds it already closed is answered with the checklist as it stands.
export const closeChecklist = (api: Api, workspaceId: string) =>
  api(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/get-started/close`,
    getStartedChecklistSchema,
    { method: 'POST' },
  );
