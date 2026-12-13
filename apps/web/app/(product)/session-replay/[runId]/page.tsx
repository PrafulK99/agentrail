import { Suspense } from 'react';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { sessionReplayCopy } from '../../../../features/session-replay/copy';
import { ReplayDetailScreen } from '../../../../features/session-replay/replay-detail-screen';

export default async function SessionReplayRunPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  return (
    <Suspense
      fallback={
        <PageLoading
          label={sessionReplayCopy.loadingRecording}
          presentation="summary"
        />
      }
    >
      <ReplayDetailScreen runId={runId} />
    </Suspense>
  );
}
