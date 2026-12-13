import { Suspense } from 'react';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { executionDetailCopy } from '../../../../features/executions/copy';
import { ExecutionScreen } from '../../../../features/executions/execution-screen';

export default async function ExecutionPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  return (
    <Suspense
      fallback={
        <PageLoading
          label={executionDetailCopy.loading}
          presentation="summary"
        />
      }
    >
      <ExecutionScreen runId={runId} />
    </Suspense>
  );
}
