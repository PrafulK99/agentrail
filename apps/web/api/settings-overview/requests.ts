import { settingsOverviewResponseSchema } from '@agentrail/contracts';
import type { Api } from '../client';

export const getSettingsOverview = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/settings-overview`,
    settingsOverviewResponseSchema,
    { signal },
  );
