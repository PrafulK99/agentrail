import { Suspense } from 'react';
import { AttemptScreen } from '../../../../features/plugin-performance/attempt-screen';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { performanceCopy } from '../../../../features/plugin-performance/copy';
export default async function WorkflowAttemptPage({
  params,
}: {
  params: Promise<{ attemptId: string }>;
}) {
  const { attemptId } = await params;
  return (
    <Suspense
      fallback={
        <PageLoading label={performanceCopy.loading} presentation="summary" />
      }
    >
      <AttemptScreen id={attemptId} />
    </Suspense>
  );
}
