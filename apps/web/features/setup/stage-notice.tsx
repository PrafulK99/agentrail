'use client';

import { Button } from '@agentrail/ui/components/button';
import { useAdvanceSetupMutation } from '../../api/setup/mutations';
import { useSetupProgress } from '../../api/setup/queries';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { setupCopy as copy } from './copy';
import { stageNotice, type StagePage } from './stage';

export function StageNotice({ page }: { page: StagePage }) {
  const progress = useSetupProgress();
  const { role } = useOrganization();
  const advance = useAdvanceSetupMutation();
  const notice = stageNotice(progress.data, page);
  if (!notice) return null;
  const failed = notice === 'failed';
  return (
    <div
      role={failed ? 'alert' : 'status'}
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm"
    >
      <p>{noticeMessage(page, notice)}</p>
      {role === 'admin' && failed ? (
        <Button
          type="button"
          size="sm"
          disabled={advance.isPending}
          onClick={() =>
            advance.mutate(page === 'research' ? 'researching' : 'generating')
          }
        >
          {advance.isPending ? copy.retrying : copy.retry}
        </Button>
      ) : null}
      {failed && advance.isError ? (
        <RequestError error={advance.error} />
      ) : null}
    </div>
  );
}

function noticeMessage(page: StagePage, notice: 'running' | 'failed') {
  if (notice === 'failed') {
    return page === 'research' ? copy.researchFailed : copy.generationFailed;
  }
  return page === 'research' ? copy.researchRunning : copy.generationRunning;
}
