import type { SetupProgress } from '../../api/setup/progress';
import { routes } from '../../lib/routes';

export type StagePage = 'research' | 'generation';

/**
 * Which automatic stage a page reports. A research failure stays on the
 * research pages; a generation failure stays on topics, workflows and
 * scenarios. Any other step, including one that has not started, is quiet.
 */
export function stageNotice(
  progress: SetupProgress | undefined,
  page: StagePage,
): 'running' | 'failed' | null {
  if (!progress) return null;
  const step = page === 'research' ? 'researching' : 'generating';
  if (progress.step !== step) return null;
  return progress.failed ? 'failed' : 'running';
}

/**
 * Where a vendor sends the person back. No onboarding row means they are
 * still on the tools screen. A row means they already finished it, so the
 * return opens Integrations.
 */
export function connectionReturn(
  progress: SetupProgress | undefined,
): string | null {
  if (progress === undefined) return null;
  return progress === null ? routes.onboarding : routes.integrations;
}
