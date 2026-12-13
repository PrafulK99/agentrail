'use client';

import { toast } from '@agentrail/ui/components/sonner';
import { useWorkspaceDownload } from '../../api/simulations/mutations';
import { saveFile } from '../../lib/save-file';
import { executionDetailCopy as copy } from './copy';

// Saves an attempt's code archive as a file. The archive is fetched with the
// session's token, which a plain link could not carry.
export function useDownloadCode(runId: string) {
  const download = useWorkspaceDownload(runId);
  return {
    pending: download.isPending,
    download: (attempt: number | undefined) =>
      download.mutate(attempt, {
        onSuccess: (archive) =>
          saveFile(
            archive,
            `execution-${runId}${attempt === undefined ? '' : `-attempt-${String(attempt)}`}.tar`,
          ),
        onError: () => toast.error(copy.downloadFailed),
      }),
  };
}
